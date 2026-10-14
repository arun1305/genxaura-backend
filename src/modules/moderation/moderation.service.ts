import { Injectable, BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Report,
  ReportDocument,
  ReportCategory,
  ReportSeverity,
  ReportStatus,
  OPEN_REPORT_STATUSES,
  SEVERITY_RANK_STAGE,
} from './schemas/report.schema';
import { ModerationAction, ModerationActionDocument, ModerationActionType } from './schemas/moderation-action.schema';
import { TextFlag, TextFlagDocument, FlagSeverity, FlagCategory } from './schemas/text-flag.schema';
import { User, UserDocument } from '../user/schemas/user.schema';
import { Profile, ProfileDocument } from '../profile/schemas/profile.schema';
import { Match, MatchDocument } from '../match/schemas/match.schema';
import { Message, MessageDocument } from '../chat/schemas/message.schema';
import { Swipe, SwipeDocument } from '../swipe/schemas/swipe.schema';
import { Subscription, SubscriptionDocument } from '../subscription/schemas/subscription.schema';
import { Purchase, PurchaseDocument } from '../subscription/schemas/purchase.schema';
import { Verification, VerificationDocument } from '../verification/schemas/verification.schema';
import { EmergencyShare, EmergencyShareDocument } from '../verification/schemas/emergency-share.schema';

// ── Keyword lists ─────────────────────────────────────────────────────────────
// Keep as flat arrays; severity determined by which list matches.

