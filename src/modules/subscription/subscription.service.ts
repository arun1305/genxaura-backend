import { Injectable, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Subscription, SubscriptionDocument, SubscriptionTier } from './schemas/subscription.schema';
import { Purchase, PurchaseDocument, PurchaseType } from './schemas/purchase.schema';
import { Rose, RoseDocument } from './schemas/rose.schema';

// Pack definitions: quantity → price in cents
export const SUPER_LIKE_PACKS = [
  { quantity: 5,  priceCents: 299,  label: '5 Super Likes',  badge: null },
  { quantity: 25, priceCents: 999,  label: '25 Super Likes', badge: 'BEST VALUE' },
  { quantity: 60, priceCents: 1999, label: '60 Super Likes', badge: 'MOST POPULAR' },
];

export const ROSE_PACKS = [
  { quantity: 1,  priceCents: 199,  label: '1 Rose',    badge: null },
  { quantity: 5,  priceCents: 799,  label: '5 Roses',   badge: null },
  { quantity: 30, priceCents: 3999, label: '30 Roses',  badge: 'BEST VALUE' },
];

export const BOOST_PRICE_CENTS = 399;   // single extra boost
export const SPOTLIGHT_PRICE_CENTS = 299; // 24h spotlight

export const TIER_LIMITS = {
  [SubscriptionTier.FREE]: {
    dailyLikes: 100,
    likesWindowHours: 12,
    dailySuperLikes: 1,
    dailyUndos: 1,
    monthlyBoosts: 0,
    unlimitedLikes: false,
    unlimitedSuperLikes: false,
    unlimitedUndos: false,
    seeWhoLikedYou: false,
    passport: false,
    incognito: false,
    priorityLikes: false,
    advancedFilters: false,
    messageBeforeMatch: false,
    noAds: false,
  },
  [SubscriptionTier.GOLD]: {
    dailyLikes: Infinity,
    likesWindowHours: 0,
    dailySuperLikes: 5,
    dailyUndos: 1,
    monthlyBoosts: 1,
    unlimitedLikes: true,
    unlimitedSuperLikes: false,
    unlimitedUndos: false,
    seeWhoLikedYou: true,
    passport: true,
    incognito: false,
    priorityLikes: false,
    advancedFilters: false,
    messageBeforeMatch: false,
    noAds: true,
  },
  [SubscriptionTier.PLATINUM]: {
    dailyLikes: Infinity,
    likesWindowHours: 0,
    dailySuperLikes: Infinity,
    dailyUndos: Infinity,
    monthlyBoosts: 5,
    unlimitedLikes: true,
    unlimitedSuperLikes: true,
    unlimitedUndos: true,
    seeWhoLikedYou: true,
    passport: true,
    incognito: true,
    priorityLikes: true,
    advancedFilters: true,
    messageBeforeMatch: true,
    noAds: true,
  },
};

@Injectable()
export class SubscriptionService {
  constructor(
    @InjectModel(Subscription.name) private subModel: Model<SubscriptionDocument>,
    @InjectModel(Purchase.name) private purchaseModel: Model<PurchaseDocument>,
    @InjectModel(Rose.name) private roseModel: Model<RoseDocument>,
  ) {}

  async getOrCreate(userId: string): Promise<SubscriptionDocument> {
    let sub = await this.subModel.findOne({ userId });
    if (!sub) {
      sub = await this.subModel.create({ userId: new Types.ObjectId(userId) });
    }
    // Check expiry — downgrade to free if expired
    if (sub.expiresAt && sub.expiresAt < new Date() && sub.tier !== SubscriptionTier.FREE) {
      sub.tier = SubscriptionTier.FREE;
      await sub.save();
    }
    return sub;
  }

