import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type VerificationDocument = Verification & Document;

export enum VerificationType {
  LIVENESS = 'liveness',
  ID = 'id',
}

export enum VerificationStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  REJECTED = 'rejected',
  NEEDS_RETRY = 'needs_retry',
}

@Schema({ timestamps: true, collection: 'verifications' })
export class Verification {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({ type: String, enum: VerificationType, required: true })
  type: VerificationType;

  @Prop({ type: String, enum: VerificationStatus, default: VerificationStatus.PENDING })
  status: VerificationStatus;

  // Liveness: selfie URL
  @Prop()
  selfieUrl?: string;

  // Face match score (0-1)
  @Prop({ min: 0, max: 1 })
  faceMatchScore?: number;

  // ID verification
  @Prop()
  idDocumentUrl?: string;

  @Prop() // passport, drivers_license, national_id
  idType?: string;

  @Prop()
  rejectionReason?: string;

  @Prop()
  verifiedAt?: Date;

  @Prop({ default: 0 })
  attemptCount: number;

  // Private storage paths (never public URLs) for the selfie / ID document under review
  @Prop()
  selfiePath?: string;

  @Prop()
  idDocumentPath?: string;

  @Prop()
  submittedAt?: Date;
}

export const VerificationSchema = SchemaFactory.createForClass(Verification);
VerificationSchema.index({ userId: 1, type: 1 });
VerificationSchema.index({ status: 1, type: 1 });