const HIGH_SEVERITY_PATTERNS: RegExp[] = [
  /\b(kill\s*(you|yourself|ur|u))\b/i,
  /\b(i('ll|ll)\s*(kill|murder|hurt|rape)\s*(you|u))\b/i,
  /\b(rape|molest|assault)\b/i,
  /\bdie\s*(bitch|slut|whore)\b/i,
  /\b(send\s*(nudes?|pics?|photos?))\b/i,
  /\bkys\b/i,
];

const MEDIUM_SEVERITY_PATTERNS: RegExp[] = [
  /\b(whore|slut|bitch|cunt|faggot|nigger|chink|spic|wetback)\b/i,
  /\b(fuck\s*(off|you|u))\b/i,
  /\b(go\s*die)\b/i,
  /\bhate\s*(you|u|ur)\b/i,
];

const LOW_SEVERITY_PATTERNS: RegExp[] = [
  /\b(stupid|idiot|moron|loser|ugly|fat)\b/i,
  /\b(shut\s*up)\b/i,
];

// Distinct reporters with open critical reports needed before a user is auto-hidden pending review
const CRITICAL_REPORTERS_FOR_AUTO_HIDE = 3;

const SEVERITY_ORDER = [ReportSeverity.LOW, ReportSeverity.MEDIUM, ReportSeverity.HIGH, ReportSeverity.CRITICAL];

@Injectable()
export class ModerationService {
  private readonly logger = new Logger(ModerationService.name);

  constructor(
    @InjectModel(Report.name) private reportModel: Model<ReportDocument>,
    @InjectModel(ModerationAction.name) private actionModel: Model<ModerationActionDocument>,
    @InjectModel(TextFlag.name) private textFlagModel: Model<TextFlagDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    @InjectModel(Match.name) private matchModel: Model<MatchDocument>,
    @InjectModel(Message.name) private messageModel: Model<MessageDocument>,
    @InjectModel(Swipe.name) private swipeModel: Model<SwipeDocument>,
    @InjectModel(Subscription.name) private subModel: Model<SubscriptionDocument>,
    @InjectModel(Purchase.name) private purchaseModel: Model<PurchaseDocument>,
    @InjectModel(Verification.name) private verificationModel: Model<VerificationDocument>,
    @InjectModel(EmergencyShare.name) private emergencyShareModel: Model<EmergencyShareDocument>,
  ) {}

  // ── Text Moderation ───────────────────────────────────────────────────────

  analyzeText(text: string): { severity: FlagSeverity | null; categories: FlagCategory[] } {
    if (!text || text.trim().length < 2) return { severity: null, categories: [] };

    const categories: FlagCategory[] = [];

    if (HIGH_SEVERITY_PATTERNS.some((p) => p.test(text))) {
      if (/\b(rape|molest|send\s*nudes?)\b/i.test(text)) categories.push(FlagCategory.SEXUAL_HARASSMENT);
      if (/\b(kill|murder|hurt|rape|kys)\b/i.test(text)) categories.push(FlagCategory.THREATS);
      return { severity: FlagSeverity.HIGH, categories };
    }

    if (MEDIUM_SEVERITY_PATTERNS.some((p) => p.test(text))) {
      if (/\b(whore|slut|bitch|cunt)\b/i.test(text)) categories.push(FlagCategory.SEXUAL_HARASSMENT);
      if (/\b(nigger|chink|spic|faggot|wetback)\b/i.test(text)) categories.push(FlagCategory.HATE_SPEECH);
      return { severity: FlagSeverity.MEDIUM, categories: categories.length ? categories : [FlagCategory.OFFENSIVE] };
    }

    if (LOW_SEVERITY_PATTERNS.some((p) => p.test(text))) {
      return { severity: FlagSeverity.LOW, categories: [FlagCategory.OFFENSIVE] };
    }

    return { severity: null, categories: [] };
  }

  async flagMessage(
    senderId: string,
    recipientId: string,
    matchId: string,
    messageId: string,
    content: string,
  ): Promise<{ flagged: boolean; severity: FlagSeverity | null }> {
    const { severity, categories } = this.analyzeText(content);
    if (!severity || severity === FlagSeverity.LOW) {
      return { flagged: false, severity: null };
    }

    await this.textFlagModel.create({
      senderId: new Types.ObjectId(senderId),
      recipientId: new Types.ObjectId(recipientId),
      matchId,
      messageId,
      content,
      severity,
      categories,
    });

    // HIGH severity goes straight into the moderation queue
    if (severity === FlagSeverity.HIGH) {
      await this.autoEscalate(senderId, recipientId, content, messageId, matchId, categories);
    }

    return { flagged: true, severity };
  }

  async markRecipientBothered(messageId: string, recipientId: string): Promise<void> {
    await this.textFlagModel.updateOne(
      { messageId, recipientId: new Types.ObjectId(recipientId) },
      { $set: { recipientBothered: true } },
    );
  }

  private async autoEscalate(
    senderId: string,
    recipientId: string,
    content: string,
    messageId: string,
    matchId: string,
    categories: FlagCategory[],
  ) {
    const category = categories.includes(FlagCategory.SEXUAL_HARASSMENT)
      ? ReportCategory.SEXUAL_HARASSMENT
      : ReportCategory.VIOLENCE_THREATS;
    await this.reportModel.create({
      reporterId: new Types.ObjectId(recipientId),
      reportedUserId: new Types.ObjectId(senderId),
      category,
      details: `Auto-flagged message: "${content.slice(0, 100)}"`,
      severity: ReportSeverity.HIGH,
      status: ReportStatus.PENDING,
      resolvedBy: 'system',
      messageId,
      matchId,
    });
  }

  // ── Report System ─────────────────────────────────────────────────────────

  /**
   * One open report per reporter→target: re-reporting updates the existing report
   * (keeping the higher severity) instead of piling up. User reports never strike or
   * ban on their own — that is a moderator decision. If several *different* users file
   * critical reports, the target is hidden from discovery pending review.
   */
  async submitReport(
    reporterId: string,
    reportedUserId: string,
    category: ReportCategory,
    details?: string,
    messageId?: string,
    matchId?: string,
  ): Promise<ReportDocument> {
    if (reporterId === reportedUserId) throw new BadRequestException('Cannot report yourself');
    const target = new Types.ObjectId(reportedUserId);
    if (!(await this.userModel.exists({ _id: target }))) throw new NotFoundException('User not found');

    const reporter = new Types.ObjectId(reporterId);
    const severity = this.categoryToSeverity(category);

    const existing = await this.reportModel.findOne({
      reporterId: reporter,
      reportedUserId: target,
      status: { $in: OPEN_REPORT_STATUSES },
    });

    let report: ReportDocument;
    if (existing) {
      const escalate = SEVERITY_ORDER.indexOf(severity) > SEVERITY_ORDER.indexOf(existing.severity);
      if (escalate) {
        existing.category = category;
        existing.severity = severity;
      }
      if (details) existing.details = details;
      if (messageId) existing.messageId = messageId;
      if (matchId) existing.matchId = matchId;
      report = await existing.save();
    } else {
      report = await this.reportModel.create({
        reporterId: reporter,
        reportedUserId: target,
        category,
        details,
        severity,
        status: ReportStatus.PENDING,
        messageId,
        matchId,
      });
    }

    if (severity === ReportSeverity.CRITICAL) {
      await this.hideIfMultipleCriticalReports(reportedUserId);
    }

    return report;
  }

  private async hideIfMultipleCriticalReports(userId: string): Promise<void> {
    const reporters = await this.reportModel
      .find({
        reportedUserId: new Types.ObjectId(userId),
        severity: ReportSeverity.CRITICAL,
        status: { $in: OPEN_REPORT_STATUSES },
      })
      .distinct('reporterId');
    if (reporters.length < CRITICAL_REPORTERS_FOR_AUTO_HIDE) return;

    const res = await this.userModel.updateOne(
      { _id: new Types.ObjectId(userId), isShadowBanned: { $ne: true } },
      { $set: { isShadowBanned: true } },
    );
    if (res.modifiedCount > 0) {
      await this.actionModel.create({
        userId: new Types.ObjectId(userId),
        type: ModerationActionType.SHADOW_BAN,
        reason: `Hidden pending review: ${reporters.length} users filed critical reports`,
      });
      this.logger.warn(`User ${userId} hidden pending review (${reporters.length} critical reporters)`);
    }
  }

  private categoryToSeverity(category: ReportCategory): ReportSeverity {
    switch (category) {
      case ReportCategory.UNDERAGE:
      case ReportCategory.VIOLENCE_THREATS:
        return ReportSeverity.CRITICAL;
      case ReportCategory.SEXUAL_HARASSMENT:
      case ReportCategory.HATE_SPEECH:
        return ReportSeverity.HIGH;
      case ReportCategory.HARASSMENT:
      case ReportCategory.INAPPROPRIATE_PHOTOS:
      case ReportCategory.ABUSIVE_BEHAVIOR:
        return ReportSeverity.MEDIUM;
      default:
        return ReportSeverity.LOW;
    }
  }

  // ── Strike System (moderator actions) ─────────────────────────────────────

  async issueStrike(userId: string, reason: string, reportId?: string): Promise<void> {
    const user = await this.userModel.findByIdAndUpdate(
      userId,
      { $inc: { strikeCount: 1 } },
      { new: true },
    );
    if (!user) throw new NotFoundException('User not found');

    await this.actionModel.create({
      userId: new Types.ObjectId(userId),
      reportId: reportId ? new Types.ObjectId(reportId) : undefined,
      type: ModerationActionType.STRIKE,
      reason,
      strikeNumber: user.strikeCount,
    });

    // 3 strikes → permanent ban
    if (user.strikeCount >= 3) {
      await this.banUser(userId, 'Reached 3 strikes — automatic permanent ban');
    }
  }

  async banUser(userId: string, reason: string, expiresAt?: Date): Promise<void> {
    const type = expiresAt ? ModerationActionType.TEMPORARY_BAN : ModerationActionType.PERMANENT_BAN;

    const updated = await this.userModel.findByIdAndUpdate(userId, {
      $set: {
        isBanned: true,
        banReason: reason,
        bannedAt: new Date(),
        banExpiresAt: expiresAt || null,
      },
    });
    if (!updated) throw new NotFoundException('User not found');

    await this.actionModel.create({
      userId: new Types.ObjectId(userId),
      type,
      reason,
      expiresAt,
    });

    this.logger.warn(`User ${userId} banned: ${reason}`);
  }

  // ── Admin / Moderation Queue ──────────────────────────────────────────────

  async getPendingReports(limit = 50, offset = 0) {
    return this.reportModel.aggregate([
      { $match: { status: { $in: OPEN_REPORT_STATUSES } } },
      SEVERITY_RANK_STAGE,
      { $sort: { severityRank: 1, createdAt: 1 } }, // critical first, oldest first
      { $skip: Math.max(0, offset) },
      { $limit: Math.min(200, Math.max(1, limit)) },
      { $project: { severityRank: 0 } },
    ]);
  }

  async resolveReport(
    reportId: string,
    status: ReportStatus,
    resolutionNote: string,
    resolvedBy = 'admin',
  ): Promise<void> {
    const isResolution = !OPEN_REPORT_STATUSES.includes(status);
    const updated = await this.reportModel.findByIdAndUpdate(reportId, {
      status,
      resolutionNote,
      resolvedBy,
      ...(isResolution ? { resolvedAt: new Date() } : {}),
    });
    if (!updated) throw new NotFoundException('Report not found');
  }

  /** What a user may see about moderation of their own account — never who reported them. */
  async getUserModerationHistory(userId: string) {
    const [reports, actions] = await Promise.all([
      this.reportModel
        .find({ reportedUserId: new Types.ObjectId(userId) })
        .select('category status createdAt')
        .sort({ createdAt: -1 })
        .lean(),
      this.actionModel
        .find({ userId: new Types.ObjectId(userId) })
        .select('type reason strikeNumber expiresAt createdAt')
        .sort({ createdAt: -1 })
        .lean(),
    ]);
    return { reports, actions };
  }

  // ── GDPR Data Export ──────────────────────────────────────────────────────

  async exportUserData(userId: string): Promise<Record<string, any>> {
    const uid = new Types.ObjectId(userId);
    const matches = await this.matchModel.find({ users: uid }).lean();

    const [account, profile, messagesSent, swipes, subscription, purchases, verifications, reportsSubmitted, flaggedMessages, emergencyShares] =
      await Promise.all([
        this.userModel.findById(uid).select('-password -refreshToken').lean(),
        this.profileModel.findOne({ userId: uid }).lean(),
        this.messageModel.find({ senderId: uid }).sort({ createdAt: 1 }).lean(),
        this.swipeModel.find({ fromUser: uid }).lean(),
        this.subModel.findOne({ userId: uid }).lean(),
        this.purchaseModel.find({ userId: uid }).lean(),
        this.verificationModel.find({ userId: uid }).select('-idDocumentUrl -selfieUrl').lean(),
        this.reportModel.find({ reporterId: uid }).lean(),
        this.textFlagModel.find({ senderId: uid }).lean(),
        this.emergencyShareModel.find({ userId: uid }).select('-token').lean(),
      ]);

    return {
      exportedAt: new Date().toISOString(),
      userId,
      account,
      profile,
      matches: matches.map((m) => ({ _id: m._id, createdAt: (m as any).createdAt, isActive: m.isActive })),
      messagesSent,
      swipes,
      subscription,
      purchases,
      verifications,
      reportsSubmitted,
      flaggedMessages,
      emergencyShares,
    };
  }
}
