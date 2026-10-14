import {
  Injectable,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Subscription, SubscriptionDocument, SubscriptionTier } from './schemas/subscription.schema';
import { Purchase, PurchaseDocument, PurchaseType } from './schemas/purchase.schema';
import { Rose, RoseDocument } from './schemas/rose.schema';
import { PurchaseProof, PurchaseVerificationService } from './purchase-verification.service';
import { UserAccessService } from '../../common/safety/user-access.service';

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

// Monthly list price per tier (cents) — used to record subscription purchases
export const TIER_MONTHLY_PRICE_CENTS = {
  [SubscriptionTier.GOLD]: 999,
  [SubscriptionTier.PLATINUM]: 1999,
};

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

const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class SubscriptionService {
  constructor(
    @InjectModel(Subscription.name) private subModel: Model<SubscriptionDocument>,
    @InjectModel(Purchase.name) private purchaseModel: Model<PurchaseDocument>,
    @InjectModel(Rose.name) private roseModel: Model<RoseDocument>,
    private readonly verifier: PurchaseVerificationService,
    private readonly userAccess: UserAccessService,
  ) {}

  /** Returns the user's subscription, creating it atomically (safe under concurrent first requests). */
  async getOrCreate(userId: string): Promise<SubscriptionDocument> {
    const uid = new Types.ObjectId(userId);
    let sub: SubscriptionDocument;
    try {
      sub = await this.subModel.findOneAndUpdate(
        { userId: uid },
        { $setOnInsert: { userId: uid } },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      );
    } catch (err) {
      // Two concurrent upserts can race on the unique index — the loser just reads the winner's doc
      if (err?.code !== 11000) throw err;
      sub = await this.subModel.findOne({ userId: uid });
    }

    // Expired paid plan → downgrade and switch off paid-only features
    if (sub.tier !== SubscriptionTier.FREE && sub.expiresAt && sub.expiresAt < new Date()) {
      await this.subModel.updateOne(
        { _id: sub._id, tier: sub.tier },
        { $set: { tier: SubscriptionTier.FREE, incognitoMode: false, passportLocation: null } },
      );
      sub.tier = SubscriptionTier.FREE;
      sub.incognitoMode = false;
      sub.passportLocation = null;
    }
    return sub;
  }

  async getStatus(userId: string) {
    const sub = await this.prepare(userId);
    const limits = TIER_LIMITS[sub.tier];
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

  // ── Usage limits (atomic check-and-consume) ──────────────────────────

  async consumeLike(userId: string): Promise<void> {
    const sub = await this.prepare(userId);
    const limits = TIER_LIMITS[sub.tier];
    if (limits.unlimitedLikes) return;
    const res = await this.subModel.updateOne(
      { _id: sub._id, dailyLikesUsed: { $lt: limits.dailyLikes } },
      { $inc: { dailyLikesUsed: 1 } },
    );
    if (res.modifiedCount === 0) {
      throw new ForbiddenException(`You've reached your daily like limit. Upgrade to Gold for unlimited likes.`);
    }
  }

  async consumeSuperLike(userId: string): Promise<void> {
    const sub = await this.prepare(userId);
    const limits = TIER_LIMITS[sub.tier];
    if (limits.unlimitedSuperLikes) return;

    // Daily allotment first, then the purchased balance
    const daily = await this.subModel.updateOne(
      { _id: sub._id, dailySuperLikesUsed: { $lt: limits.dailySuperLikes } },
      { $inc: { dailySuperLikesUsed: 1 } },
    );
    if (daily.modifiedCount > 0) return;

    const balance = await this.subModel.updateOne(
      { _id: sub._id, superLikesBalance: { $gt: 0 } },
      { $inc: { superLikesBalance: -1 } },
    );
    if (balance.modifiedCount === 0) {
      throw new ForbiddenException(`You've used all your Super Likes. Buy a pack to send more.`);
    }
  }

  async consumeUndo(userId: string): Promise<void> {
    const sub = await this.prepare(userId);
    const limits = TIER_LIMITS[sub.tier];
    if (limits.unlimitedUndos) return;
    const res = await this.subModel.updateOne(
      { _id: sub._id, dailyUndosUsed: { $lt: limits.dailyUndos } },
      { $inc: { dailyUndosUsed: 1 } },
    );
    if (res.modifiedCount === 0) {
      throw new ForbiddenException(`You've used your rewind for today. Upgrade for more.`);
    }
  }

  /** Give back a consumed like/super like when the swipe itself could not be recorded. */
  async refundSwipe(userId: string, type: 'like' | 'superlike'): Promise<void> {
    const field = type === 'like' ? 'dailyLikesUsed' : 'dailySuperLikesUsed';
    await this.subModel.updateOne(
      { userId: new Types.ObjectId(userId), [field]: { $gt: 0 } },
      { $inc: { [field]: -1 } },
    );
  }

  async activateBoost(userId: string): Promise<{ expiresAt: Date }> {
    const sub = await this.prepare(userId);
    const limits = TIER_LIMITS[sub.tier];

    if (limits.monthlyBoosts === 0) {
      throw new BadRequestException('Boost is not available on your current plan. Buy a Boost or upgrade.');
    }
    const res = await this.subModel.updateOne(
      { _id: sub._id, monthlyBoostsUsed: { $lt: limits.monthlyBoosts } },
      { $inc: { monthlyBoostsUsed: 1 } },
    );
    if (res.modifiedCount === 0) {
      throw new BadRequestException('You have used all your boosts for this month. Buy an extra Boost.');
    }
    return this.startBoost(sub._id);
  }

  // ── Shop: verified purchases ─────────────────────────────────────────

  async purchaseSuperLikePack(userId: string, packIndex: number, proof: PurchaseProof): Promise<{ newBalance: number }> {
    const pack = SUPER_LIKE_PACKS[packIndex];
    if (!pack) throw new BadRequestException('Invalid pack selection');

    await this.recordPurchase(userId, PurchaseType.SUPER_LIKE_PACK, pack.quantity, pack.priceCents, proof);
    await this.getOrCreate(userId);
    const updated = await this.subModel.findOneAndUpdate(
      { userId: new Types.ObjectId(userId) },
      { $inc: { superLikesBalance: pack.quantity } },
      { new: true },
    );
    return { newBalance: updated.superLikesBalance };
  }

  async purchaseRosePack(userId: string, packIndex: number, proof: PurchaseProof): Promise<{ newBalance: number }> {
    const pack = ROSE_PACKS[packIndex];
    if (!pack) throw new BadRequestException('Invalid pack selection');

    await this.recordPurchase(userId, PurchaseType.ROSE_PACK, pack.quantity, pack.priceCents, proof);
    await this.getOrCreate(userId);
    const updated = await this.subModel.findOneAndUpdate(
      { userId: new Types.ObjectId(userId) },
      { $inc: { rosesBalance: pack.quantity } },
      { new: true },
    );
    return { newBalance: updated.rosesBalance };
  }

  async purchaseBoost(userId: string, proof: PurchaseProof): Promise<{ expiresAt: Date }> {
    await this.recordPurchase(userId, PurchaseType.BOOST, 1, BOOST_PRICE_CENTS, proof);
    const sub = await this.getOrCreate(userId);
    return this.startBoost(sub._id);
  }

  async purchaseSpotlight(userId: string, proof: PurchaseProof): Promise<{ expiresAt: Date }> {
    await this.recordPurchase(userId, PurchaseType.SPOTLIGHT, 1, SPOTLIGHT_PRICE_CENTS, proof);
    const sub = await this.getOrCreate(userId);
    const expiresAt = new Date(Date.now() + DAY_MS); // 24 hours
    await this.subModel.updateOne({ _id: sub._id }, { $set: { spotlightExpiresAt: expiresAt } });
    return { expiresAt };
  }

  /** Paid subscription via the app stores. */
  async activateSubscription(
    userId: string,
    tier: SubscriptionTier,
    durationDays: number,
    proof: PurchaseProof,
  ): Promise<SubscriptionDocument> {
    if (tier === SubscriptionTier.FREE) throw new BadRequestException('Cannot purchase the free tier');

    const months = Math.max(1, Math.ceil(durationDays / 30));
    await this.recordPurchase(
      userId,
      tier === SubscriptionTier.GOLD ? PurchaseType.SUBSCRIPTION_GOLD : PurchaseType.SUBSCRIPTION_PLATINUM,
      1,
      TIER_MONTHLY_PRICE_CENTS[tier] * months,
      proof,
    );
    return this.applyTier(userId, tier, durationDays, proof.transactionId);
  }

  /** Admin grant (support / comps). Recorded as a zero-price purchase for auditability. */
  async grantSubscription(userId: string, tier: SubscriptionTier, durationDays: number): Promise<SubscriptionDocument> {
    await this.getOrCreate(userId);
    if (tier === SubscriptionTier.FREE) {
      return this.subModel.findOneAndUpdate(
        { userId: new Types.ObjectId(userId) },
        { $set: { tier, incognitoMode: false, passportLocation: null }, $unset: { expiresAt: 1 } },
        { new: true },
      );
    }
    await this.purchaseModel.create({
      userId: new Types.ObjectId(userId),
      type: tier === SubscriptionTier.GOLD ? PurchaseType.SUBSCRIPTION_GOLD : PurchaseType.SUBSCRIPTION_PLATINUM,
      quantity: 1,
      priceCents: 0,
      platform: 'admin',
    });
    return this.applyTier(userId, tier, durationDays);
  }

  // ── Roses ────────────────────────────────────────────────────────────

  async sendRose(fromUserId: string, toUserId: string, message?: string): Promise<void> {
    if (fromUserId === toUserId) throw new BadRequestException('You cannot send a rose to yourself');
    await this.userAccess.assertCanInteract(fromUserId, toUserId);

    const sub = await this.getOrCreate(fromUserId);
    const debit = await this.subModel.updateOne(
      { _id: sub._id, rosesBalance: { $gt: 0 } },
      { $inc: { rosesBalance: -1 } },
    );
    if (debit.modifiedCount === 0) {
      throw new BadRequestException('You have no roses. Buy a rose pack to send one.');
    }

    try {
      // Upsert so re-sending to the same person refreshes the existing rose
      await this.roseModel.findOneAndUpdate(
        { fromUser: new Types.ObjectId(fromUserId), toUser: new Types.ObjectId(toUserId) },
        { $set: { seen: false, message } },
        { upsert: true },
      );
    } catch (err) {
      await this.subModel.updateOne({ _id: sub._id }, { $inc: { rosesBalance: 1 } });
      throw err;
    }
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

  // ── Batch helpers for discover feed ──────────────────────────────────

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

  /** Users currently hidden by Incognito Mode (active, non-expired Platinum). */
  async getIncognitoUserIds(): Promise<Types.ObjectId[]> {
    const ids = await this.subModel
      .find({
        incognitoMode: true,
        tier: SubscriptionTier.PLATINUM,
        $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
      })
      .distinct('userId');
    return ids.map((id) => new Types.ObjectId(id.toString()));
  }

  async isSpotlightActive(userId: string): Promise<boolean> {
    const sub = await this.subModel.findOne({ userId: new Types.ObjectId(userId) }).lean();
    return !!(sub?.spotlightExpiresAt && sub.spotlightExpiresAt > new Date());
  }

  async isBoostActive(userId: string): Promise<boolean> {
    const sub = await this.subModel.findOne({ userId: new Types.ObjectId(userId) }).lean();
    return !!(sub?.boostExpiresAt && sub.boostExpiresAt > new Date());
  }

  async setPassportLocation(userId: string, location: { lat: number; lng: number; city?: string; country?: string } | null): Promise<void> {
    const sub = await this.getOrCreate(userId);
    if (!TIER_LIMITS[sub.tier].passport && location !== null) {
      throw new ForbiddenException('Passport is a Gold/Platinum feature.');
    }
    await this.subModel.updateOne({ _id: sub._id }, { passportLocation: location });
  }

  async setIncognitoMode(userId: string, enabled: boolean): Promise<void> {
    const sub = await this.getOrCreate(userId);
    if (!TIER_LIMITS[sub.tier].incognito && enabled) {
      throw new ForbiddenException('Incognito Mode is a Platinum feature.');
    }
    await this.subModel.updateOne({ _id: sub._id }, { incognitoMode: enabled });
  }

  async isTierAtLeast(userId: string, minTier: SubscriptionTier): Promise<boolean> {
    const sub = await this.getOrCreate(userId);
    const order = [SubscriptionTier.FREE, SubscriptionTier.GOLD, SubscriptionTier.PLATINUM];
    return order.indexOf(sub.tier) >= order.indexOf(minTier);
  }

  // ── Internals ────────────────────────────────────────────────────────

  private async prepare(userId: string): Promise<SubscriptionDocument> {
    const sub = await this.getOrCreate(userId);
    await this.resetCountersIfNeeded(sub);
    return sub;
  }

  /** Verifies the store receipt, then records the purchase (unique transactionId blocks replays). */
  private async recordPurchase(
    userId: string,
    type: PurchaseType,
    quantity: number,
    priceCents: number,
    proof: PurchaseProof,
  ): Promise<void> {
    await this.verifier.verify(proof);
    try {
      await this.purchaseModel.create({
        userId: new Types.ObjectId(userId),
        type,
        quantity,
        priceCents,
        transactionId: proof.transactionId,
        platform: proof.platform,
      });
    } catch (err) {
      if (err?.code === 11000) throw new ConflictException('This purchase has already been redeemed');
      throw err;
    }
  }

  private async applyTier(
    userId: string,
    tier: SubscriptionTier,
    durationDays: number,
    transactionId?: string,
  ): Promise<SubscriptionDocument> {
    const sub = await this.getOrCreate(userId);
    // Renewing the same tier extends from the current expiry instead of resetting it
    const base = sub.tier === tier && sub.expiresAt && sub.expiresAt > new Date() ? sub.expiresAt.getTime() : Date.now();
    const expiresAt = new Date(base + durationDays * DAY_MS);
    return this.subModel.findOneAndUpdate(
      { _id: sub._id },
      {
        $set: {
          tier,
          expiresAt,
          purchasedAt: new Date(),
          ...(transactionId && { transactionId }),
          // Reset monthly boost counter on new subscription
          monthlyBoostsUsed: 0,
          monthlyCounterResetAt: new Date(),
        },
      },
      { new: true },
    );
  }

  private async startBoost(subId: Types.ObjectId): Promise<{ expiresAt: Date }> {
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes
    await this.subModel.updateOne({ _id: subId }, { $set: { boostExpiresAt: expiresAt } });
    return { expiresAt };
  }

  /** Resets daily/monthly counters once per window. Conditional updates keep concurrent resets idempotent. */
  private async resetCountersIfNeeded(sub: SubscriptionDocument): Promise<void> {
    const now = new Date();
    const stale = (field: string, windowMs: number) => ({
      $or: [{ [field]: null }, { [field]: { $lt: new Date(now.getTime() - windowMs) } }],
    });

    const daily = await this.subModel.updateOne(
      { _id: sub._id, ...stale('dailyCounterResetAt', DAY_MS) },
      { $set: { dailyLikesUsed: 0, dailySuperLikesUsed: 0, dailyUndosUsed: 0, dailyCounterResetAt: now } },
    );
    if (daily.modifiedCount > 0) {
      Object.assign(sub, { dailyLikesUsed: 0, dailySuperLikesUsed: 0, dailyUndosUsed: 0, dailyCounterResetAt: now });
    }

    const monthly = await this.subModel.updateOne(
      { _id: sub._id, ...stale('monthlyCounterResetAt', 30 * DAY_MS) },
      { $set: { monthlyBoostsUsed: 0, monthlyCounterResetAt: now } },
    );
    if (monthly.modifiedCount > 0) {
      Object.assign(sub, { monthlyBoostsUsed: 0, monthlyCounterResetAt: now });
    }
  }
}
