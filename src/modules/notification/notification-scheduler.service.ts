import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from '../user/schemas/user.schema';
import { Profile, ProfileDocument } from '../profile/schemas/profile.schema';
import { Match, MatchDocument } from '../match/schemas/match.schema';
import { Message, MessageDocument } from '../chat/schemas/message.schema';
import { NotificationService } from './notification.service';
import { NotificationPreferencesService } from './notification-preferences.service';

@Injectable()
export class NotificationSchedulerService {
  private readonly logger = new Logger(NotificationSchedulerService.name);

  constructor(
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    @InjectModel(Match.name) private matchModel: Model<MatchDocument>,
    @InjectModel(Message.name) private messageModel: Model<MessageDocument>,
    private notificationService: NotificationService,
    private prefsService: NotificationPreferencesService,
  ) {}

  // ── Daily Recap — runs every day at 6pm UTC ────────────────────────
  @Cron('0 18 * * *', { name: 'daily-recap' })
  async sendDailyRecap(): Promise<void> {
    this.logger.log('Running daily recap job...');
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);

    // Find users who have opted into daily recap
    const users = await this.userModel
      .find({ fcmToken: { $exists: true, $ne: null }, isActive: true, isBanned: { $ne: true } })
      .select('_id fcmToken')
      .lean();

    let sent = 0;
    for (const user of users) {
      try {
        const userId = user._id.toString();
        const allowed = await this.prefsService.isAllowed(userId, 'dailyRecap');
        if (!allowed) continue;

        // Count new matches in last 24h
        const newMatches = await this.matchModel.countDocuments({
          users: user._id,
          createdAt: { $gte: since },
          isActive: true,
        });

        // Count unread messages
        const unreadMessages = await this.messageModel.countDocuments({
          // messages where this user is the receiver (not sender) and unread
          matchId: {
            $in: await this.matchModel
              .find({ users: user._id, isActive: true })
              .distinct('_id'),
          },
          senderId: { $ne: user._id },
          read: false,
        });

        if (newMatches === 0 && unreadMessages === 0) continue;

        const parts: string[] = [];
        if (newMatches > 0) parts.push(`${newMatches} new match${newMatches > 1 ? 'es' : ''}`);
        if (unreadMessages > 0) parts.push(`${unreadMessages} unread message${unreadMessages > 1 ? 's' : ''}`);

        await this.notificationService.sendRawPush(user.fcmToken!, {
          title: "📊 Your Daily Recap",
          body: `You have ${parts.join(' and ')} waiting for you!`,
          data: { type: 'daily_recap' },
        });
        sent++;
      } catch (err) {
        this.logger.warn(`Daily recap error for user ${user._id}: ${err.message}`);
      }
    }
    this.logger.log(`Daily recap sent to ${sent} users`);
  }

  // ── Re-engagement — runs every day at 10am UTC ─────────────────────
  @Cron('0 10 * * *', { name: 're-engagement' })
  async sendReEngagement(): Promise<void> {
    this.logger.log('Running re-engagement job...');
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    const fourDaysAgo = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000);

    // Find profiles inactive for exactly 3-4 days (don't spam daily)
    const profiles = await this.profileModel
      .find({
        lastActive: { $gte: fourDaysAgo, $lt: threeDaysAgo },
        isOnboarded: true,
      })
      .select('userId')
      .lean();

    let sent = 0;
    for (const profile of profiles) {
      try {
        const userId = profile.userId.toString();
        const allowed = await this.prefsService.isAllowed(userId, 'reEngagement');
        if (!allowed) continue;

        const user = await this.userModel.findById(userId).select('fcmToken isActive isBanned').lean();
        if (!user?.fcmToken || !user.isActive || user.isBanned) continue;

        // Count pending matches they haven't messaged
        const pendingMatches = await this.matchModel.countDocuments({
          users: profile.userId,
          isActive: true,
        });

        const messages = [
          `You have ${pendingMatches} match${pendingMatches !== 1 ? 'es' : ''} waiting to hear from you!`,
          "Your matches miss you! Come back and say hello 👋",
          "Don't let your connections go cold — check in today!",
          "Someone special might be waiting for your message 💬",
        ];
        const body = messages[Math.floor(Math.random() * messages.length)];

        await this.notificationService.sendRawPush(user.fcmToken, {
          title: "👋 We miss you on GenXAura!",
          body,
          data: { type: 're_engagement' },
        });
        sent++;
      } catch (err) {
        this.logger.warn(`Re-engagement error for profile ${profile.userId}: ${err.message}`);
      }
    }
    this.logger.log(`Re-engagement sent to ${sent} users`);
  }
}
