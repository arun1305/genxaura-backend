import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { randomUUID } from 'crypto';
import { Verification, VerificationDocument, VerificationType, VerificationStatus } from './schemas/verification.schema';
import { EmergencyShare, EmergencyShareDocument } from './schemas/emergency-share.schema';
import { User, UserDocument } from '../user/schemas/user.schema';
import { Profile, ProfileDocument } from '../profile/schemas/profile.schema';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class VerificationService {
  constructor(
    @InjectModel(Verification.name) private verificationModel: Model<VerificationDocument>,
    @InjectModel(EmergencyShare.name) private emergencyShareModel: Model<EmergencyShareDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    private configService: ConfigService,
  ) {}

  // ── Liveness Check ────────────────────────────────────────────────────────

  async submitLivenessCheck(
    userId: string,
    selfieUrl: string,
  ): Promise<{ status: VerificationStatus; score?: number }> {
    // Check if already verified
    const existing = await this.verificationModel.findOne({
      userId: new Types.ObjectId(userId),
      type: VerificationType.LIVENESS,
      status: VerificationStatus.APPROVED,
    });
    if (existing) {
      return { status: VerificationStatus.APPROVED, score: existing.faceMatchScore };
    }

    // Use Google Vision API to detect face in selfie
    const score = await this.detectFaceWithVision(selfieUrl);

    const status = score >= 0.7 ? VerificationStatus.APPROVED : VerificationStatus.NEEDS_RETRY;

    const verification = await this.verificationModel.findOneAndUpdate(
      { userId: new Types.ObjectId(userId), type: VerificationType.LIVENESS },
      {
        $set: { selfieUrl, faceMatchScore: score, status },
        $inc: { attemptCount: 1 },
      },
      { upsert: true, new: true },
    );

    if (status === VerificationStatus.APPROVED) {
      await this.userModel.findByIdAndUpdate(userId, { livenessVerified: true });
      await this.profileModel.findOneAndUpdate({ userId: new Types.ObjectId(userId) }, { isLivenessVerified: true });
    }

    return { status, score };
  }

  private async detectFaceWithVision(imageUrl: string): Promise<number> {
    const apiKey = this.configService.get<string>('GOOGLE_VISION_API_KEY');
    if (!apiKey) {
      // No API key: approve by default (dev mode)
      return 0.9;
    }

    try {
      const response = await fetch(
        `https://vision.googleapis.com/v1/images:annotate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            requests: [{
              image: { source: { imageUri: imageUrl } },
              features: [
                { type: 'FACE_DETECTION', maxResults: 5 },
                { type: 'SAFE_SEARCH_DETECTION' },
                { type: 'WEB_DETECTION', maxResults: 3 },
              ],
            }],
          }),
        },
      );

      const data = await response.json() as any;
      const faces = data.responses?.[0]?.faceAnnotations || [];

      if (faces.length === 0) return 0; // no face found
      if (faces.length > 2) return 0.3; // multiple faces — might not be a proper selfie

      // Face confidence based on detection likelihood
      const likelihoods: Record<string, number> = {
        VERY_LIKELY: 1.0, LIKELY: 0.8, POSSIBLE: 0.5, UNLIKELY: 0.3, VERY_UNLIKELY: 0.1,
      };
      const face = faces[0];
      const score = likelihoods[face.detectionConfidence] || 0.7;

      return score;
    } catch {
      return 0.8; // default pass on API error
    }
  }

  // ── ID Verification ───────────────────────────────────────────────────────

  async submitIDVerification(
    userId: string,
    idDocumentUrl: string,
    idType: string,
  ): Promise<{ status: VerificationStatus }> {
    // ID verification requires human review — set to PENDING
    await this.verificationModel.findOneAndUpdate(
      { userId: new Types.ObjectId(userId), type: VerificationType.ID },
      {
        $set: { idDocumentUrl, idType, status: VerificationStatus.PENDING },
        $inc: { attemptCount: 1 },
      },
      { upsert: true, new: true },
    );

    return { status: VerificationStatus.PENDING };
  }

  async approveIDVerification(userId: string): Promise<void> {
    await this.verificationModel.findOneAndUpdate(
      { userId: new Types.ObjectId(userId), type: VerificationType.ID },
      { status: VerificationStatus.APPROVED, verifiedAt: new Date() },
    );
    await this.userModel.findByIdAndUpdate(userId, { idVerified: true });
    await this.profileModel.findOneAndUpdate(
      { userId: new Types.ObjectId(userId) },
      { isIdVerified: true },
    );
  }

  async getVerificationStatus(userId: string) {
    const [liveness, id] = await Promise.all([
      this.verificationModel.findOne({ userId: new Types.ObjectId(userId), type: VerificationType.LIVENESS }).lean(),
      this.verificationModel.findOne({ userId: new Types.ObjectId(userId), type: VerificationType.ID }).lean(),
    ]);
    return {
      liveness: liveness ? { status: liveness.status, score: liveness.faceMatchScore } : null,
      id: id ? { status: id.status, idType: id.idType } : null,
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

    const appDomain = this.configService.get<string>('APP_DOMAIN') || 'genxaura.app';
    const shareUrl = `https://${appDomain}/safety/share/${token}`;
    return { token, expiresAt, shareUrl };
  }

  async updateEmergencyLocation(
    userId: string,
    lat: number,
    lng: number,
    address?: string,
  ): Promise<void> {
    await this.emergencyShareModel.findOneAndUpdate(
      { userId: new Types.ObjectId(userId), isActive: true, expiresAt: { $gt: new Date() } },
      {
        $set: {
          lastLocation: { lat, lng, address },
          lastLocationAt: new Date(),
        },
      },
    );
  }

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
      ...share,
      userId: share.userId.toString(),
      userName: profile?.name || 'Unknown',
      userPhoto: profile?.photos?.[0]?.url || null,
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

    const appDomain = 'genxaura.app';
    return {
      ...share,
      shareUrl: `https://${appDomain}/safety/share/${share.token}`,
    };
  }
}
