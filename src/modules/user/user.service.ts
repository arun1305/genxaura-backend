// ── user.service.ts ───────────────────────────────────────────────────
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Inject,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import * as admin from 'firebase-admin';
import { User, UserDocument } from './schemas/user.schema';
import { Profile, ProfileDocument, PhotoVerificationStatus } from '../profile/schemas/profile.schema';
import { Swipe, SwipeDocument, SwipeType } from '../swipe/schemas/swipe.schema';
import { Match, MatchDocument } from '../match/schemas/match.schema';
import { Message, MessageDocument } from '../chat/schemas/message.schema';
import { Subscription, SubscriptionDocument } from '../subscription/schemas/subscription.schema';
import { Rose, RoseDocument } from '../subscription/schemas/rose.schema';
import { Verification, VerificationDocument } from '../verification/schemas/verification.schema';
import { EmergencyShare, EmergencyShareDocument } from '../verification/schemas/emergency-share.schema';
import {
  NotificationPreferences,
  NotificationPreferencesDocument,
} from '../notification/schemas/notification-preferences.schema';
import { Report, ReportDocument } from '../moderation/schemas/report.schema';
import { toPublicLocation } from '../../common/utils/geo';
import { SubscriptionService } from '../subscription/subscription.service';
import { SubscriptionTier } from '../subscription/schemas/subscription.schema';
import { ModerationService } from '../moderation/moderation.service';
import { ReportCategory } from '../moderation/schemas/report.schema';
import { UserAccessService } from '../../common/safety/user-access.service';
import { FIREBASE_ADMIN } from '../../common/config/firebase.module';

/** Photos other users may see. */
const visiblePhotos = (photos: any[] = []) =>
  photos.filter((p) => p.verificationStatus !== PhotoVerificationStatus.REJECTED);

@Injectable()
export class UserService {
  private readonly logger = new Logger(UserService.name);

  constructor(
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    @InjectModel(Swipe.name) private swipeModel: Model<SwipeDocument>,
    @InjectModel(Match.name) private matchModel: Model<MatchDocument>,
    @InjectModel(Message.name) private messageModel: Model<MessageDocument>,
    @InjectModel(Subscription.name) private subModel: Model<SubscriptionDocument>,
    @InjectModel(Rose.name) private roseModel: Model<RoseDocument>,
    @InjectModel(Verification.name) private verificationModel: Model<VerificationDocument>,
    @InjectModel(EmergencyShare.name) private emergencyShareModel: Model<EmergencyShareDocument>,
    @InjectModel(NotificationPreferences.name) private prefsModel: Model<NotificationPreferencesDocument>,
    @InjectModel(Report.name) private reportModel: Model<ReportDocument>,
    @Inject(FIREBASE_ADMIN) private firebaseAdmin: typeof admin,
    private subscriptionService: SubscriptionService,
    private moderationService: ModerationService,
    private userAccess: UserAccessService,
  ) {}

