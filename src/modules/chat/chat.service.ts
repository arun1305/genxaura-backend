import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Inject,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import * as admin from 'firebase-admin';
import { v4 as uuidv4 } from 'uuid';
import { Message, MessageDocument, MessageType } from './schemas/message.schema';
import { Match, MatchDocument } from '../match/schemas/match.schema';
import { FIREBASE_ADMIN } from '../../common/config/firebase.module';

export class SendMessageDto {
  matchId: string;
  senderId: string;
  content: string;
  type: MessageType;
  mediaUrl?: string;
}

@Injectable()
export class ChatService {
  constructor(
    @InjectModel(Message.name) private messageModel: Model<MessageDocument>,
    @InjectModel(Match.name) private matchModel: Model<MatchDocument>,
    @Inject(FIREBASE_ADMIN) private firebaseAdmin: typeof admin,
  ) {}

  async sendMessage(dto: SendMessageDto): Promise<MessageDocument> {
    const match = await this.matchModel.findById(dto.matchId);
    if (!match || !match.isActive) throw new NotFoundException('Match not found');

    const isParticipant = match.users.some((u) => u.toString() === dto.senderId);
    if (!isParticipant) throw new ForbiddenException('Not your match');

    const message = await this.messageModel.create({
      matchId: new Types.ObjectId(dto.matchId),
      senderId: new Types.ObjectId(dto.senderId),
      content: dto.content,
      type: dto.type || MessageType.TEXT,
      mediaUrl: dto.mediaUrl,
    });

    // Update match lastMessage
    await this.matchModel.findByIdAndUpdate(dto.matchId, {
      lastMessage: message._id,
      lastMessageAt: new Date(),
    });

    return message;
  }

  async getMessages(
    matchId: string,
    userId: string,
    page = 1,
    limit = 50,
  ): Promise<{ messages: MessageDocument[]; hasMore: boolean }> {
    const match = await this.matchModel.findById(matchId);
    if (!match) throw new NotFoundException('Match not found');

    const isParticipant = match.users.some((u) => u.toString() === userId);
    if (!isParticipant) throw new ForbiddenException('Not your match');

    const messages = await this.messageModel
      .find({ matchId: new Types.ObjectId(matchId), isDeleted: false })
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit + 1)
      .lean();

    const hasMore = messages.length > limit;
    return {
      messages: messages.slice(0, limit).reverse() as any,
      hasMore,
    };
  }

  async markAsRead(matchId: string, userId: string): Promise<string[]> {
    const result = await this.messageModel.updateMany(
      {
        matchId: new Types.ObjectId(matchId),
        senderId: { $ne: new Types.ObjectId(userId) },
        read: false,
      },
      {
        $set: { read: true, readAt: new Date() },
      },
    );

    if (result.modifiedCount === 0) return [];

    const updated = await this.messageModel
      .find({
        matchId: new Types.ObjectId(matchId),
        senderId: { $ne: new Types.ObjectId(userId) },
        read: true,
        readAt: { $gte: new Date(Date.now() - 5000) }, // last 5s
      })
      .distinct('_id');

    return updated.map((id) => id.toString());
  }

  async uploadChatImage(
    matchId: string,
    userId: string,
    file: Express.Multer.File,
  ): Promise<string> {
    const match = await this.matchModel.findById(matchId);
    if (!match) throw new NotFoundException('Match not found');

    const isParticipant = match.users.some((u) => u.toString() === userId);
    if (!isParticipant) throw new ForbiddenException('Not your match');

    const ext = file.mimetype.split('/')[1];
    const storagePath = `chat/${matchId}/${uuidv4()}.${ext}`;
    const bucket = this.firebaseAdmin.storage().bucket();
    const fileRef = bucket.file(storagePath);

    await fileRef.save(file.buffer, {
      metadata: { contentType: file.mimetype },
    });
    await fileRef.makePublic();

    return `https://storage.googleapis.com/${bucket.name}/${storagePath}`;
  }

  async deleteMessage(messageId: string, userId: string): Promise<void> {
    const message = await this.messageModel.findById(messageId);
    if (!message) throw new NotFoundException('Message not found');
    if (message.senderId.toString() !== userId) {
      throw new ForbiddenException('Cannot delete others\' messages');
    }
    await this.messageModel.findByIdAndUpdate(messageId, {
      isDeleted: true,
      content: 'This message was deleted',
    });
  }
}
