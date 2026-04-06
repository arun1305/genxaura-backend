// match.service.ts
import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Match, MatchDocument } from './schemas/match.schema';
import { Profile, ProfileDocument } from '../profile/schemas/profile.schema';
import { Message, MessageDocument } from '../chat/schemas/message.schema';

@Injectable()
export class MatchService {
  constructor(
    @InjectModel(Match.name) private matchModel: Model<MatchDocument>,
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    @InjectModel(Message.name) private messageModel: Model<MessageDocument>,
  ) {}

  async getMatches(userId: string): Promise<any[]> {
    const matches = await this.matchModel
      .find({ users: new Types.ObjectId(userId), isActive: true })
      .sort({ lastMessageAt: -1, createdAt: -1 })
      .lean();

    // Enrich with other user's profile
    const enriched = await Promise.all(
      matches.map(async (match) => {
        const otherUserId = match.users.find(
          (uid) => uid.toString() !== userId,
        );
        const profile = await this.profileModel
          .findOne({ userId: otherUserId })
          .lean();

        const unreadCount = await this.messageModel.countDocuments({
          matchId: match._id,
          senderId: { $ne: new Types.ObjectId(userId) },
          read: false,
        });

        let lastMessagePreview = null;
        if (match.lastMessage) {
          const msg = await this.messageModel
            .findById(match.lastMessage)
            .lean();
          if (msg) {
            lastMessagePreview = {
              content: msg.type === 'image' ? '📷 Photo' : msg.content,
              senderId: msg.senderId,
              createdAt: msg.createdAt,
            };
          }
        }

        return {
          ...match,
          otherUser: profile,
          unreadCount,
          lastMessagePreview,
        };
      }),
    );

    return enriched;
  }

  async unmatch(userId: string, matchId: string): Promise<void> {
    const match = await this.matchModel.findById(matchId);
    if (!match) throw new NotFoundException('Match not found');

    const isParticipant = match.users.some((uid) => uid.toString() === userId);
    if (!isParticipant) throw new ForbiddenException('Not your match');

    await this.matchModel.findByIdAndUpdate(matchId, { isActive: false });
  }

  async getMatchById(matchId: string, userId: string): Promise<MatchDocument> {
    const match = await this.matchModel.findById(matchId);
    if (!match) throw new NotFoundException('Match not found');

    const isParticipant = match.users.some((uid) => uid.toString() === userId);
    if (!isParticipant) throw new ForbiddenException('Not your match');

    return match;
  }
}