  async getStatus(userId: string) {
    const sub = await this.getOrCreate(userId);
    const limits = TIER_LIMITS[sub.tier];
    await this.resetCountersIfNeeded(sub);
    const isBoostActive = sub.boostExpiresAt && sub.boostExpiresAt > new Date();
    return {
      tier: sub.tier,
      expiresAt: sub.expiresAt,
      limits,
      usage: {
        dailyLikesUsed: sub.dailyLikesUsed,
        dailySuperLikesUsed: sub.dailySuperLikesUsed,
        dailyUndosUsed: sub.dailyUndosUsed,
        monthlyBoostsUsed: sub.monthlyBoostsUsed,
      },
      remaining: {
        likes: limits.unlimitedLikes ? null : Math.max(0, limits.dailyLikes - sub.dailyLikesUsed),
        superLikes: limits.unlimitedSuperLikes ? null : Math.max(0, limits.dailySuperLikes - sub.dailySuperLikesUsed),
        undos: limits.unlimitedUndos ? null : Math.max(0, limits.dailyUndos - sub.dailyUndosUsed),
        boosts: Math.max(0, limits.monthlyBoosts - sub.monthlyBoostsUsed),
      },
      isBoostActive: !!isBoostActive,
      boostExpiresAt: isBoostActive ? sub.boostExpiresAt : null,
      passportLocation: sub.passportLocation || null,
      incognitoMode: sub.incognitoMode,
      superLikesBalance: sub.superLikesBalance || 0,
      rosesBalance: sub.rosesBalance || 0,
      isSpotlightActive: !!(sub.spotlightExpiresAt && sub.spotlightExpiresAt > new Date()),
      spotlightExpiresAt: sub.spotlightExpiresAt && sub.spotlightExpiresAt > new Date() ? sub.spotlightExpiresAt : null,
    };
  }

  async canLike(userId: string): Promise<{ allowed: boolean; reason?: string }> {
    const sub = await this.getOrCreate(userId);
    const limits = TIER_LIMITS[sub.tier];
    await this.resetCountersIfNeeded(sub);
    if (limits.unlimitedLikes) return { allowed: true };
    if (sub.dailyLikesUsed >= limits.dailyLikes) {
      return { allowed: false, reason: `You've reached your daily like limit. Upgrade to Gold for unlimited likes.` };
    }
    return { allowed: true };
  }

  async canSuperLike(userId: string): Promise<{ allowed: boolean; fromBalance?: boolean; reason?: string }> {
    const sub = await this.getOrCreate(userId);
    const limits = TIER_LIMITS[sub.tier];
    await this.resetCountersIfNeeded(sub);
    if (limits.unlimitedSuperLikes) return { allowed: true };
    // Check daily allotment first
    if (sub.dailySuperLikesUsed < limits.dailySuperLikes) return { allowed: true };
    // Fall back to purchased balance
    if ((sub.superLikesBalance || 0) > 0) return { allowed: true, fromBalance: true };
    return { allowed: false, reason: `You've used all your Super Likes. Buy a pack to send more.` };
  }

  async canUndo(userId: string): Promise<{ allowed: boolean; reason?: string }> {
    const sub = await this.getOrCreate(userId);
    const limits = TIER_LIMITS[sub.tier];
    await this.resetCountersIfNeeded(sub);
    if (limits.unlimitedUndos) return { allowed: true };
    if (sub.dailyUndosUsed >= limits.dailyUndos) {
      return { allowed: false, reason: `You've used your rewind for today. Upgrade for more.` };
    }
    return { allowed: true };
  }

  async incrementLikes(userId: string): Promise<void> {
    const sub = await this.getOrCreate(userId);
    await this.resetCountersIfNeeded(sub);
    const limits = TIER_LIMITS[sub.tier];
    if (!limits.unlimitedLikes) {
      await this.subModel.findOneAndUpdate({ userId }, { $inc: { dailyLikesUsed: 1 } });
    }
  }

  async incrementSuperLikes(userId: string): Promise<void> {
    const sub = await this.getOrCreate(userId);
    await this.resetCountersIfNeeded(sub);
    const limits = TIER_LIMITS[sub.tier];
    if (limits.unlimitedSuperLikes) return;
    if (sub.dailySuperLikesUsed < limits.dailySuperLikes) {
      await this.subModel.findOneAndUpdate({ userId }, { $inc: { dailySuperLikesUsed: 1 } });
    } else if ((sub.superLikesBalance || 0) > 0) {
      // Deduct from purchased balance
      await this.subModel.findOneAndUpdate({ userId }, { $inc: { superLikesBalance: -1 } });
    }
  }

  async incrementUndos(userId: string): Promise<void> {
    const sub = await this.getOrCreate(userId);
    await this.resetCountersIfNeeded(sub);
    const limits = TIER_LIMITS[sub.tier];
    if (!limits.unlimitedUndos) {
      await this.subModel.findOneAndUpdate({ userId }, { $inc: { dailyUndosUsed: 1 } });
    }
  }