  async discoverUsers(
    userId: string,
    page = 1,
    limit = 20,
  ): Promise<{ profiles: any[]; hasMore: boolean }> {
    page = Math.max(1, page || 1);
    limit = Math.min(50, Math.max(1, limit || 20));

    const me = new Types.ObjectId(userId);
    const myProfile = await this.profileModel.findOne({ userId: me });
    if (!myProfile) throw new NotFoundException('Complete your profile first');

    // Get subscription (passport location)
    const mySub = await this.subscriptionService.getOrCreate(userId);

    // Re-discovery: nopes older than 30 days are eligible again
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const [permanentExcludes, recentNopes, usersWhoLikedMe, hiddenUsers, incognitoUsers] = await Promise.all([
      // Users we liked/superliked
      this.swipeModel
        .find({ fromUser: me, type: { $in: [SwipeType.LIKE, SwipeType.SUPERLIKE] } })
        .distinct('toUser'),
      // Nopes within the last 30 days
      this.swipeModel
        .find({ fromUser: me, type: SwipeType.NOPE, updatedAt: { $gte: thirtyDaysAgo } })
        .distinct('toUser'),
      // Users who already liked/superliked us (mutual like candidates)
      this.swipeModel
        .find({ toUser: me, type: { $in: [SwipeType.LIKE, SwipeType.SUPERLIKE] } })
        .distinct('fromUser'),
      // Blocks in either direction, banned, shadow-banned, deactivated
      this.userAccess.getHiddenUserIds(userId),
      this.subscriptionService.getIncognitoUserIds(),
    ]);

    // Incognito users are only shown to people they have liked
    const likedMeSet = new Set(usersWhoLikedMe.map((id) => id.toString()));
    const hiddenIncognito = incognitoUsers.filter((id) => !likedMeSet.has(id.toString()));

    const excludeIds = [
      me,
      ...permanentExcludes,
      ...recentNopes,
      ...hiddenUsers,
      ...hiddenIncognito,
    ];

    const prefs = myProfile.preferences || {
      minAge: 18,
      maxAge: 50,
      maxDistance: 50,
      genderPreference: ['male', 'female'],
    };

    const minDob = new Date();
    minDob.setFullYear(minDob.getFullYear() - prefs.maxAge - 1);
    const maxDob = new Date();
    maxDob.setFullYear(maxDob.getFullYear() - prefs.minAge);

    // Use passport location if set, otherwise real profile location
    const passport = mySub.passportLocation;
    const discoveryCoords: [number, number] | null = passport
      ? [passport.lng, passport.lat]
      : myProfile.location?.coordinates?.length === 2
      ? [myProfile.location.coordinates[0], myProfile.location.coordinates[1]]
      : null;

    const geoQuery: any = {};
    if (discoveryCoords) {
      const [lng, lat] = discoveryCoords;
      // Passport: generous 200km radius around the passport city
      const radiusKm = passport ? 200 : prefs.maxDistance || 50;
      geoQuery['location'] = {
        $geoWithin: { $centerSphere: [[lng, lat], radiusKm / 6371] },
      };
    }

    const candidates = await this.profileModel
      .find({
        userId: { $nin: excludeIds },
        isOnboarded: true,
        gender: { $in: prefs.genderPreference },
        dob: { $gt: minDob, $lte: maxDob },
        ...geoQuery,
      })
      .select('-__v')
      .skip((page - 1) * limit)
      .limit(limit + 1)
      .lean();

    const hasMore = candidates.length > limit;
    const results = candidates.slice(0, limit);

    const resultUserIds = results.map((p) => p.userId?.toString()).filter(Boolean);
    const { boosted, spotlighted } = await this.subscriptionService.getActiveFeatureUsers(resultUserIds);

    const myCoords = myProfile.location?.coordinates;
    const enriched = results.map((profile) => {
      const userIdStr = profile.userId?.toString();
      // Priority: 0=boosted, 1=spotlighted, 2=liked me, 3=everyone else
      let priority = 3;
      if (boosted.has(userIdStr)) priority = 0;
      else if (spotlighted.has(userIdStr)) priority = 1;
      else if (likedMeSet.has(userIdStr)) priority = 2;
      return {
        ...toPublicLocation({ ...profile, photos: visiblePhotos(profile.photos) }, myCoords),
        _id: profile._id?.toString(),
        userId: userIdStr,
        isBoosted: boosted.has(userIdStr),
        isSpotlight: spotlighted.has(userIdStr),
        _priority: priority,
      };
    });

    // Sort: boosted first, then spotlight, then mutual like candidates, then by lastActive
    enriched.sort((a, b) => {
      if (a._priority !== b._priority) return a._priority - b._priority;
      const aTime = (a as any).lastActive ? new Date((a as any).lastActive).getTime() : 0;
      const bTime = (b as any).lastActive ? new Date((b as any).lastActive).getTime() : 0;
      return bTime - aTime;
    });

    // Strip internal priority field before returning
    enriched.forEach((p: any) => delete p._priority);

    return { profiles: enriched, hasMore };
  }

  async blockUser(userId: string, targetId: string): Promise<void> {
    if (userId === targetId) throw new BadRequestException('Cannot block yourself');
    const target = new Types.ObjectId(targetId);
    if (!(await this.userModel.exists({ _id: target }))) throw new NotFoundException('User not found');

    await this.userModel.findByIdAndUpdate(userId, { $addToSet: { blockedUsers: target } });

    // Blocking ends any match, so the blocked user can no longer message
    await this.matchModel.updateMany(
      { users: { $all: [new Types.ObjectId(userId), target] }, isActive: true },
      { $set: { isActive: false } },
    );
  }

