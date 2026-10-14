// match.service.ts
import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Match, MatchDocument } from './schemas/match.schema';
import { Profile, ProfileDocument, PhotoVerificationStatus } from '../profile/schemas/profile.schema';
import { Message, MessageDocument } from '../chat/schemas/message.schema';
import { UserAccessService } from '../../common/safety/user-access.service';
import { toPublicLocation } from '../../common/utils/geo';

@Injectable()
export class MatchService {
  constructor(
    @InjectModel(Match.name) private matchModel: Model<MatchDocument>,
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    @InjectModel(Message.name) private messageModel: Model<MessageDocument>,
    private userAccess: UserAccessService,
  ) {}

  async getMatches(userId: string): Promise<any[]> {
    const me = new Types.ObjectId(userId);
    const [matches, hidden] = await Promise.all([
      this.matchModel
        .find({ users: me, isActive: true })
        .sort({ lastMessageAt: -1, createdAt: -1 })
        .lean(),
      this.userAccess.getHiddenUserIds(userId),
    ]);

    // Drop matches with blocked / banned / deactivated users
    const hiddenSet = new Set(hidden.map((id) => id.toString()));
    const visible = matches
      .map((m) => ({ match: m, otherId: m.users.find((u) => u.toString() !== userId) }))
      .filter(({ otherId }) => otherId && !hiddenSet.has(otherId.toString()));
    if (visible.length === 0) return [];

    const matchIds = visible.map((v) => v.match._id);
    const [profiles, myProfile, unreadCounts, lastMessages] = await Promise.all([
      this.profileModel.find({ userId: { $in: visible.map((v) => v.otherId) } }).select('-__v').lean(),
      this.profileModel.findOne({ userId: me }).select('location').lean(),
      this.messageModel.aggregate([
        { $match: { matchId: { $in: matchIds }, senderId: { $ne: me }, read: false, isDeleted: false } },
        { $group: { _id: '$matchId', count: { $sum: 1 } } },
      ]),
      this.messageModel
        .find({ _id: { $in: visible.map((v) => v.match.lastMessage).filter(Boolean) } })
        .lean(),
    ]);

    const profileMap = new Map(profiles.map((p) => [p.userId.toString(), p]));
    const unreadMap = new Map(unreadCounts.map((u) => [u._id.toString(), u.count]));
    const messageMap = new Map(lastMessages.map((m) => [m._id.toString(), m]));

    return visible
      // A deleted account leaves no profile — don't show an empty match
      .filter(({ otherId }) => profileMap.has(otherId.toString()))
      .map(({ match, otherId }) => {
        const profile = profileMap.get(otherId.toString());
        const msg = match.lastMessage ? messageMap.get(match.lastMessage.toString()) : null;
        return {
          ...match,
          otherUser: toPublicLocation(
            {
              ...profile,
              photos: profile.photos.filter((p) => p.verificationStatus !== PhotoVerificationStatus.REJECTED),
            },
            myProfile?.location?.coordinates,
          ),
          unreadCount: unreadMap.get(match._id.toString()) ?? 0,
          lastMessagePreview: msg
            ? {
                content: msg.isDeleted ? 'This message was deleted' : msg.type === 'image' ? '📷 Photo' : msg.content,
                senderId: msg.senderId,
                createdAt: msg.createdAt,
              }
            : null,
        };
      });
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
