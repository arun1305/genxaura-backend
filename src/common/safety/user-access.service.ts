import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from '../../modules/user/schemas/user.schema';
import { isAccountUsable } from '../utils/account-status';

/**
 * Central place for "can these two users see / interact with each other" rules,
 * so discovery, profiles, swipes, chat and roses all enforce the same thing.
 */
@Injectable()
export class UserAccessService {
  constructor(@InjectModel(User.name) private userModel: Model<UserDocument>) {}

  async isBlockedEitherWay(userA: string, userB: string): Promise<boolean> {
    const a = new Types.ObjectId(userA);
    const b = new Types.ObjectId(userB);
    const hit = await this.userModel.exists({
      $or: [
        { _id: a, blockedUsers: b },
        { _id: b, blockedUsers: a },
      ],
    });
    return !!hit;
  }

  /**
   * Throws 404 unless `targetId` is an existing, usable account that has no block
   * relationship with `actorId`. (404 rather than 403 so blocks aren't revealed.)
   */
  async assertCanInteract(actorId: string, targetId: string): Promise<void> {
    const target = await this.userModel
      .findById(targetId)
      .select('isActive isBanned banExpiresAt')
      .lean();
    if (!target || !isAccountUsable(target) || (await this.isBlockedEitherWay(actorId, targetId))) {
      throw new NotFoundException('User not available');
    }
  }

  /** True if `viewerId` may see `targetId`'s profile. Shadow-banned users stay visible only to themselves. */
  async canView(viewerId: string, targetId: string): Promise<boolean> {
    if (viewerId === targetId) return true;
    const target = await this.userModel
      .findById(targetId)
      .select('isActive isBanned banExpiresAt isShadowBanned')
      .lean();
    if (!target || !isAccountUsable(target) || target.isShadowBanned) return false;
    return !(await this.isBlockedEitherWay(viewerId, targetId));
  }

  /** Users that must never appear to `viewerId` (blocks either way, banned, shadow-banned, deactivated). */
  async getHiddenUserIds(viewerId: string): Promise<Types.ObjectId[]> {
    const viewer = new Types.ObjectId(viewerId);
    const now = new Date();
    const [me, hidden] = await Promise.all([
      this.userModel.findById(viewer).select('blockedUsers').lean(),
      this.userModel
        .find({
          _id: { $ne: viewer },
          $or: [
            { blockedUsers: viewer },
            { isShadowBanned: true },
            { isActive: false },
            { isBanned: true, $or: [{ banExpiresAt: null }, { banExpiresAt: { $gt: now } }] },
          ],
        })
        .distinct('_id'),
    ]);
    return [...(me?.blockedUsers ?? []), ...hidden].map((id) => new Types.ObjectId(id.toString()));
  }
}