  async activateBoost(userId: string, purchased = false): Promise<{ expiresAt: Date }> {
    const sub = await this.getOrCreate(userId);
    const limits = TIER_LIMITS[sub.tier];
    await this.resetCountersIfNeeded(sub);

    if (!purchased) {
      if (limits.monthlyBoosts === 0) {
        throw new BadRequestException('Boost is not available on your current plan. Buy a Boost or upgrade.');
      }
      if (sub.monthlyBoostsUsed >= limits.monthlyBoosts) {
        throw new BadRequestException('You have used all your boosts for this month. Buy an extra Boost.');
      }
      await this.subModel.findOneAndUpdate({ userId }, { $inc: { monthlyBoostsUsed: 1 } });
    } else {
      // Purchased extra boost — record purchase
      await this.purchaseModel.create({
        userId: new Types.ObjectId(userId),
        type: PurchaseType.BOOST,
        quantity: 1,
        priceCents: BOOST_PRICE_CENTS,
      });
    }

    const expiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes
    await this.subModel.findOneAndUpdate({ userId }, { $set: { boostExpiresAt: expiresAt } });
    return { expiresAt };
  }

  // ── Shop: purchase packs ─────────────────────────────────────────────

  async purchaseSuperLikePack(userId: string, packIndex: number, transactionId?: string): Promise<{ newBalance: number }> {
    const pack = SUPER_LIKE_PACKS[packIndex];
    if (!pack) throw new BadRequestException('Invalid pack selection');

    await this.purchaseModel.create({
      userId: new Types.ObjectId(userId),
      type: PurchaseType.SUPER_LIKE_PACK,
      quantity: pack.quantity,
      priceCents: pack.priceCents,
      transactionId,
    });

    const updated = await this.subModel.findOneAndUpdate(
      { userId: new Types.ObjectId(userId) },
      { $inc: { superLikesBalance: pack.quantity } },
      { upsert: true, new: true },
    );
    return { newBalance: updated.superLikesBalance };
  }

  async purchaseRosePack(userId: string, packIndex: number, transactionId?: string): Promise<{ newBalance: number }> {
    const pack = ROSE_PACKS[packIndex];
    if (!pack) throw new BadRequestException('Invalid pack selection');

    await this.purchaseModel.create({
      userId: new Types.ObjectId(userId),
      type: PurchaseType.ROSE_PACK,
      quantity: pack.quantity,
      priceCents: pack.priceCents,
      transactionId,
    });

    const updated = await this.subModel.findOneAndUpdate(
      { userId: new Types.ObjectId(userId) },
      { $inc: { rosesBalance: pack.quantity } },
      { upsert: true, new: true },
    );
    return { newBalance: updated.rosesBalance };
  }

  async purchaseBoost(userId: string, transactionId?: string): Promise<{ expiresAt: Date }> {
    return this.activateBoost(userId, true);
  }

  async purchaseSpotlight(userId: string, transactionId?: string): Promise<{ expiresAt: Date }> {
    await this.purchaseModel.create({
      userId: new Types.ObjectId(userId),
      type: PurchaseType.SPOTLIGHT,
      quantity: 1,
      priceCents: SPOTLIGHT_PRICE_CENTS,
      transactionId,
    });

    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours
    await this.subModel.findOneAndUpdate(
      { userId: new Types.ObjectId(userId) },
      { $set: { spotlightExpiresAt: expiresAt } },
      { upsert: true },
    );
    return { expiresAt };
  }

  // ── Roses ────────────────────────────────────────────────────────────

  async sendRose(fromUserId: string, toUserId: string, message?: string): Promise<void> {
    const sub = await this.getOrCreate(fromUserId);
    if ((sub.rosesBalance || 0) <= 0) {
      throw new BadRequestException('You have no roses. Buy a rose pack to send one.');
    }

    // Create rose record (upsert so re-sending doesn't duplicate)
    await this.roseModel.findOneAndUpdate(
      { fromUser: new Types.ObjectId(fromUserId), toUser: new Types.ObjectId(toUserId) },
      { $set: { seen: false, message } },
      { upsert: true },
    );

    // Deduct from balance
    await this.subModel.findOneAndUpdate(
      { userId: new Types.ObjectId(fromUserId) },
      { $inc: { rosesBalance: -1 } },
    );
  }

  async getReceivedRoses(userId: string): Promise<any[]> {
    const roses = await this.roseModel
      .find({ toUser: new Types.ObjectId(userId) })
      .sort({ createdAt: -1 })
      .lean();
    return roses.map((r) => ({
      ...r,
      fromUser: r.fromUser?.toString(),
      toUser: r.toUser?.toString(),
    }));
  }

  async markRoseSeen(userId: string, fromUserId: string): Promise<void> {
    await this.roseModel.updateOne(
      { fromUser: new Types.ObjectId(fromUserId), toUser: new Types.ObjectId(userId) },
      { $set: { seen: true } },
    );
  }

  // ── Batch helper for discover feed priority ──────────────────────────

