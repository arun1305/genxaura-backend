// ── user.service.ts ───────────────────────────────────────────────────
import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from './schemas/user.schema';
import { Profile, ProfileDocument } from '../profile/schemas/profile.schema';
import { Swipe, SwipeDocument, SwipeType } from '../swipe/schemas/swipe.schema';
import { haversineDistance } from '@genxaura/utils';
import { SubscriptionService, TIER_LIMITS } from '../subscription/subscription.service';
import { SubscriptionTier } from '../subscription/schemas/subscription.schema';
import { ModerationService } from '../moderation/moderation.service';
import { ReportCategory } from '../moderation/schemas/report.schema';

@Injectable()
export class UserService {
  constructor(
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    @InjectModel(Swipe.name) private swipeModel: Model<SwipeDocument>,
    private subscriptionService: SubscriptionService,
    private moderationService: ModerationService,
  ) {}

  async discoverUsers(
    userId: string,
    page = 1,
    limit = 20,
  ): Promise<{ profiles: any[]; hasMore: boolean }> {
    const myProfile = await this.profileModel.findOne({ userId });
    if (!myProfile) throw new NotFoundException('Complete your profile first');

    const myUser = await this.userModel.findById(userId);
    const blockedIds = myUser.blockedUsers.map((id) => id.toString());

    // Get subscription (passport location + incognito awareness)
    const mySub = await this.subscriptionService.getOrCreate(userId);

    // Re-discovery: nopes older than 30 days are eligible again
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    // Permanently exclude: users we liked/superliked
    const permanentExcludes = await this.swipeModel
      .find({ fromUser: userId, type: { $in: [SwipeType.LIKE, SwipeType.SUPERLIKE] } })
      .distinct('toUser');

    // Temporarily exclude: nopes within the last 30 days
    const recentNopes = await this.swipeModel
      .find({ fromUser: userId, type: SwipeType.NOPE, createdAt: { $gte: thirtyDaysAgo } })
      .distinct('toUser');

    const excludeIds = [
      new Types.ObjectId(userId),
      ...permanentExcludes,
      ...recentNopes,
      ...blockedIds.map((id) => new Types.ObjectId(id)),
    ];

    // Priority: find users who already liked/superliked us (mutual like candidates)
    const usersWhoLikedMe = await this.swipeModel
      .find({ toUser: userId, type: { $in: [SwipeType.LIKE, SwipeType.SUPERLIKE] } })
      .distinct('fromUser');

    const prefs = myProfile.preferences || {
      minAge: 18,
      maxAge: 50,
      maxDistance: 50,
      genderPreference: ['male', 'female'],
    };

    const minDob = new Date();
    minDob.setFullYear(minDob.getFullYear() - prefs.maxAge);
    const maxDob = new Date();
    maxDob.setFullYear(maxDob.getFullYear() - prefs.minAge);

    // Use passport location if set, otherwise real profile location
    const passport = mySub.passportLocation;
    const discoveryCoords: [number, number] | null = passport
      ? [passport.lng, passport.lat]
      : myProfile.location?.coordinates?.length === 2
      ? [myProfile.location.coordinates[0], myProfile.location.coordinates[1]]
      : null;

    // Build geo query if location is available (skip when passport has no distance limit)
    const geoQuery: any = {};
    if (discoveryCoords && !passport) {
      const [lng, lat] = discoveryCoords;
      const radiusInRadians = (prefs.maxDistance || 50) / 6371;
      geoQuery['location'] = {
        $geoWithin: { $centerSphere: [[lng, lat], radiusInRadians] },
      };
    } else if (discoveryCoords && passport) {
      // Passport: use a generous radius (200km) around the passport city
      const [lng, lat] = discoveryCoords;
      geoQuery['location'] = {
        $geoWithin: { $centerSphere: [[lng, lat], 200 / 6371] },
      };
    }

    const candidates = await this.profileModel
      .find({
        userId: { $nin: excludeIds },
        isOnboarded: true,
        gender: { $in: prefs.genderPreference },
        dob: { $gte: minDob, $lte: maxDob },
        ...geoQuery,
      })
      .select('-__v')
      .skip((page - 1) * limit)
      .limit(limit + 1)
      .lean();

    const hasMore = candidates.length > limit;
    const results = candidates.slice(0, limit);

    // Attach distance + priority flag, serialize ObjectId fields as strings
    const likedMeSet = new Set(usersWhoLikedMe.map((id) => id.toString()));

    // Get boost/spotlight status in a single batch query
    const resultUserIds = results.map((p) => p.userId?.toString()).filter(Boolean);
    const { boosted, spotlighted } = await this.subscriptionService.getActiveFeatureUsers(resultUserIds);

    const enriched = results.map((profile) => {
      let distance = null;
      if (
        myProfile.location?.coordinates?.length === 2 &&
        profile.location?.coordinates?.length === 2
      ) {
        const [myLng, myLat] = myProfile.location.coordinates;
        const [pLng, pLat] = profile.location.coordinates;
        distance = Math.round(haversineDistance(myLat, myLng, pLat, pLng));
      }
      const userIdStr = profile.userId?.toString();
      // Priority: 0=boosted, 1=spotlighted, 2=liked me, 3=everyone else
      let priority = 3;
      if (boosted.has(userIdStr)) priority = 0;
      else if (spotlighted.has(userIdStr)) priority = 1;
      else if (likedMeSet.has(userIdStr)) priority = 2;
      return {
        ...profile,
        _id: profile._id?.toString(),
        userId: userIdStr,
        distance,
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
    await this.userModel.findByIdAndUpdate(userId, {
      $addToSet: { blockedUsers: new Types.ObjectId(targetId) },
    });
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

    const likerIds = await this.swipeModel
      .find({ toUser: new Types.ObjectId(userId), type: { $in: [SwipeType.LIKE, SwipeType.SUPERLIKE] } })
      .sort({ createdAt: -1 })
      .limit(50)
      .distinct('fromUser');

    const profiles = await this.profileModel
      .find({ userId: { $in: likerIds } })
      .select('userId name photos dob')
      .lean();

    return profiles.map((p) => ({
      ...p,
      _id: p._id?.toString(),
      userId: p.userId?.toString(),
    }));
  }

  async getBlockedUsers(userId: string): Promise<any[]> {
    const user = await this.userModel.findById(userId).lean();
    if (!user || !user.blockedUsers?.length) return [];

    const blockedIds = user.blockedUsers.map((id) => id.toString());
    const profiles = await this.profileModel
      .find({ userId: { $in: blockedIds } })
      .select('userId name photos')
      .lean();

    return profiles;
  }

  async unblockUser(userId: string, targetId: string): Promise<void> {
    await this.userModel.findByIdAndUpdate(userId, {
      $pull: { blockedUsers: new Types.ObjectId(targetId) },
    });
  }

  async deleteAccount(userId: string): Promise<void> {
    await Promise.all([
      this.userModel.findByIdAndDelete(userId),
      this.profileModel.findOneAndDelete({ userId }),
    ]);
  }
}
