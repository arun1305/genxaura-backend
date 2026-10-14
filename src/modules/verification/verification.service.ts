import { Injectable, BadRequestException, NotFoundException, Inject } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { randomUUID } from 'crypto';
import * as admin from 'firebase-admin';
import { Verification, VerificationDocument, VerificationType, VerificationStatus } from './schemas/verification.schema';
import { EmergencyShare, EmergencyShareDocument } from './schemas/emergency-share.schema';
import { User, UserDocument } from '../user/schemas/user.schema';
import { Profile, ProfileDocument } from '../profile/schemas/profile.schema';
import { ConfigService } from '@nestjs/config';
import { FIREBASE_ADMIN } from '../../common/config/firebase.module';
import { VisionService } from '../../common/vision/vision.service';

export const ID_TYPES = ['passport', 'drivers_license', 'national_id'] as const;

const SIGNED_URL_TTL_MS = 15 * 60 * 1000;

@Injectable()
export class VerificationService {
  constructor(
    @InjectModel(Verification.name) private verificationModel: Model<VerificationDocument>,
    @InjectModel(EmergencyShare.name) private emergencyShareModel: Model<EmergencyShareDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    @Inject(FIREBASE_ADMIN) private firebaseAdmin: typeof admin,
    private configService: ConfigService,
    private visionService: VisionService,
  ) {}

  // ── Liveness (selfie) ─────────────────────────────────────────────────────

  /**
   * Stores the selfie privately and queues it for human review (compared against the
   * profile photos). Selfies with no face / several faces are bounced back immediately.
   * Never auto-approves.
   */
  async submitLivenessCheck(
    userId: string,
    file: Express.Multer.File,
  ): Promise<{ status: VerificationStatus }> {
    const uid = new Types.ObjectId(userId);
    const existing = await this.verificationModel.findOne({
      userId: uid,
      type: VerificationType.LIVENESS,
      status: VerificationStatus.APPROVED,
    });
    if (existing) return { status: VerificationStatus.APPROVED };

    const faces = await this.visionService.detectFaces(file.buffer, this.firebaseAdmin);
    if (faces.checked && faces.faceCount !== 1) {
      await this.verificationModel.findOneAndUpdate(
        { userId: uid, type: VerificationType.LIVENESS },
        {
          $set: {
            status: VerificationStatus.NEEDS_RETRY,
            rejectionReason: faces.faceCount === 0 ? 'No face detected' : 'More than one face detected',
            submittedAt: new Date(),
          },
          $inc: { attemptCount: 1 },
        },
        { upsert: true },
      );
      return { status: VerificationStatus.NEEDS_RETRY };
    }

    const selfiePath = await this.storePrivately(userId, 'selfie', file);
    await this.verificationModel.findOneAndUpdate(
      { userId: uid, type: VerificationType.LIVENESS },
      {
        $set: {
          selfiePath,
          ...(faces.checked && { faceMatchScore: faces.confidence }),
          status: VerificationStatus.PENDING,
          submittedAt: new Date(),
        },
        $unset: { rejectionReason: 1, selfieUrl: 1 },
        $inc: { attemptCount: 1 },
      },
      { upsert: true },
    );
    return { status: VerificationStatus.PENDING };
  }

  // ── ID Verification ───────────────────────────────────────────────────────

  async submitIDVerification(
    userId: string,
    file: Express.Multer.File,
    idType: string,
  ): Promise<{ status: VerificationStatus }> {
    if (!ID_TYPES.includes(idType as any)) throw new BadRequestException('Invalid idType');

    // Stored privately — an ID document must never be publicly readable
    const idDocumentPath = await this.storePrivately(userId, 'id', file);
    await this.verificationModel.findOneAndUpdate(
      { userId: new Types.ObjectId(userId), type: VerificationType.ID },
      {
        $set: { idDocumentPath, idType, status: VerificationStatus.PENDING, submittedAt: new Date() },
        $unset: { rejectionReason: 1, idDocumentUrl: 1 },
        $inc: { attemptCount: 1 },
      },
      { upsert: true },
    );

    return { status: VerificationStatus.PENDING };
  }

