import { Injectable, BadRequestException, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Report, ReportDocument, ReportCategory, ReportSeverity, ReportStatus } from './schemas/report.schema';
import { ModerationAction, ModerationActionDocument, ModerationActionType } from './schemas/moderation-action.schema';
import { TextFlag, TextFlagDocument, FlagSeverity, FlagCategory } from './schemas/text-flag.schema';
import { User, UserDocument } from '../user/schemas/user.schema';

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

@Injectable()
export class ModerationService {
  private readonly logger = new Logger(ModerationService.name);

  constructor(
    @InjectModel(Report.name) private reportModel: Model<ReportDocument>,
    @InjectModel(ModerationAction.name) private actionModel: Model<ModerationActionDocument>,
    @InjectModel(TextFlag.name) private textFlagModel: Model<TextFlagDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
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

    // Auto-escalate HIGH severity: create a pending report and issue strike
    if (severity === FlagSeverity.HIGH) {
      await this.autoEscalate(senderId, recipientId, content, messageId, matchId);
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
    reportedBy: string,
    content: string,
    messageId: string,
    matchId: string,
  ) {
    // Create high-severity report
    await this.reportModel.create({
      reporterId: new Types.ObjectId(reportedBy),
      reportedUserId: new Types.ObjectId(senderId),
      category: ReportCategory.VIOLENCE_THREATS,
      details: `Auto-flagged message: "${content.slice(0, 100)}"`,
      severity: ReportSeverity.HIGH,
      status: ReportStatus.PENDING,
      messageId,
      matchId,
    });
  }

  // ── Report System ─────────────────────────────────────────────────────────

  async submitReport(
    reporterId: string,
    reportedUserId: string,
    category: ReportCategory,
    details?: string,
    messageId?: string,
    matchId?: string,
  ): Promise<ReportDocument> {
    if (reporterId === reportedUserId) throw new BadRequestException('Cannot report yourself');

    const severity = this.categoryToSeverity(category);

    const report = await this.reportModel.create({
      reporterId: new Types.ObjectId(reporterId),
      reportedUserId: new Types.ObjectId(reportedUserId),
      category,
      details,
      severity,
      status: ReportStatus.PENDING,
      messageId,
      matchId,
    });

    // If critical/high severity, auto-issue a strike
    if (severity === ReportSeverity.CRITICAL) {
      await this.issueStrike(reportedUserId, 'Critical report submitted', report._id.toString());
    }

    return report;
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

  // ── Strike System ─────────────────────────────────────────────────────────

  async issueStrike(userId: string, reason: string, reportId?: string): Promise<void> {
    const user = await this.userModel.findById(userId);
    if (!user) return;

    const currentStrikes = (user as any).strikeCount || 0;
    const newStrikeCount = currentStrikes + 1;

    await this.userModel.findByIdAndUpdate(userId, { $inc: { strikeCount: 1 } });

    await this.actionModel.create({
      userId: new Types.ObjectId(userId),
      reportId: reportId ? new Types.ObjectId(reportId) : undefined,
      type: ModerationActionType.STRIKE,
      reason,
      strikeNumber: newStrikeCount,
    });

    // 3 strikes → permanent ban
    if (newStrikeCount >= 3) {
      await this.banUser(userId, 'Reached 3 strikes — automatic permanent ban');
    }
  }

  async banUser(userId: string, reason: string, expiresAt?: Date): Promise<void> {
    const type = expiresAt ? ModerationActionType.TEMPORARY_BAN : ModerationActionType.PERMANENT_BAN;

    await this.userModel.findByIdAndUpdate(userId, {
      $set: {
        isBanned: true,
        banReason: reason,
        bannedAt: new Date(),
        banExpiresAt: expiresAt || null,
        isActive: false,
      },
    });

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
    return this.reportModel
      .find({ status: { $in: [ReportStatus.PENDING, ReportStatus.UNDER_REVIEW] } })
      .sort({ severity: -1, createdAt: 1 }) // critical/high first, oldest first
      .skip(offset)
      .limit(limit)
      .lean();
  }

  async resolveReport(
    reportId: string,
    status: ReportStatus,
    resolutionNote: string,
    resolvedBy = 'admin',
  ): Promise<void> {
    await this.reportModel.findByIdAndUpdate(reportId, {
      status,
      resolutionNote,
      resolvedBy,
      resolvedAt: new Date(),
    });
  }

  async getUserModerationHistory(userId: string) {
    const [reports, actions] = await Promise.all([
      this.reportModel.find({ reportedUserId: new Types.ObjectId(userId) }).sort({ createdAt: -1 }).lean(),
      this.actionModel.find({ userId: new Types.ObjectId(userId) }).sort({ createdAt: -1 }).lean(),
    ]);
    return { reports, actions };
  }

  // ── GDPR Data Export ──────────────────────────────────────────────────────

  async exportUserData(userId: string): Promise<Record<string, any>> {
    const [user, reports, flags] = await Promise.all([
      this.userModel.findById(userId).select('-password -refreshToken').lean(),
      this.reportModel.find({ reporterId: new Types.ObjectId(userId) }).lean(),
      this.textFlagModel.find({ senderId: new Types.ObjectId(userId) }).lean(),
    ]);

    return {
      exportedAt: new Date().toISOString(),
      userId,
      account: user,
      reportsSubmitted: reports,
      flaggedMessages: flags,
    };
  }
}
