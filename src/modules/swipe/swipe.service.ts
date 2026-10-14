import { Injectable, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Swipe, SwipeDocument, SwipeType } from './schemas/swipe.schema';
import { Match, MatchDocument, matchPairKey } from '../match/schemas/match.schema';
import { NotificationService } from '../notification/notification.service';
import { SubscriptionService } from '../subscription/subscription.service';
import { UserAccessService } from '../../common/safety/user-access.service';
import { CreateSwipeDto } from './dto/swipe.dto';

@Injectable()
export class SwipeService {
  constructor(
    @InjectModel(Swipe.name) private swipeModel: Model<SwipeDocument>,
    @InjectModel(Match.name) private matchModel: Model<MatchDocument>,
    private notificationService: NotificationService,
    private subscriptionService: SubscriptionService,
    private userAccess: UserAccessService,
  ) {}

  async swipe(
    fromUserId: string,
    dto: CreateSwipeDto,
  ): Promise<{ matched: boolean; matchId?: string }> {
    if (fromUserId === dto.toUserId) {
      throw new BadRequestException('Cannot swipe on yourself');
    }

    // Target must exist, be in good standing and have no block relationship with us
    await this.userAccess.assertCanInteract(fromUserId, dto.toUserId);

    // Enforce tier limits atomically (check + consume in one step)
    if (dto.type === SwipeType.LIKE) await this.subscriptionService.consumeLike(fromUserId);
    if (dto.type === SwipeType.SUPERLIKE) await this.subscriptionService.consumeSuperLike(fromUserId);

    const fromId = new Types.ObjectId(fromUserId);
    const toId = new Types.ObjectId(dto.toUserId);

    try {
      // Upsert the swipe (handles re-swipes gracefully)
      await this.swipeModel.findOneAndUpdate(
        { fromUser: fromId, toUser: toId },
        { type: dto.type },
        { upsert: true },
      );
    } catch (err) {
      if (dto.type !== SwipeType.NOPE) {
        await this.subscriptionService.refundSwipe(fromUserId, dto.type).catch(() => {});
      }
      throw err;
    }

    if (dto.type === SwipeType.NOPE) {
      return { matched: false };
    }

    // Notify the recipient (fire-and-forget; services check tier + preferences)
    if (dto.type === SwipeType.SUPERLIKE) {
      this.notificationService.sendSuperLikeNotification(fromUserId, dto.toUserId).catch(() => {});
    } else {
      this.notificationService.sendLikedYouNotification(fromUserId, dto.toUserId).catch(() => {});
    }

    // Check if the other user already liked us
    const reverseSwipe = await this.swipeModel.findOne({
      fromUser: toId,
      toUser: fromId,
      type: { $in: [SwipeType.LIKE, SwipeType.SUPERLIKE] },
    });

    if (!reverseSwipe) return { matched: false };

    // An existing match is reused; one that was ended (unmatch/block) is never revived
    const existingMatch = await this.matchModel.findOne({
      users: { $all: [fromId, toId] },
    });
    if (existingMatch) {
      return existingMatch.isActive
        ? { matched: true, matchId: existingMatch._id.toString() }
        : { matched: false };
    }

    // Create the match atomically keyed on the user pair
    const pairKey = matchPairKey(fromUserId, dto.toUserId);
    let match: MatchDocument;
    let created = false;
    try {
      const result = await this.matchModel.findOneAndUpdate(
        { pairKey },
        {
          $setOnInsert: {
            users: [fromId, toId],
            pairKey,
            isSuperLike: dto.type === SwipeType.SUPERLIKE || reverseSwipe.type === SwipeType.SUPERLIKE,
            isActive: true,
          },
        },
        { upsert: true, new: true, includeResultMetadata: true },
      );
      match = result.value;
      created = !result.lastErrorObject?.updatedExisting;
    } catch (err) {
      // The other user's simultaneous like created it first
      if (err?.code !== 11000) throw err;
      match = await this.matchModel.findOne({ pairKey });
    }

    if (created) {
      this.notificationService
        .sendMatchNotification(fromUserId, dto.toUserId, match._id.toString())
        .catch(() => {});
    }

    return { matched: true, matchId: match._id.toString() };
  }

  async undoSwipe(fromUserId: string): Promise<{ restored: boolean; toUserId?: string }> {
    const fromId = new Types.ObjectId(fromUserId);

    // updatedAt reflects re-swipes, createdAt does not
    const lastSwipe = await this.swipeModel.findOne({ fromUser: fromId }).sort({ updatedAt: -1 });
    if (!lastSwipe) return { restored: false };

    await this.subscriptionService.consumeUndo(fromUserId);

    const toId = lastSwipe.toUser;

    // Remove a match created by this swipe in the last 60 seconds
    if (lastSwipe.type !== SwipeType.NOPE) {
      const recentCutoff = new Date(Date.now() - 60_000);
      await this.matchModel.deleteOne({
        users: { $all: [fromId, toId] },
        createdAt: { $gte: recentCutoff },
      });
    }

    await this.swipeModel.deleteOne({ _id: lastSwipe._id });

    return { restored: true, toUserId: toId.toString() };
  }
}
