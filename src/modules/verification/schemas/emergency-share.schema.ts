import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type EmergencyShareDocument = EmergencyShare & Document;

@Schema({ timestamps: true, collection: 'emergency_shares' })
export class EmergencyShare {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({ required: true, unique: true, index: true })
  token: string; // random UUID

  @Prop({ required: true })
  expiresAt: Date;

  @Prop({ default: true })
  isActive: boolean;

  // Last known location
  @Prop({ type: { lat: Number, lng: Number, address: String }, default: null })
  lastLocation?: { lat: number; lng: number; address?: string } | null;

  @Prop()
  lastLocationAt?: Date;

  // Date plan details (optional, user-set)
  @Prop()
  dateVenueName?: string;

  @Prop()
  dateVenueAddress?: string;

  @Prop()
  matchPersonName?: string;
}

export const EmergencyShareSchema = SchemaFactory.createForClass(EmergencyShare);
EmergencyShareSchema.index({ token: 1 });
EmergencyShareSchema.index({ userId: 1, isActive: 1 });
// TTL index: auto-delete expired shares after 48h
EmergencyShareSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 172800 });