  // ── Admin review ──────────────────────────────────────────────────────────

  async listForReview(status: string, type: VerificationType | undefined, page: number, limit: number) {
    page = Math.max(1, page || 1);
    limit = Math.min(100, Math.max(1, limit || 20));
    const filter: any = { status: status || VerificationStatus.PENDING };
    if (type) filter.type = type;

    const [items, total] = await Promise.all([
      this.verificationModel
        .find(filter)
        .sort({ submittedAt: 1, updatedAt: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.verificationModel.countDocuments(filter),
    ]);

    const profiles = await this.profileModel
      .find({ userId: { $in: items.map((i) => i.userId) } })
      .select('userId name photos')
      .lean();
    const profileMap = new Map(profiles.map((p) => [p.userId.toString(), p]));

    const enriched = await Promise.all(
      items.map(async (v) => {
        const profile = profileMap.get(v.userId.toString());
        return {
          userId: v.userId.toString(),
          name: profile?.name ?? null,
          profilePhotoUrl: profile?.photos?.find((p) => p.isMain)?.url ?? profile?.photos?.[0]?.url ?? null,
          type: v.type,
          status: v.status,
          idType: v.idType ?? null,
          documentUrl: v.idDocumentPath ? await this.signedUrl(v.idDocumentPath) : null,
          selfieUrl: v.selfiePath ? await this.signedUrl(v.selfiePath) : null,
          submittedAt: v.submittedAt ?? (v as any).updatedAt,
          attemptCount: v.attemptCount,
        };
      }),
    );

    return { items: enriched, total, page, totalPages: Math.ceil(total / limit) };
  }

  async approve(userId: string, type: VerificationType): Promise<void> {
    const uid = new Types.ObjectId(userId);
    const res = await this.verificationModel.findOneAndUpdate(
      { userId: uid, type },
      { $set: { status: VerificationStatus.APPROVED, verifiedAt: new Date() }, $unset: { rejectionReason: 1 } },
    );
    if (!res) throw new NotFoundException('No verification submitted');

    if (type === VerificationType.ID) {
      await this.userModel.findByIdAndUpdate(uid, { idVerified: true });
      await this.profileModel.findOneAndUpdate({ userId: uid }, { isIdVerified: true });
    } else {
      await this.userModel.findByIdAndUpdate(uid, { livenessVerified: true });
      await this.profileModel.findOneAndUpdate({ userId: uid }, { isLivenessVerified: true });
    }
  }

  async reject(userId: string, type: VerificationType, reason: string): Promise<void> {
    const uid = new Types.ObjectId(userId);
    const res = await this.verificationModel.findOneAndUpdate(
      { userId: uid, type },
      { $set: { status: VerificationStatus.REJECTED, rejectionReason: reason } },
    );
    if (!res) throw new NotFoundException('No verification submitted');

    const badge = type === VerificationType.ID ? 'idVerified' : 'livenessVerified';
    const profileBadge = type === VerificationType.ID ? 'isIdVerified' : 'isLivenessVerified';
    await this.userModel.findByIdAndUpdate(uid, { [badge]: false });
    await this.profileModel.findOneAndUpdate({ userId: uid }, { [profileBadge]: false });
  }

  async getVerificationStatus(userId: string) {
    const [liveness, id] = await Promise.all([
      this.verificationModel.findOne({ userId: new Types.ObjectId(userId), type: VerificationType.LIVENESS }).lean(),
      this.verificationModel.findOne({ userId: new Types.ObjectId(userId), type: VerificationType.ID }).lean(),
    ]);
    return {
      liveness: liveness
        ? { status: liveness.status, submittedAt: liveness.submittedAt ?? null, rejectionReason: liveness.rejectionReason ?? null }
        : null,
      id: id ? { status: id.status, idType: id.idType, rejectionReason: id.rejectionReason ?? null } : null,
    };
  }

  // ── Emergency Share ───────────────────────────────────────────────────────

  async createEmergencyShare(
    userId: string,
    opts: { dateVenueName?: string; dateVenueAddress?: string; matchPersonName?: string; durationHours?: number },
  ): Promise<{ token: string; expiresAt: Date; shareUrl: string }> {
    // Deactivate previous shares
    await this.emergencyShareModel.updateMany(
      { userId: new Types.ObjectId(userId), isActive: true },
      { isActive: false },
    );

    const token = randomUUID();
    const durationMs = ((opts.durationHours || 4) * 60 * 60 * 1000);
    const expiresAt = new Date(Date.now() + durationMs);

    await this.emergencyShareModel.create({
      userId: new Types.ObjectId(userId),
      token,
      expiresAt,
      dateVenueName: opts.dateVenueName,
      dateVenueAddress: opts.dateVenueAddress,
      matchPersonName: opts.matchPersonName,
    });

    return { token, expiresAt, shareUrl: this.shareUrl(token) };
  }

  async updateEmergencyLocation(
    userId: string,
    lat: number,
    lng: number,
    address?: string,
  ): Promise<void> {
    const updated = await this.emergencyShareModel.findOneAndUpdate(
      { userId: new Types.ObjectId(userId), isActive: true, expiresAt: { $gt: new Date() } },
      {
        $set: {
          lastLocation: { lat, lng, address },
          lastLocationAt: new Date(),
        },
      },
    );
    if (!updated) throw new NotFoundException('No active emergency share');
  }

  /** Public view for the trusted contact — only what they need, nothing internal. */
  async getEmergencyShare(token: string): Promise<any> {
    const share = await this.emergencyShareModel
      .findOne({ token, isActive: true, expiresAt: { $gt: new Date() } })
      .lean();
    if (!share) throw new NotFoundException('Share not found or expired');

    const profile = await this.profileModel
      .findOne({ userId: share.userId })
      .select('name photos')
      .lean();

    return {
      userName: profile?.name || 'Unknown',
      userPhoto: profile?.photos?.find((p) => p.isMain)?.url || profile?.photos?.[0]?.url || null,
      dateVenueName: share.dateVenueName ?? null,
      dateVenueAddress: share.dateVenueAddress ?? null,
      matchPersonName: share.matchPersonName ?? null,
      lastLocation: share.lastLocation ?? null,
      lastLocationAt: share.lastLocationAt ?? null,
      expiresAt: share.expiresAt,
    };
  }

  async deactivateEmergencyShare(userId: string): Promise<void> {
    await this.emergencyShareModel.updateMany(
      { userId: new Types.ObjectId(userId), isActive: true },
      { isActive: false },
    );
  }

  async getActiveEmergencyShare(userId: string): Promise<any> {
    const share = await this.emergencyShareModel
      .findOne({ userId: new Types.ObjectId(userId), isActive: true, expiresAt: { $gt: new Date() } })
      .lean();
    if (!share) return null;

    return { ...share, shareUrl: this.shareUrl(share.token) };
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private shareUrl(token: string): string {
    const base =
      this.configService.get<string>('SHARE_BASE_URL') ||
      `https://${this.configService.get<string>('APP_DOMAIN') || 'genxaura.app'}`;
    return `${base.replace(/\/$/, '')}/safety/share/${token}`;
  }

  private async storePrivately(userId: string, kind: string, file: Express.Multer.File): Promise<string> {
    const ext = file.mimetype.split('/')[1] || 'jpg';
    const path = `verification/${userId}/${kind}-${randomUUID()}.${ext}`;
    await this.firebaseAdmin
      .storage()
      .bucket()
      .file(path)
      .save(file.buffer, { metadata: { contentType: file.mimetype, metadata: { userId } } });
    return path;
  }

  private async signedUrl(path: string): Promise<string | null> {
    try {
      const [url] = await this.firebaseAdmin
        .storage()
        .bucket()
        .file(path)
        .getSignedUrl({ action: 'read', expires: Date.now() + SIGNED_URL_TTL_MS });
      return url;
    } catch {
      return null;
    }
  }
}
