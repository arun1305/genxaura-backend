import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Inject,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import * as admin from 'firebase-admin';
import { v4 as uuidv4 } from 'uuid';
import { Profile, ProfileDocument, PhotoVerificationStatus } from './schemas/profile.schema';
import {
  CreateProfileDto,
  UpdateProfileDto,
  UpdateLocationDto,
  ReorderPhotosDto,
} from './dto/profile.dto';
import { FIREBASE_ADMIN } from '../../common/config/firebase.module';
import { calculateAge } from '../../common/utils/age';
import { VisionService } from '../../common/vision/vision.service';
import { toPublicLocation } from '../../common/utils/geo';
import { UserAccessService } from '../../common/safety/user-access.service';

const MAX_PHOTOS = 6;

function assertValidPreferences(prefs?: { minAge: number; maxAge: number }) {
  if (prefs && prefs.minAge > prefs.maxAge) {
    throw new BadRequestException('minAge must be less than or equal to maxAge');
  }
}

@Injectable()
export class ProfileService {
  constructor(
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    @Inject(FIREBASE_ADMIN) private firebaseAdmin: typeof admin,
    private readonly visionService: VisionService,
    private readonly userAccess: UserAccessService,
  ) {}

  async getMyProfile(userId: string): Promise<ProfileDocument> {
    const profile = await this.profileModel.findOne({ userId });
    if (!profile) throw new NotFoundException('Profile not found');
    return profile;
  }

  async createOrUpdateProfile(
    userId: string,
    dto: CreateProfileDto,
  ): Promise<ProfileDocument> {
    const age = calculateAge(dto.dob);
    if (!(age >= 18)) throw new BadRequestException('Must be 18+ to use GenXAura');
    if (age > 120) throw new BadRequestException('Invalid date of birth');
    assertValidPreferences(dto.preferences);

    const locationData = dto.location
      ? {
          type: 'Point',
          coordinates: [dto.location.lng, dto.location.lat],
          city: dto.location.city,
          country: dto.location.country,
        }
      : undefined;

    const profile = await this.profileModel.findOneAndUpdate(
      { userId },
      {
        $set: {
          name: dto.name,
          dob: dto.dob,
          gender: dto.gender,
          interestedIn: dto.interestedIn,
          bio: dto.bio,
          interests: dto.interests || [],
          ...(locationData && { location: locationData }),
          ...(dto.preferences && { preferences: dto.preferences }),
        },
      },
      { new: true, upsert: true },
    );

    return profile;
  }

  async updateProfile(userId: string, dto: UpdateProfileDto): Promise<ProfileDocument> {
    assertValidPreferences(dto.preferences);
    const update: any = {};

    if (dto.name !== undefined) update.name = dto.name;
    if (dto.bio !== undefined) update.bio = dto.bio;
    if (dto.interests !== undefined) update.interests = dto.interests;
    if (dto.interestedIn !== undefined) update.interestedIn = dto.interestedIn;
    if (dto.preferences !== undefined) update.preferences = dto.preferences;

    if (dto.location) {
      update.location = {
        type: 'Point',
        coordinates: [dto.location.lng, dto.location.lat],
        city: dto.location.city,
        country: dto.location.country,
      };
    }

    const profile = await this.profileModel.findOneAndUpdate(
      { userId },
      { $set: update },
      { new: true },
    );

    if (!profile) throw new NotFoundException('Profile not found');
    return profile;
  }

  async updateLocation(userId: string, dto: UpdateLocationDto): Promise<void> {
    await this.profileModel.findOneAndUpdate(
      { userId },
      {
        $set: {
          location: {
            type: 'Point',
            coordinates: [dto.lng, dto.lat],
            city: dto.city,
            country: dto.country,
          },
          lastActive: new Date(),
        },
      },
    );
  }