  async reportUser(
    userId: string,
    targetId: string,
    reason: string,
    messageId?: string,
    matchId?: string,
  ): Promise<void> {
    if (userId === targetId) throw new BadRequestException('Cannot report yourself');
    await this.userModel.findByIdAndUpdate(userId, {
      $addToSet: { reportedUsers: new Types.ObjectId(targetId) },
    });
    // Map legacy reason string to category enum
    const categoryMap: Record<string, ReportCategory> = {
      'Fake profile': ReportCategory.FAKE_PROFILE,
      'Inappropriate photos': ReportCategory.INAPPROPRIATE_PHOTOS,
      'Harassment or spam': ReportCategory.HARASSMENT,
      'Underage user': ReportCategory.UNDERAGE,
      'Abusive behavior': ReportCategory.ABUSIVE_BEHAVIOR,
      'Hate speech': ReportCategory.HATE_SPEECH,
      'Sexual harassment': ReportCategory.SEXUAL_HARASSMENT,
      'Scam or fraud': ReportCategory.SCAM,
      'Threats of violence': ReportCategory.VIOLENCE_THREATS,
    };
    const category = categoryMap[reason] ?? ReportCategory.OTHER;
    await this.moderationService.submitReport(userId, targetId, category, reason, messageId, matchId);
  }

  async getWhoLikedMe(userId: string): Promise<any[]> {
    const hasAccess = await this.subscriptionService.isTierAtLeast(userId, SubscriptionTier.GOLD);
    if (!hasAccess) return [];

    const me = new Types.ObjectId(userId);
    const [alreadySwiped, hidden] = await Promise.all([
      this.swipeModel.find({ fromUser: me }).distinct('toUser'),
      this.userAccess.getHiddenUserIds(userId),
    ]);

    // Most recent likers we haven't swiped on yet
    const likes = await this.swipeModel
      .find({
        toUser: me,
        type: { $in: [SwipeType.LIKE, SwipeType.SUPERLIKE] },
        fromUser: { $nin: [...alreadySwiped, ...hidden] },
      })
      .sort({ updatedAt: -1 })
      .limit(50)
      .select('fromUser')
      .lean();
    const likerIds = likes.map((l) => l.fromUser);

    const profiles = await this.profileModel
      .find({ userId: { $in: likerIds } })
      .select('userId name photos dob')
      .lean();

    return profiles.map((p) => ({
      ...p,
      photos: visiblePhotos(p.photos),
      _id: p._id?.toString(),
      userId: p.userId?.toString(),
    }));
  }

  async getBlockedUsers(userId: string): Promise<any[]> {
    const user = await this.userModel.findById(userId).lean();
    if (!user || !user.blockedUsers?.length) return [];

    const profiles = await this.profileModel
      .find({ userId: { $in: user.blockedUsers } })
      .select('userId name photos')
      .lean();

    return profiles.map((p) => ({ ...p, userId: p.userId?.toString() }));
  }

  async unblockUser(userId: string, targetId: string): Promise<void> {
    await this.userModel.findByIdAndUpdate(userId, {
      $pull: { blockedUsers: new Types.ObjectId(targetId) },
    });
  }

  /** Permanently deletes the account and everything tied to it. */
  async deleteAccount(userId: string): Promise<void> {
    const uid = new Types.ObjectId(userId);
    const matchIds = await this.matchModel.find({ users: uid }).distinct('_id');

    await Promise.all([
      this.messageModel.deleteMany({ matchId: { $in: matchIds } }),
      this.matchModel.deleteMany({ _id: { $in: matchIds } }),
      this.swipeModel.deleteMany({ $or: [{ fromUser: uid }, { toUser: uid }] }),
      this.roseModel.deleteMany({ $or: [{ fromUser: uid }, { toUser: uid }] }),
      this.subModel.deleteOne({ userId: uid }),
      this.verificationModel.deleteMany({ userId: uid }),
      this.emergencyShareModel.deleteMany({ userId: uid }),
      this.prefsModel.deleteOne({ userId: uid }),
      this.reportModel.deleteMany({ reporterId: uid }),
      this.profileModel.deleteOne({ userId: uid }),
      // Remove this user from other people's block lists
      this.userModel.updateMany({ blockedUsers: uid }, { $pull: { blockedUsers: uid, reportedUsers: uid } }),
    ]);
    // Purchases are kept for financial record-keeping; reports *about* the user are kept for safety.
    await this.userModel.findByIdAndDelete(uid);

    // Storage: profile photos, verification documents and chat images of the deleted conversations
    const prefixes = [`photos/${userId}/`, `verification/${userId}/`, ...matchIds.map((m) => `chat/${m}/`)];
    const bucket = this.firebaseAdmin.storage().bucket();
    await Promise.all(
      prefixes.map((prefix) =>
        bucket.deleteFiles({ prefix }).catch((err) =>
          this.logger.warn(`Storage cleanup failed for ${prefix}: ${err?.message}`),
        ),
      ),
    );
  }
}
