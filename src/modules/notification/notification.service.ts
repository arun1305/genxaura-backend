import { Injectable, Inject, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import * as admin from 'firebase-admin';
import { FIREBASE_ADMIN } from '../../common/config/firebase.module';
import { User, UserDocument } from '../user/schemas/user.schema';
import { Profile, ProfileDocument } from '../profile/schemas/profile.schema';
import { Match, MatchDocument } from '../match/schemas/match.schema';
import { MessageType } from '../chat/schemas/message.schema';
import { NotificationPreferencesService } from './notification-preferences.service';
import { SubscriptionTier } from '../subscription/schemas/subscription.schema';
import { Subscription, SubscriptionDocument } from '../subscription/schemas/subscription.schema';

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    @Inject(FIREBASE_ADMIN) private firebaseAdmin: typeof admin,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    @InjectModel(Match.name) private matchModel: Model<MatchDocument>,
    @InjectModel(Subscription.name) private subModel: Model<SubscriptionDocument>,
    private prefsService: NotificationPreferencesService,
  ) {}

  async sendMatchNotification(userId1: string, userId2: string, matchId: string): Promise<void> {
    const [user1Profile, user2Profile, user1, user2] = await Promise.all([
      this.profileModel.findOne({ userId: userId1 }).lean(),
      this.profileModel.findOne({ userId: userId2 }).lean(),
      this.userModel.findById(userId1).lean(),
      this.userModel.findById(userId2).lean(),
    ]);

    const tasks: Promise<any>[] = [];

    if (user1?.fcmToken) {
      const allowed = await this.prefsService.isAllowed(userId1, 'newMatch');
      if (allowed) {
        tasks.push(this.sendPush(user1.fcmToken, {
          title: "It's a Match! 🎉",
          body: `You and ${user2Profile?.name || 'someone'} liked each other!`,
          data: { type: 'match', matchId, userId: userId2 },
          imageUrl: user2Profile?.photos?.[0]?.url,
        }));
      }
    }

    if (user2?.fcmToken) {
      const allowed = await this.prefsService.isAllowed(userId2, 'newMatch');
      if (allowed) {
        tasks.push(this.sendPush(user2.fcmToken, {
          title: "It's a Match! 🎉",
          body: `You and ${user1Profile?.name || 'someone'} liked each other!`,
          data: { type: 'match', matchId, userId: userId1 },
          imageUrl: user1Profile?.photos?.[0]?.url,
        }));
      }
    }

    await Promise.allSettled(tasks);
  }

  async sendMessageNotification(
    senderId: string,
    matchId: string,
    content: string,
    type?: MessageType,
  ): Promise<void> {
    const match = await this.matchModel.findById(matchId).lean();
    if (!match) return;

    const receiverId = match.users.find((uid) => uid.toString() !== senderId)?.toString();
    if (!receiverId) return;

    const allowed = await this.prefsService.isAllowed(receiverId, 'newMessage');
    if (!allowed) return;

    const [senderProfile, receiver] = await Promise.all([
      this.profileModel.findOne({ userId: senderId }).select('name photos').lean(),
      this.userModel.findById(receiverId).lean(),
    ]);

    if (!receiver?.fcmToken) return;

    const messagePreview =
      type === MessageType.IMAGE ? '📷 Sent a photo'
      : type === MessageType.GIF ? '🎬 Sent a GIF'
      : content.length > 60 ? content.substring(0, 60) + '...'
      : content;

    await this.sendPush(receiver.fcmToken, {
      title: senderProfile?.name || 'New Message',
      body: messagePreview,
      data: { type: 'message', matchId, senderId },
      imageUrl: senderProfile?.photos?.[0]?.url,
    });
  }

  async sendSuperLikeNotification(fromUserId: string, toUserId: string): Promise<void> {
    const allowed = await this.prefsService.isAllowed(toUserId, 'superLikeReceived');
    if (!allowed) return;

    const [fromProfile, toUser] = await Promise.all([
      this.profileModel.findOne({ userId: fromUserId }).select('name photos').lean(),
      this.userModel.findById(toUserId).lean(),
    ]);

    if (!toUser?.fcmToken) return;

    await this.sendPush(toUser.fcmToken, {
      title: '⭐ Someone Super Liked you!',
      body: `${fromProfile?.name || 'Someone'} thinks you're amazing!`,
      data: { type: 'superlike', fromUserId },
      imageUrl: fromProfile?.photos?.[0]?.url,
    });
  }

  // ── Gold: "Someone Liked You" notification ───────────────────────────
  async sendLikedYouNotification(fromUserId: string, toUserId: string): Promise<void> {
    // Only send to Gold/Platinum users
    const sub = await this.subModel.findOne({ userId: new Types.ObjectId(toUserId) }).lean();
    const tier = sub?.tier || SubscriptionTier.FREE;
    const expired = sub?.expiresAt && new Date(sub.expiresAt) < new Date();
    if (tier === SubscriptionTier.FREE || expired) return;

    const allowed = await this.prefsService.isAllowed(toUserId, 'likedYou');
    if (!allowed) return;

    const [toUser] = await Promise.all([
      this.userModel.findById(toUserId).lean(),
    ]);
    if (!toUser?.fcmToken) return;

    await this.sendPush(toUser.fcmToken, {
      title: '❤️ Someone likes you!',
      body: 'A new person liked your profile. Go check who it is!',
      data: { type: 'liked_you', fromUserId },
    });
  }

  // ── Public raw push for scheduler use ────────────────────────────────
  async sendRawPush(
    fcmToken: string,
    payload: { title: string; body: string; data?: Record<string, string> },
  ): Promise<void> {
    await this.sendPush(fcmToken, payload);
  }

  // ── Internal FCM send ─────────────────────────────────────────────────
  private async sendPush(
    fcmToken: string,
    payload: {
      title: string;
      body: string;
      data?: Record<string, string>;
      imageUrl?: string;
    },
  ): Promise<void> {
    try {
      await this.firebaseAdmin.messaging().send({
        token: fcmToken,
        notification: {
          title: payload.title,
          body: payload.body,
          imageUrl: payload.imageUrl,
        },
        data: payload.data || {},
        apns: {
          payload: { aps: { badge: 1, sound: 'default' } },
        },
        android: {
          priority: 'high',
          notification: { sound: 'default', channelId: 'genxaura_default' },
        },
      });
    } catch (err) {
      this.logger.warn(`FCM send failed for token ${fcmToken.slice(0, 10)}...: ${err.message}`);
      if (err.code === 'messaging/registration-token-not-registered') {
        await this.userModel.updateOne({ fcmToken }, { $unset: { fcmToken: 1 } });
      }
    }
  }
}
