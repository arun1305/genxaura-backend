import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from '../user/schemas/user.schema';
import { Profile, ProfileDocument } from '../profile/schemas/profile.schema';
import {
  Report,
  ReportDocument,
  ReportStatus,
  OPEN_REPORT_STATUSES,
  RESOLVED_REPORT_STATUSES,
  SEVERITY_RANK_STAGE,
} from '../moderation/schemas/report.schema';
import { Subscription, SubscriptionDocument, SubscriptionTier } from '../subscription/schemas/subscription.schema';
import { Swipe, SwipeDocument, SwipeType } from '../swipe/schemas/swipe.schema';
import { Match, MatchDocument } from '../match/schemas/match.schema';
import { Message, MessageDocument } from '../chat/schemas/message.schema';
import { Broadcast, BroadcastDocument, BroadcastStatus } from './schemas/broadcast.schema';
import { ModerationService } from '../moderation/moderation.service';
import { isBanActive } from '../../common/utils/account-status';

/** Fields that must never leave the API, even to admins. */
const SECRET_USER_FIELDS = '-password -refreshToken -fcmToken';

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export type AdminUserStatus = 'active' | 'suspended' | 'banned' | 'shadow_banned' | 'deactivated';

function userStatus(u: any): AdminUserStatus {
  if (u.isActive === false) return 'deactivated';
  if (isBanActive(u)) return u.banExpiresAt ? 'suspended' : 'banned';
  if (u.isShadowBanned) return 'shadow_banned';
  return 'active';
}