  async uploadPhoto(
    userId: string,
    file: Express.Multer.File,
  ): Promise<{ url: string; storagePath: string; verificationStatus: PhotoVerificationStatus }> {
    const profile = await this.profileModel.findOneAndUpdate(
      { userId },
      { $setOnInsert: { userId } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    if (profile.photos.length >= MAX_PHOTOS) {
      throw new BadRequestException(`Maximum ${MAX_PHOTOS} photos allowed`);
    }

    // AI content moderation. If the Vision API is unavailable the photo is held for human review.
    const moderation = await this.visionService.moderateImage(
      file.buffer,
      file.mimetype,
      this.firebaseAdmin,
    );
    if (moderation.checked && !moderation.approved) {
      throw new BadRequestException(
        moderation.reason || 'Photo did not pass content moderation',
      );
    }
    const verificationStatus = moderation.checked
      ? PhotoVerificationStatus.APPROVED
      : PhotoVerificationStatus.PENDING;

    const ext = file.mimetype.split('/')[1];
    const storagePath = `photos/${userId}/${uuidv4()}.${ext}`;
    const bucket = this.firebaseAdmin.storage().bucket();
    const fileRef = bucket.file(storagePath);

    try {
      await fileRef.save(file.buffer, {
        metadata: {
          contentType: file.mimetype,
          metadata: { userId },
        },
      });
      await fileRef.makePublic();
    } catch (err) {
      console.error('[Storage Error]', err?.message, err?.code, err?.errors);
      throw err;
    }
    const url = `https://storage.googleapis.com/${bucket.name}/${storagePath}`;

    // Atomic: only push while fewer than MAX_PHOTOS exist (guards concurrent uploads).
    // Uploading never touches isOnboarded.
    const updated = await this.profileModel.findOneAndUpdate(
      { userId, [`photos.${MAX_PHOTOS - 1}`]: { $exists: false } },
      [
        {
          $set: {
            photos: {
              $concatArrays: [
                '$photos',
                [
                  {
                    url,
                    storagePath,
                    order: { $size: '$photos' },
                    isMain: { $eq: [{ $size: '$photos' }, 0] },
                    verificationStatus,
                  },
                ],
              ],
            },
          },
        },
      ],
      { new: true },
    );
    if (!updated) {
      await fileRef.delete().catch(() => {});
      throw new BadRequestException(`Maximum ${MAX_PHOTOS} photos allowed`);
    }

    return { url, storagePath, verificationStatus };
  }

  async deletePhoto(userId: string, storagePath: string): Promise<void> {
    const profile = await this.profileModel.findOne({ userId });
    if (!profile) throw new NotFoundException('Profile not found');

    const photoExists = profile.photos.some((p) => p.storagePath === storagePath);
    if (!photoExists) throw new NotFoundException('Photo not found');

    // Delete from Firebase Storage
    try {
      await this.firebaseAdmin.storage().bucket().file(storagePath).delete();
    } catch {
      // Ignore if already deleted
    }

    await this.profileModel.findOneAndUpdate(
      { userId },
      { $pull: { photos: { storagePath } } },
    );

    // If deleted was main, set first remaining as main
    const updated = await this.profileModel.findOne({ userId });
    if (updated?.photos.length > 0 && !updated.photos.some((p) => p.isMain)) {
      updated.photos[0].isMain = true;
      await updated.save();
    }
  }

  async reorderPhotos(userId: string, dto: ReorderPhotosDto): Promise<ProfileDocument> {
    const profile = await this.profileModel.findOne({ userId });
    if (!profile) throw new NotFoundException('Profile not found');

    const current = profile.photos.map((p) => p.storagePath);
    const requested = new Set(dto.photoOrder);
    if (requested.size !== dto.photoOrder.length || requested.size !== current.length || !current.every((p) => requested.has(p))) {
      throw new BadRequestException('photoOrder must list every photo exactly once');
    }

    const reordered = dto.photoOrder.map((storagePath, index) => {
      const photo = profile.photos.find((p) => p.storagePath === storagePath);
      if (!photo) throw new BadRequestException(`Photo not found: ${storagePath}`);
      return { ...photo, order: index, isMain: index === 0 };
    });

    profile.photos = reordered as any;
    return profile.save();
  }

  async completeOnboarding(userId: string): Promise<void> {
    const profile = await this.profileModel.findOne({ userId });
    if (!profile) throw new NotFoundException('Profile not found');

    if (!profile.name || !profile.dob || !profile.gender) {
      throw new BadRequestException('Complete all required fields before finishing onboarding');
    }

    await this.profileModel.findOneAndUpdate({ userId }, { $set: { isOnboarded: true } });
  }

  async getProfileById(profileId: string): Promise<ProfileDocument> {
    const profile = await this.profileModel.findById(profileId);
    if (!profile) throw new NotFoundException('Profile not found');
    return profile;
  }

  /** Another user's profile as seen by `viewerId` — no raw coordinates, hidden when blocked/banned. */
  async getProfileByUserId(viewerId: string, targetId: string): Promise<any> {
    const target = new Types.ObjectId(targetId);
    if (viewerId === targetId) return this.getMyProfile(viewerId);

    if (!(await this.userAccess.canView(viewerId, targetId))) {
      throw new NotFoundException('Profile not found');
    }
    const [profile, viewer] = await Promise.all([
      this.profileModel.findOne({ userId: target }).select('-__v').lean(),
      this.profileModel.findOne({ userId: new Types.ObjectId(viewerId) }).select('location').lean(),
    ]);
    if (!profile) throw new NotFoundException('Profile not found');

    return toPublicLocation(
      {
        ...profile,
        photos: profile.photos.filter((p) => p.verificationStatus !== PhotoVerificationStatus.REJECTED),
      },
      viewer?.location?.coordinates,
    );
  }
}
