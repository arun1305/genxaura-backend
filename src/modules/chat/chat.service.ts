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
import { User, UserDocument } from '../user/schemas/user.schema';
import { FIREBASE_ADMIN } from '../../common/config/firebase.module';
import { UserAccessService } from '../../common/safety/user-access.service';
import { isAccountUsable } from '../../common/utils/account-status';

export class SendMessageDto {
  matchId: string;
  senderId: string;
  content: string;
  type: MessageType;
  mediaUrl?: string;
}

const MAX_CONTENT_LENGTH = 2000;
const GIF_HOSTS = ['tenor.com', 'giphy.com'];

@Injectable()
export class ChatService {
  constructor(
    @InjectModel(Message.name) private messageModel: Model<MessageDocument>,
    @InjectModel(Match.name) private matchModel: Model<MatchDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @Inject(FIREBASE_ADMIN) private firebaseAdmin: typeof admin,
    private userAccess: UserAccessService,
  ) {}

  /**
   * Loads a match the user participates in. With `requireActive`, the match must also still be
   * active (not unmatched/blocked) and the two users must not have blocked each other.
   */
  async getParticipantMatch(matchId: string, userId: string, requireActive = true): Promise<MatchDocument> {
    if (!Types.ObjectId.isValid(matchId)) throw new BadRequestException('Invalid matchId');
    const match = await this.matchModel.findById(matchId);
    if (!match) throw new NotFoundException('Match not found');

    const isParticipant = match.users.some((u) => u.toString() === userId);
    if (!isParticipant) throw new ForbiddenException('Not your match');

    if (requireActive) {
      if (!match.isActive) throw new NotFoundException('Match not found');
      const otherId = this.otherUserId(match, userId);
      if (await this.userAccess.isBlockedEitherWay(userId, otherId)) {
        throw new NotFoundException('Match not found');
      }
    }
    return match;
  }

  otherUserId(match: MatchDocument, userId: string): string {
    return match.users.find((u) => u.toString() !== userId)?.toString();
  }

  async sendMessage(dto: SendMessageDto): Promise<{ message: MessageDocument; recipientId: string }> {
    const type = dto.type || MessageType.TEXT;
    if (!Object.values(MessageType).includes(type)) throw new BadRequestException('Invalid message type');

    const content = typeof dto.content === 'string' ? dto.content.trim() : '';
    if (!content) throw new BadRequestException('Message cannot be empty');
    if (content.length > MAX_CONTENT_LENGTH) {
      throw new BadRequestException(`Message cannot exceed ${MAX_CONTENT_LENGTH} characters`);
    }

    // Sender may have been banned after connecting
    const sender = await this.userModel.findById(dto.senderId).select('isActive isBanned banExpiresAt').lean();
    if (!isAccountUsable(sender)) throw new ForbiddenException('Account suspended');

    const match = await this.getParticipantMatch(dto.matchId, dto.senderId);
    const mediaUrl = this.validateMediaUrl(type, dto.mediaUrl, dto.matchId);

    const message = await this.messageModel.create({
      matchId: new Types.ObjectId(dto.matchId),
      senderId: new Types.ObjectId(dto.senderId),
      content,
      type,
      mediaUrl,
    });

    await this.matchModel.findByIdAndUpdate(dto.matchId, {
      lastMessage: message._id,
      lastMessageAt: new Date(),
    });

    return { message, recipientId: this.otherUserId(match, dto.senderId) };
  }

  async getMessages(
    matchId: string,
    userId: string,
    page = 1,
    limit = 50,
  ): Promise<{ messages: MessageDocument[]; hasMore: boolean }> {
    // History stays readable after an unmatch, but not across a block
    const match = await this.getParticipantMatch(matchId, userId, false);
    const otherId = this.otherUserId(match, userId);
    if (otherId && (await this.userAccess.isBlockedEitherWay(userId, otherId))) {
      throw new NotFoundException('Match not found');
    }

    page = Math.max(1, page || 1);
    limit = Math.min(100, Math.max(1, limit || 50));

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
    await this.getParticipantMatch(matchId, userId, false);

    const filter = {
      matchId: new Types.ObjectId(matchId),
      senderId: { $ne: new Types.ObjectId(userId) },
      read: false,
    };
    const unreadIds = await this.messageModel.find(filter).distinct('_id');
    if (unreadIds.length === 0) return [];

    await this.messageModel.updateMany(
      { _id: { $in: unreadIds } },
      { $set: { read: true, readAt: new Date() } },
    );
    return unreadIds.map((id) => id.toString());
  }

  async uploadChatImage(
    matchId: string,
    userId: string,
    file: Express.Multer.File,
  ): Promise<string> {
    await this.getParticipantMatch(matchId, userId);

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
      $unset: { mediaUrl: 1 },
    });
  }

  /** Images must be our own uploads for this match; GIFs must come from Tenor/Giphy. */
  private validateMediaUrl(type: MessageType, mediaUrl: string | undefined, matchId: string): string | undefined {
    if (type === MessageType.TEXT || type === MessageType.EMOJI) return undefined;
    if (!mediaUrl || typeof mediaUrl !== 'string') throw new BadRequestException('mediaUrl is required');

    let url: URL;
    try {
      url = new URL(mediaUrl);
    } catch {
      throw new BadRequestException('Invalid mediaUrl');
    }
    if (url.protocol !== 'https:') throw new BadRequestException('Invalid mediaUrl');

    if (type === MessageType.IMAGE) {
      const bucket = this.firebaseAdmin.storage().bucket().name;
      if (!mediaUrl.startsWith(`https://storage.googleapis.com/${bucket}/chat/${matchId}/`)) {
        throw new BadRequestException('Invalid image URL');
      }
    } else if (type === MessageType.GIF) {
      const host = url.hostname.toLowerCase();
      if (!GIF_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
        throw new BadRequestException('Invalid GIF URL');
      }
    }
    return mediaUrl;
  }
}