const clampPaging = (page: number, limit: number) => ({
  page: Math.max(1, page || 1),
  limit: Math.min(100, Math.max(1, limit || 20)),
});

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
    private readonly moderationService: ModerationService,
  ) {}

  // ─── 1. Search Users ────────────────────────────────────────────────────────

  async searchUsers(query: string, page: number, limit: number) {
    ({ page, limit } = clampPaging(page, limit));
    const skip = (page - 1) * limit;
    query = (query || '').trim().slice(0, 100);
    // Treat input literally — "+91…" or "(" must not be parsed as a regex
    const regex = new RegExp(escapeRegex(query), 'i');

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
        .select(SECRET_USER_FIELDS)
        .sort({ createdAt: -1 })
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
        status: userStatus(u),
        isBanned: u.isBanned,
        isShadowBanned: u.isShadowBanned ?? false,
        isAdmin: u.isAdmin ?? false,
        isActive: u.isActive,
        strikeCount: u.strikeCount,
        banExpiresAt: u.banExpiresAt ?? null,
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

  async getUserDetail(userId: string): Promise<Record<string, any>> {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid userId');
    }

    const [user, profile, subscription, reportCount] = await Promise.all([
      this.userModel.findById(userId).select(SECRET_USER_FIELDS).lean(),
      this.profileModel.findOne({ userId: new Types.ObjectId(userId) }).lean(),
      this.subModel.findOne({ userId: new Types.ObjectId(userId) }).lean(),
      this.reportModel.countDocuments({ reportedUserId: new Types.ObjectId(userId) }),
    ]);

    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    return {
      user: { ...user, status: userStatus(user) },
      profile,
      subscription,
      reportCount,
    };
  }

  // ─── 3. Ban User ─────────────────────────────────────────────────────────────

  async banUser(userId: string, reason: string, adminId: string, permanent: boolean): Promise<Record<string, any>> {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid userId');
    }
    if (userId === adminId) throw new BadRequestException('You cannot ban yourself');

    const target = await this.userModel.findById(userId).select('isAdmin').lean();
    if (!target) throw new NotFoundException(`User ${userId} not found`);
    if (target.isAdmin) throw new BadRequestException('Admins cannot be banned');

    // Ban state is separate from isActive (account deactivation); a temporary ban lapses at banExpiresAt
    const update: any = {
      $set: { isBanned: true, banReason: reason, bannedAt: new Date() },
    };
    if (permanent) {
      update.$unset = { banExpiresAt: 1 };
    } else {
      update.$set.banExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    }

    const updated = await this.userModel
      .findByIdAndUpdate(userId, update, { new: true })
      .select(SECRET_USER_FIELDS)
      .lean();
    return { ...updated, status: userStatus(updated) };
  }

  // ─── 4. Shadow Ban User ──────────────────────────────────────────────────────

  async shadowBanUser(userId: string, adminId: string): Promise<Record<string, any>> {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid userId');
    }
    const target = await this.userModel.findById(userId).select('isAdmin').lean();
    if (!target) throw new NotFoundException(`User ${userId} not found`);
    if (target.isAdmin || userId === adminId) throw new BadRequestException('Admins cannot be shadow-banned');

    const updated = await this.userModel
      .findByIdAndUpdate(userId, { isShadowBanned: true }, { new: true })
      .select(SECRET_USER_FIELDS)
      .lean();
    return { ...updated, status: userStatus(updated) };
  }

  // ─── 5. Unban User ───────────────────────────────────────────────────────────

  async unbanUser(userId: string): Promise<Record<string, any>> {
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
      .select(SECRET_USER_FIELDS)
      .lean();

    if (!updated) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    return { ...updated, status: userStatus(updated) };
  }

  // ─── 6. Get Report Queue ─────────────────────────────────────────────────────

  async getReportQueue(status: string, page: number, limit: number) {
    ({ page, limit } = clampPaging(page, limit));
    const skip = (page - 1) * limit;

    const statusFilter: Record<string, any> = {
      pending: ReportStatus.PENDING,
      under_review: ReportStatus.UNDER_REVIEW,
      open: { $in: OPEN_REPORT_STATUSES },
      resolved: { $in: RESOLVED_REPORT_STATUSES },
    };
    let filter: any;
    if (!status || status === 'all') filter = {};
    else if (statusFilter[status]) filter = { status: statusFilter[status] };
    else if ((Object.values(ReportStatus) as string[]).includes(status)) filter = { status };
    else throw new BadRequestException('Invalid status filter');

    // Sort by severity (critical first) then age *before* paginating
    const [reports, total] = await Promise.all([
      this.reportModel.aggregate([
        { $match: filter },
        SEVERITY_RANK_STAGE,
        { $sort: { severityRank: 1, createdAt: 1 } },
        { $skip: skip },
        { $limit: limit },
      ]),
      this.reportModel.countDocuments(filter),
    ]);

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

    const isEscalation = action === 'escalate';
    const newStatus =
      action === 'accept'
        ? ReportStatus.RESOLVED_ACTION_TAKEN
        : action === 'dismiss'
        ? ReportStatus.RESOLVED_NO_VIOLATION
        : ReportStatus.UNDER_REVIEW;

    const updated = await this.reportModel
      .findByIdAndUpdate(
        reportId,
        {
          status: newStatus,
          resolvedBy: adminId,
          resolutionNote: note,
          // Escalation keeps the report open
          ...(isEscalation ? {} : { resolvedAt: new Date() }),
        },
        { new: true },
      )
      .lean();

    // Accepting a report: strike (3 strikes → permanent ban) plus a 30-day suspension
    if (action === 'accept') {
      const reportedId = report.reportedUserId.toString();
      const reason = `Report action taken: ${report.category}. ${note ?? ''}`.trim();
      await this.moderationService.issueStrike(reportedId, reason, reportId);
      const reported = await this.userModel.findById(reportedId).select('isBanned banExpiresAt isAdmin').lean();
      const permanentlyBanned = reported?.isBanned && !reported.banExpiresAt;
      if (reported && !reported.isAdmin && !permanentlyBanned) {
        await this.banUser(reportedId, reason, adminId, false);
      }
    }

    return updated;
  }

  // ─── 8. Get Photo Moderation Queue ──────────────────────────────────────────

  async getPhotoModerationQueue(page: number, limit: number) {
    ({ page, limit } = clampPaging(page, limit));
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
    // A paid plan only counts while it has not expired (expiry is applied lazily elsewhere)
    const activePaid = {
      tier: { $ne: SubscriptionTier.FREE },
      $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
    };

    const [byTierAgg, newThisMonth, churned, totalUsers] = await Promise.all([
      this.subModel.aggregate([{ $match: activePaid }, { $group: { _id: '$tier', count: { $sum: 1 } } }]),
      this.subModel.countDocuments({ ...activePaid, purchasedAt: { $gte: thirtyDaysAgo } }),
      // Plans that lapsed in the last 30 days (whether or not the lazy downgrade has run)
      this.subModel.countDocuments({ expiresAt: { $gte: thirtyDaysAgo, $lte: now } }),
      this.userModel.countDocuments({ isActive: { $ne: false } }),
    ]);

    const gold = byTierAgg.find((e) => e._id === SubscriptionTier.GOLD)?.count ?? 0;
    const platinum = byTierAgg.find((e) => e._id === SubscriptionTier.PLATINUM)?.count ?? 0;
    const totalPaid = gold + platinum;
    const estimatedMRR = gold * 9.99 + platinum * 19.99;

    return {
      totalPaid,
      byTier: {
        free: Math.max(0, totalUsers - totalPaid),
        gold,
        platinum,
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
      title: data.title,
      body: data.body,
      ctaLabel: data.ctaLabel,
      ctaUrl: data.ctaUrl,
      type: data.type,
      expiresAt: data.expiresAt,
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
      this.userModel.countDocuments({ isActive: { $ne: false } }),
      this.subModel.countDocuments({
        tier: { $ne: SubscriptionTier.FREE },
        $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
      }),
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
    // Dn retention = share of users who signed up n..n+1 days ago and came back
    // at least n days after signing up (lastActive ≥ createdAt + n days).
    const retentionFor = async (n: number) => {
      const cohortStart = new Date(now.getTime() - (n + 1) * 86400000);
      const cohortEnd = new Date(now.getTime() - n * 86400000);
      const cohort = { createdAt: { $gte: cohortStart, $lt: cohortEnd } };
      const [size, retained] = await Promise.all([
        this.profileModel.countDocuments(cohort),
        this.profileModel.countDocuments({
          ...cohort,
          $expr: { $gte: ['$lastActive', { $add: ['$createdAt', n * 86400000] }] },
        }),
      ]);
      return size > 0 ? Math.round((retained / size) * 100) : 0;
    };
    const [d1, d7, d30] = await Promise.all([retentionFor(1), retentionFor(7), retentionFor(30)]);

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
    ({ page, limit } = clampPaging(page, limit));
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
