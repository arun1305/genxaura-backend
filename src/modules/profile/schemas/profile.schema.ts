import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type ProfileDocument = Profile & Document;

export enum Gender {
  MALE = 'male',
  FEMALE = 'female',
  NON_BINARY = 'non_binary',
  OTHER = 'other',
}

export enum PhotoVerificationStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  REJECTED = 'rejected',
}

@Schema({ _id: false })
class Photo {
  @Prop({ required: true })
  url: string;

  @Prop({ required: true })
  storagePath: string;

  @Prop({ default: 0 })
  order: number;

  @Prop({ default: false })
  isMain: boolean;

  @Prop({ type: String, enum: PhotoVerificationStatus, default: PhotoVerificationStatus.PENDING })
  verificationStatus: PhotoVerificationStatus;

  @Prop()
  rejectionReason?: string;
}

@Schema({ _id: false })
class Location {
  @Prop({ type: String, default: 'Point' })
  type: string;

  @Prop({ type: [Number] })
  coordinates: number[]; // [lng, lat]

  @Prop()
  city?: string;

  @Prop()
  country?: string;
}

@Schema({ _id: false })
class Preferences {
  @Prop({ default: 18 })
  minAge: number;

  @Prop({ default: 50 })
  maxAge: number;

  @Prop({ default: 50 })
  maxDistance: number; // km

  @Prop({ type: [String], enum: Gender, default: ['male', 'female'] })
  genderPreference: Gender[];
}

@Schema({ timestamps: true, collection: 'profiles' })
export class Profile {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true, unique: true })
  userId: Types.ObjectId;

  @Prop({ trim: true, maxlength: 50 })
  name: string;

  @Prop()
  dob: Date;

  @Prop({ type: String, enum: Gender })
  gender: Gender;

  @Prop({ type: [String], enum: Gender, default: ['male', 'female'] })
  interestedIn: Gender[];

  @Prop({ maxlength: 500, default: '' })
  bio: string;

  @Prop({ type: [String], default: [] })
  interests: string[];

  @Prop({ type: [Photo], default: [] })
  photos: Photo[];

  @Prop({ type: Location })
  location: Location;

  @Prop({ type: Preferences, default: () => ({}) })
  preferences: Preferences;

  @Prop({ default: false })
  isOnboarded: boolean;

  @Prop({ default: Date.now })
  lastActive: Date;

  // Verification badges (mirrored from User for fast discover queries)
  @Prop({ default: false })
  isLivenessVerified: boolean;

  @Prop({ default: false })
  isIdVerified: boolean;
}

export const ProfileSchema = SchemaFactory.createForClass(Profile);

// Geospatial index for location queries
ProfileSchema.index({ 'location': '2dsphere' });
ProfileSchema.index({ isOnboarded: 1 });
