import { Injectable, BadRequestException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Swipe, SwipeDocument, SwipeType } from './schemas/swipe.schema';
import { Match, MatchDocument } from '../match/schemas/match.schema';
import { NotificationService } from '../notification/notification.service';
import { SubscriptionService } from '../subscription/subscription.service';
import { CreateSwipeDto } from './dto/swipe.dto';

@Injectable()
export class SwipeService {
  constructor(
    @InjectModel(Swipe.name) private swipeModel: Model<SwipeDocument>,
    @InjectModel(Match.name) private matchModel: Model<MatchDocument>,
    private notificationService: NotificationService,
    private subscriptionService: SubscriptionService,
  ) {}

  async swipe(
    fromUserId: string,
    dto: CreateSwipeDto,
  ): Promise<{ matched: boolean; matchId?: string }> {
    if (fromUserId === dto.toUserId) {
      throw new BadRequestException('Cannot swipe on yourself');
    }

    // Enforce tier limits
    if (dto.type === SwipeType.LIKE) {
      const check = await this.subscriptionService.canLike(fromUserId);
      if (!check.allowed) throw new ForbiddenException(check.reason);
    }
    if (dto.type === SwipeType.SUPERLIKE) {
      const check = await this.subscriptionService.canSuperLike(fromUserId);
      if (!check.allowed) throw new ForbiddenException(check.reason);
    }

    const fromId = new Types.ObjectId(fromUserId);
    const toId = new Types.ObjectId(dto.toUserId);

    // Upsert the swipe (handles re-swipes gracefully)
    await this.swipeModel.findOneAndUpdate(
      { fromUser: fromId, toUser: toId },
      { type: dto.type },
      { upsert: true },
    );

    // Only check for match on like/superlike
    if (dto.type === SwipeType.NOPE) {
      return { matched: false };
    }

    // Increment usage counters after successful swipe
    if (dto.type === SwipeType.LIKE) {
      this.subscriptionService.incrementLikes(fromUserId).catch(() => {});
    } else if (dto.type === SwipeType.SUPERLIKE) {
      this.subscriptionService.incrementSuperLikes(fromUserId).catch(() => {});
    }

    // Notify recipient of the like (Gold/Platinum only — service checks tier internally)
    this.notificationService.sendLikedYouNotification(fromUserId, dto.toUserId).catch(() => {});

    // Check if the other user already liked us
    const reverseSwipe = await this.swipeModel.findOne({
      fromUser: toId,
      toUser: fromId,
      type: { $in: [SwipeType.LIKE, SwipeType.SUPERLIKE] },
    });

    if (!reverseSwipe) return { matched: false };

    // Check if match already exists
    const existingMatch = await this.matchModel.findOne({
      users: { $all: [fromId, toId] },
    });

    if (existingMatch) return { matched: true, matchId: existingMatch._id.toString() };

    // Create new match!
    const match = await this.matchModel.create({
      users: [fromId, toId],
      isSuperLike: dto.type === SwipeType.SUPERLIKE || reverseSwipe.type === SwipeType.SUPERLIKE,
    });

    // Fire-and-forget notifications
    this.notificationService
      .sendMatchNotification(fromUserId, dto.toUserId, match._id.toString())
      .catch(() => {});

    return { matched: true, matchId: match._id.toString() };
  }

  async undoSwipe(fromUserId: string): Promise<{ restored: boolean; toUserId?: string }> {
    const check = await this.subscriptionService.canUndo(fromUserId);
    if (!check.allowed) throw new ForbiddenException(check.reason);

    const fromId = new Types.ObjectId(fromUserId);

    const lastSwipe = await this.swipeModel.findOne({ fromUser: fromId }).sort({ createdAt: -1 });
    if (!lastSwipe) return { restored: false };

    const toId = lastSwipe.toUser;

    // Remove any match created in the last 60 seconds between these two users
    if (lastSwipe.type !== SwipeType.NOPE) {
      const recentCutoff = new Date(Date.now() - 60_000);
      await this.matchModel.deleteOne({
        users: { $all: [fromId, toId] },
        createdAt: { $gte: recentCutoff },
      });
    }

    await this.swipeModel.deleteOne({ _id: lastSwipe._id });
    this.subscriptionService.incrementUndos(fromUserId).catch(() => {});

    return { restored: true, toUserId: toId.toString() };
  }
}