  /** Returns which userIds from the given list have an active boost or spotlight. */
  async getActiveFeatureUsers(userIds: string[]): Promise<{ boosted: Set<string>; spotlighted: Set<string> }> {
    const now = new Date();
    const objectIds = userIds.map((id) => new Types.ObjectId(id));
    const subs = await this.subModel
      .find({
        userId: { $in: objectIds },
        $or: [
          { boostExpiresAt: { $gt: now } },
          { spotlightExpiresAt: { $gt: now } },
        ],
      })
      .select('userId boostExpiresAt spotlightExpiresAt')
      .lean();

    const boosted = new Set<string>();
    const spotlighted = new Set<string>();
    for (const s of subs) {
      const uid = s.userId.toString();
      if (s.boostExpiresAt && s.boostExpiresAt > now) boosted.add(uid);
      if (s.spotlightExpiresAt && s.spotlightExpiresAt > now) spotlighted.add(uid);
    }
    return { boosted, spotlighted };
  }

  // ── Spotlight helpers ────────────────────────────────────────────────

  async isSpotlightActive(userId: string): Promise<boolean> {
    const sub = await this.subModel.findOne({ userId: new Types.ObjectId(userId) }).lean();
    return !!(sub?.spotlightExpiresAt && sub.spotlightExpiresAt > new Date());
  }

  // ── Boost helpers ────────────────────────────────────────────────────

  async isBoostActive(userId: string): Promise<boolean> {
    const sub = await this.subModel.findOne({ userId: new Types.ObjectId(userId) }).lean();
    return !!(sub?.boostExpiresAt && sub.boostExpiresAt > new Date());
  }

  async setPassportLocation(userId: string, location: { lat: number; lng: number; city?: string; country?: string } | null): Promise<void> {
    const sub = await this.getOrCreate(userId);
    if (!TIER_LIMITS[sub.tier].passport && location !== null) {
      throw new Error('Passport is a Gold/Platinum feature.');
    }
    await this.subModel.findOneAndUpdate({ userId }, { passportLocation: location });
  }

  async setIncognitoMode(userId: string, enabled: boolean): Promise<void> {
    const sub = await this.getOrCreate(userId);
    if (!TIER_LIMITS[sub.tier].incognito && enabled) {
      throw new Error('Incognito Mode is a Platinum feature.');
    }
    await this.subModel.findOneAndUpdate({ userId }, { incognitoMode: enabled });
  }

  // Called by IAP webhook / mock endpoint
  async activateSubscription(userId: string, tier: SubscriptionTier, durationDays: number, transactionId?: string): Promise<SubscriptionDocument> {
    const expiresAt = new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000);
    const sub = await this.subModel.findOneAndUpdate(
      { userId: new Types.ObjectId(userId) },
      {
        $set: {
          tier,
          expiresAt,
          purchasedAt: new Date(),
          transactionId,
          // Reset monthly boost counter on new subscription
          monthlyBoostsUsed: 0,
          monthlyCounterResetAt: new Date(),
        },
      },
      { upsert: true, new: true },
    );
    return sub;
  }

  async getWhoLikedMe(userId: string): Promise<string[]> {
    const sub = await this.getOrCreate(userId);
    if (!TIER_LIMITS[sub.tier].seeWhoLikedYou) return [];
    return [];  // Caller (UserService) handles the Swipe query
  }

  async isTierAtLeast(userId: string, minTier: SubscriptionTier): Promise<boolean> {
    const sub = await this.getOrCreate(userId);
    const order = [SubscriptionTier.FREE, SubscriptionTier.GOLD, SubscriptionTier.PLATINUM];
    return order.indexOf(sub.tier) >= order.indexOf(minTier);
  }

  private async resetCountersIfNeeded(sub: SubscriptionDocument): Promise<void> {
    const now = new Date();
    const updates: any = {};

    // Daily reset (every 24h)
    const lastDailyReset = sub.dailyCounterResetAt;
    if (!lastDailyReset || now.getTime() - lastDailyReset.getTime() > 24 * 60 * 60 * 1000) {
      updates.dailyLikesUsed = 0;
      updates.dailySuperLikesUsed = 0;
      updates.dailyUndosUsed = 0;
      updates.dailyCounterResetAt = now;
    }

    // Monthly reset
    const lastMonthlyReset = sub.monthlyCounterResetAt;
    if (!lastMonthlyReset || now.getTime() - lastMonthlyReset.getTime() > 30 * 24 * 60 * 60 * 1000) {
      updates.monthlyBoostsUsed = 0;
      updates.monthlyCounterResetAt = now;
    }

    if (Object.keys(updates).length > 0) {
      await sub.updateOne({ $set: updates });
      Object.assign(sub, updates);
    }
  }
}
