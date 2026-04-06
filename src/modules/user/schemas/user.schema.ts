import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type UserDocument = User & Document;

export enum AuthProvider {
  PHONE = 'phone',
  GOOGLE = 'google',
  APPLE = 'apple',
  EMAIL = 'email',
}

@Schema({ timestamps: true, collection: 'users' })
export class User {
  @Prop({ unique: true, sparse: true, lowercase: true })
  email?: string;

  @Prop({ unique: true, sparse: true })
  phone?: string;

  @Prop({ select: false })
  password?: string;

  @Prop({ unique: true, sparse: true })
  firebaseUid?: string;

  @Prop({ type: String, enum: AuthProvider, default: AuthProvider.PHONE })
  authProvider: AuthProvider;

  @Prop()
  fcmToken?: string;

  @Prop({ default: true })
  isActive: boolean;

  @Prop({ default: false })
  isVerified: boolean;

  // Moderation / Trust
  @Prop({ default: 0 })
  strikeCount: number;

  @Prop({ default: false })
  isBanned: boolean;

  @Prop()
  banReason?: string;

  @Prop()
  bannedAt?: Date;

  @Prop()
  banExpiresAt?: Date;

  // Verification badges
  @Prop({ default: false })
  livenessVerified: boolean;

  @Prop({ default: false })
  idVerified: boolean;

  @Prop({ type: [{ type: Types.ObjectId, ref: 'User' }], default: [] })
  blockedUsers: Types.ObjectId[];

  @Prop({ type: [{ type: Types.ObjectId, ref: 'User' }], default: [] })
  reportedUsers: Types.ObjectId[];

  @Prop()
  refreshToken?: string;

  @Prop({ default: false })
  isAdmin: boolean;

  @Prop({ default: false })
  isShadowBanned: boolean;
}

export const UserSchema = SchemaFactory.createForClass(User);

// Indexes
UserSchema.index({ email: 1 });
UserSchema.index({ phone: 1 });
UserSchema.index({ firebaseUid: 1 });
UserSchema.index({ isAdmin: 1 });
