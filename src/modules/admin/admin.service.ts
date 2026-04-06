import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from '../user/schemas/user.schema';
import { Profile, ProfileDocument } from '../profile/schemas/profile.schema';
import { Report, ReportDocument, ReportStatus } from '../moderation/schemas/report.schema';
import { Subscription, SubscriptionDocument, SubscriptionTier } from '../subscription/schemas/subscription.schema';
import { Swipe, SwipeDocument, SwipeType } from '../swipe/schemas/swipe.schema';
import { Match, MatchDocument } from '../match/schemas/match.schema';
import { Message, MessageDocument } from '../chat/schemas/message.schema';
import { Broadcast, BroadcastDocument, BroadcastStatus } from './schemas/broadcast.schema';

@Injectable()
export class AdminService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Profile.name) private readonly profileModel: Model<ProfileDocument>,
    @InjectModel(Report.name) private readonly reportModel: Model<ReportDocument>,
    @InjectModel(Subscription.name) private readonly subModel: Model<SubscriptionDocument>,
    @InjectModel(Swipe.name) private readonly swipeModel: Model<SwipeDocument>,
    @InjectModel(Match.name) private readonly matchModel: Model<MatchDocument>,
    @InjectModel(Message.name) private readonly messageModel: Model<MessageDocument>,
    @InjectModel(Broadcast.name) private readonly broadcastModel: Model<BroadcastDocument>,
  ) {}

  // ─── 1. Search Users ────────────────────────────────────────────────────────

  async searchUsers(query: string, page: number, limit: number) {
    const skip = (page - 1) * limit;
    const regex = new RegExp(query, 'i');

    // Find users matching email or phone
    const userFilter = query
      ? { $or: [{ email: regex }, { phone: regex }] }
      : {};

    // Find profiles matching name
    const profileFilter = query ? { name: regex } : {};

    // Get user IDs matching by name from profiles
    const profileMatches = query
      ? await this.profileModel.find(profileFilter).select('userId').lean()
      : [];
    const profileUserIds = profileMatches.map((p) => p.userId);

    // Merge: users matching email/phone OR users whose profile name matches
    let combinedUserFilter: any = userFilter;
    if (query) {
      combinedUserFilter = {
        $or: [
          { email: regex },
          { phone: regex },
          { _id: { $in: profileUserIds } },
        ],
      };
    }

    const [users, total] = await Promise.all([
      this.userModel
        .find(combinedUserFilter)
        .skip(skip)
        .limit(limit)
        .lean(),
      this.userModel.countDocuments(combinedUserFilter),
    ]);

    const userIds = users.map((u) => (u as any)._id);

    const [profiles, subscriptions] = await Promise.all([
      this.profileModel
        .find({ userId: { $in: userIds } })
        .select('userId name photos lastActive')
        .lean(),
      this.subModel
        .find({ userId: { $in: userIds } })
        .select('userId tier')
        .lean(),
    ]);

    const profileMap = new Map(profiles.map((p) => [p.userId.toString(), p]));
    const subMap = new Map(subscriptions.map((s) => [s.userId.toString(), s]));

    const result = users.map((u: any) => {
      const profile = profileMap.get(u._id.toString());
      const sub = subMap.get(u._id.toString());
      return {
        userId: u._id.toString(),
        name: profile?.name ?? null,
        email: u.email ?? null,
        phone: u.phone ?? null,
        isBanned: u.isBanned,
        isShadowBanned: u.isShadowBanned ?? false,
        isAdmin: u.isAdmin ?? false,
        isActive: u.isActive,
        strikeCount: u.strikeCount,
        tier: sub?.tier ?? SubscriptionTier.FREE,
        createdAt: u.createdAt,
        lastActive: profile?.lastActive ?? null,
        photoUrl: profile?.photos?.[0]?.url ?? null,
      };
    });

    return {
      users: result,
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  // ─── 2. Get User Detail ──────────────────────────────────────────────────────

  async getUserDetail(userId: string) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid userId');
    }

    const [user, profile, subscription, reportCount] = await Promise.all([
      this.userModel.findById(userId).lean(),
      this.profileModel.findOne({ userId: new Types.ObjectId(userId) }).lean(),
      this.subModel.findOne({ userId: new Types.ObjectId(userId) }).lean(),
      this.reportModel.countDocuments({ reportedUserId: new Types.ObjectId(userId) }),
    ]);

    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    return {
      user,
      profile,
      subscription,
      reportCount,
    };
  }

  // ─── 3. Ban User ─────────────────────────────────────────────────────────────

  async banUser(userId: string, reason: string, adminId: string, permanent: boolean) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid userId');
    }

    const update: any = {
      isBanned: true,
      banReason: reason,
      bannedAt: new Date(),
      isActive: permanent ? false : true,
    };

    if (!permanent) {
      update.banExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    } else {
      update.$unset = { banExpiresAt: 1 };
    }

    const updated = await this.userModel
      .findByIdAndUpdate(userId, update, { new: true })
      .lean();

    if (!updated) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    return updated;
  }

  // ─── 4. Shadow Ban User ──────────────────────────────────────────────────────

  async shadowBanUser(userId: string, adminId: string) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid userId');
    }

    const updated = await this.userModel
      .findByIdAndUpdate(
        userId,
        { isShadowBanned: true, isActive: true },
        { new: true },
      )
      .lean();

    if (!updated) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    return updated;
  }

  // ─── 5. Unban User ───────────────────────────────────────────────────────────

  async unbanUser(userId: string) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid userId');
    }

    const updated = await this.userModel
      .findByIdAndUpdate(
        userId,
        {
          isBanned: false,
          isShadowBanned: false,
          isActive: true,
          $unset: { banReason: 1, bannedAt: 1, banExpiresAt: 1 },
        },
        { new: true },
      )
      .lean();

    if (!updated) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    return updated;
  }

  // ─── 6. Get Report Queue ─────────────────────────────────────────────────────

  async getReportQueue(status: string, page: number, limit: number) {
    const skip = (page - 1) * limit;
    const severityOrder = { critical: 0, high: 1, medium: 2, low: 3 };

    const filter: any = { status: status || ReportStatus.PENDING };

    const [reports, total] = await Promise.all([
      this.reportModel
        .find(filter)
        .sort({ createdAt: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.reportModel.countDocuments(filter),
    ]);

    // Sort by severity in-memory using the order map (ascending: critical first)
    reports.sort((a, b) => {
      const aSev = (severityOrder as any)[a.severity] ?? 99;
      const bSev = (severityOrder as any)[b.severity] ?? 99;
      if (aSev !== bSev) return aSev - bSev;
      return new Date((a as any).createdAt).getTime() - new Date((b as any).createdAt).getTime();
    });

    const reporterIds = reports.map((r) => r.reporterId);
    const reportedIds = reports.map((r) => r.reportedUserId);
    const allIds = [...reporterIds, ...reportedIds];

    const profiles = await this.profileModel
      .find({ userId: { $in: allIds } })
      .select('userId name photos')
      .lean();

    const profileMap = new Map(profiles.map((p) => [p.userId.toString(), p]));

    const enriched = reports.map((r) => {
      const reporterProfile = profileMap.get(r.reporterId.toString());
      const reportedProfile = profileMap.get(r.reportedUserId.toString());
      return {
        _id: r._id,
        category: r.category,
        severity: r.severity,
        status: r.status,
        details: r.details ?? null,
        createdAt: (r as any).createdAt,
        reporter: {
          userId: r.reporterId.toString(),
          name: reporterProfile?.name ?? null,
        },
        reportedUser: {
          userId: r.reportedUserId.toString(),
          name: reportedProfile?.name ?? null,
          photoUrl: reportedProfile?.photos?.[0]?.url ?? null,
        },
      };
    });

    return {
      reports: enriched,
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  // ─── 7. Triage Report ────────────────────────────────────────────────────────

  async triageReport(
    reportId: string,
    action: 'accept' | 'dismiss' | 'escalate',
    note: string,
    adminId: string,
  ) {
    if (!Types.ObjectId.isValid(reportId)) {
      throw new BadRequestException('Invalid reportId');
    }

    const report = await this.reportModel.findById(reportId).lean();
    if (!report) {
      throw new NotFoundException(`Report ${reportId} not found`);
    }

    let newStatus: ReportStatus;
    if (action === 'accept') {
      newStatus = ReportStatus.RESOLVED_ACTION_TAKEN;
    } else if (action === 'dismiss') {
      newStatus = ReportStatus.RESOLVED_NO_VIOLATION;
    } else {
      newStatus = ReportStatus.UNDER_REVIEW;
    }

    const updated = await this.reportModel
      .findByIdAndUpdate(
        reportId,
        {
          status: newStatus,
          resolvedBy: adminId,
          resolvedAt: new Date(),
          resolutionNote: note,
        },
        { new: true },
      )
      .lean();

    // If accepting, apply a 30-day ban to the reported user
    if (action === 'accept') {
      await this.banUser(
        report.reportedUserId.toString(),
        `Report action taken: ${report.category}. ${note ?? ''}`.trim(),
        adminId,
        false,
      );
    }

    return updated;
  }

  // ─── 8. Get Photo Moderation Queue ──────────────────────────────────────────

  async getPhotoModerationQueue(page: number, limit: number) {
    const skip = (page - 1) * limit;

    const filter = { 'photos.verificationStatus': 'pending' };

    const [profiles, total] = await Promise.all([
      this.profileModel
        .find(filter)
        .select('userId name photos')
        .skip(skip)
        .limit(limit)
        .lean(),
      this.profileModel.countDocuments(filter),
    ]);

    const items = profiles.map((p) => ({
      userId: p.userId.toString(),
      name: p.name,
      photos: p.photos.filter((ph) => ph.verificationStatus === 'pending'),
    }));

    return {
      items,
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  // ─── 9. Moderate Photo ───────────────────────────────────────────────────────

  async moderatePhoto(
    userId: string,
    storagePath: string,
    action: 'approve' | 'reject',
    reason?: string,
  ) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid userId');
    }

    const profile = await this.profileModel
      .findOne({ userId: new Types.ObjectId(userId) });

    if (!profile) {
      throw new NotFoundException(`Profile for user ${userId} not found`);
    }

    const photo = profile.photos.find((p) => p.storagePath === storagePath);
    if (!photo) {
      throw new NotFoundException(`Photo with storagePath "${storagePath}" not found`);
    }

    photo.verificationStatus = action === 'approve' ? 'approved' as any : 'rejected' as any;
    if (action === 'reject' && reason) {
      photo.rejectionReason = reason;
    }

    await profile.save();
    return profile.toObject();
  }

  // ─── 10. Get Subscription Stats ──────────────────────────────────────────────

  async getSubscriptionStats() {
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const [byTierAgg, newThisMonth, churned] = await Promise.all([
      this.subModel.aggregate([
        {
          $group: {
            _id: '$tier',
            count: { $sum: 1 },
          },
        },
      ]),
      this.subModel.countDocuments({
        tier: { $ne: SubscriptionTier.FREE },
        purchasedAt: { $gte: thirtyDaysAgo },
      }),
      this.subModel.countDocuments({
        tier: { $ne: SubscriptionTier.FREE },
        expiresAt: { $lt: now },
      }),
    ]);

    const byTier: Record<string, number> = {
      [SubscriptionTier.FREE]: 0,
      [SubscriptionTier.GOLD]: 0,
      [SubscriptionTier.PLATINUM]: 0,
    };

    for (const entry of byTierAgg) {
      byTier[entry._id] = entry.count;
    }

    const totalPaid = byTier[SubscriptionTier.GOLD] + byTier[SubscriptionTier.PLATINUM];

    const estimatedMRR =
      byTier[SubscriptionTier.GOLD] * 9.99 +
      byTier[SubscriptionTier.PLATINUM] * 19.99;

    return {
      totalPaid,
      byTier: {
        free: byTier[SubscriptionTier.FREE],
        gold: byTier[SubscriptionTier.GOLD],
        platinum: byTier[SubscriptionTier.PLATINUM],
      },
      newThisMonth,
      churned,
      estimatedMRR: parseFloat(estimatedMRR.toFixed(2)),
    };
  }

  // ─── 11. Get Active Broadcasts ───────────────────────────────────────────────

  async getActiveBroadcasts() {
    const now = new Date();
    return this.broadcastModel
      .find({
        status: BroadcastStatus.PUBLISHED,
        $or: [
          { expiresAt: { $gt: now } },
          { expiresAt: { $exists: false } },
          { expiresAt: null },
        ],
      })
      .sort({ publishedAt: -1 })
      .lean();
  }

  // ─── 12. Create Broadcast ────────────────────────────────────────────────────

  async createBroadcast(
    data: {
      title: string;
      body: string;
      ctaLabel?: string;
      ctaUrl?: string;
      type: string;
      expiresAt?: Date;
    },
    adminId: string,
  ) {
    const broadcast = await this.broadcastModel.create({
      ...data,
      status: BroadcastStatus.PUBLISHED,
      publishedAt: new Date(),
      createdBy: new Types.ObjectId(adminId),
    });
    return broadcast.toObject();
  }

  // ─── 13. Get Dashboard Metrics ───────────────────────────────────────────────

  async getDashboardMetrics() {
    const now = new Date();
    const oneDayAgo = new Date(now.getTime() - 86400000);
    const sevenDaysAgo = new Date(now.getTime() - 7 * 86400000);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 86400000);

    // DAU / MAU
    const [dau, mau] = await Promise.all([
      this.profileModel.countDocuments({ lastActive: { $gte: oneDayAgo } }),
      this.profileModel.countDocuments({ lastActive: { $gte: thirtyDaysAgo } }),
    ]);

    // Swipe volume (last 24h)
    const [totalSwipes24h, likeSwipes24h] = await Promise.all([
      this.swipeModel.countDocuments({ createdAt: { $gte: oneDayAgo } }),
      this.swipeModel.countDocuments({
        createdAt: { $gte: oneDayAgo },
        type: { $in: [SwipeType.LIKE, SwipeType.SUPERLIKE] },
      }),
    ]);
    const likeRatio =
      totalSwipes24h > 0
        ? Math.round((likeSwipes24h / totalSwipes24h) * 100)
        : 0;

    // Match rate (last 7d): matches / likes
    const [likes7d, matches7d] = await Promise.all([
      this.swipeModel.countDocuments({
        createdAt: { $gte: sevenDaysAgo },
        type: { $in: [SwipeType.LIKE, SwipeType.SUPERLIKE] },
      }),
      this.matchModel.countDocuments({ createdAt: { $gte: sevenDaysAgo } }),
    ]);
    const matchRate =
      likes7d > 0 ? Math.round((matches7d / likes7d) * 100) : 0;

    // Message rate (last 7d): matches with at least 1 message / total matches
    const matchIds7d = (
      await this.matchModel
        .find({ createdAt: { $gte: sevenDaysAgo } })
        .select('_id')
        .lean()
    ).map((m) => m._id);

    const matchesWithMessages =
      matchIds7d.length > 0
        ? (
            await this.messageModel.distinct('matchId', {
              matchId: { $in: matchIds7d },
            })
          ).length
        : 0;

    const messageRate =
      matchIds7d.length > 0
        ? Math.round((matchesWithMessages / matchIds7d.length) * 100)
        : 0;

    // Subscription conversion rate
    const [totalUsers, paidUsers] = await Promise.all([
      this.userModel.countDocuments({ isActive: true }),
      this.subModel.countDocuments({ tier: { $ne: SubscriptionTier.FREE } }),
    ]);
    const conversionRate =
      totalUsers > 0 ? Math.round((paidUsers / totalUsers) * 100) : 0;

    // Report rate: reports in last 24h / DAU
    const reportsToday = await this.reportModel.countDocuments({
      createdAt: { $gte: oneDayAgo },
    });
    const reportRate =
      dau > 0 ? parseFloat(((reportsToday / dau) * 100).toFixed(2)) : 0;

    // ─── Retention cohorts ───────────────────────────────────────────────────

    // D1: cohort created ~2 days ago, active within last 1 day
    const d1CohortStart = new Date(now.getTime() - 2 * 86400000);
    const d1CohortEnd = new Date(now.getTime() - 1 * 86400000);
    const d1ActiveThreshold = new Date(now.getTime() - 1 * 86400000);

    // D7: cohort created ~8 days ago, active within last 7 days
    const d7CohortStart = new Date(now.getTime() - 8 * 86400000);
    const d7CohortEnd = new Date(now.getTime() - 7 * 86400000);
    const d7ActiveThreshold = new Date(now.getTime() - 7 * 86400000);

    // D30: cohort created ~31 days ago, active within last 30 days
    const d30CohortStart = new Date(now.getTime() - 31 * 86400000);
    const d30CohortEnd = new Date(now.getTime() - 30 * 86400000);
    const d30ActiveThreshold = new Date(now.getTime() - 30 * 86400000);

    const [d1CohortProfiles, d7CohortProfiles, d30CohortProfiles] =
      await Promise.all([
        this.profileModel
          .find({ createdAt: { $gte: d1CohortStart, $lt: d1CohortEnd } })
          .select('userId')
          .lean(),
        this.profileModel
          .find({ createdAt: { $gte: d7CohortStart, $lt: d7CohortEnd } })
          .select('userId')
          .lean(),
        this.profileModel
          .find({ createdAt: { $gte: d30CohortStart, $lt: d30CohortEnd } })
          .select('userId')
          .lean(),
      ]);

    const d1Ids = d1CohortProfiles.map((p) => p.userId);
    const d7Ids = d7CohortProfiles.map((p) => p.userId);
    const d30Ids = d30CohortProfiles.map((p) => p.userId);

    const [d1Retained, d7Retained, d30Retained] = await Promise.all([
      d1Ids.length > 0
        ? this.profileModel.countDocuments({
            userId: { $in: d1Ids },
            lastActive: { $gte: d1ActiveThreshold },
          })
        : Promise.resolve(0),
      d7Ids.length > 0
        ? this.profileModel.countDocuments({
            userId: { $in: d7Ids },
            lastActive: { $gte: d7ActiveThreshold },
          })
        : Promise.resolve(0),
      d30Ids.length > 0
        ? this.profileModel.countDocuments({
            userId: { $in: d30Ids },
            lastActive: { $gte: d30ActiveThreshold },
          })
        : Promise.resolve(0),
    ]);

    const d1 =
      d1Ids.length > 0 ? Math.round((d1Retained / d1Ids.length) * 100) : 0;
    const d7 =
      d7Ids.length > 0 ? Math.round((d7Retained / d7Ids.length) * 100) : 0;
    const d30 =
      d30Ids.length > 0 ? Math.round((d30Retained / d30Ids.length) * 100) : 0;

    return {
      dau,
      mau,
      swipeVolume24h: totalSwipes24h,
      likeRatio,
      matchRate,
      messageRate,
      conversionRate,
      reportsToday,
      reportRate,
      retention: { d1, d7, d30 },
    };
  }

  // ─── 14. List Broadcasts ─────────────────────────────────────────────────────

  async listBroadcasts(page: number, limit: number) {
    const skip = (page - 1) * limit;

    const [broadcasts, total] = await Promise.all([
      this.broadcastModel
        .find()
        .sort({ publishedAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.broadcastModel.countDocuments(),
    ]);

    return {
      broadcasts,
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }
}
