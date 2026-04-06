import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type SubscriptionDocument = Subscription & Document;

export enum SubscriptionTier {
  FREE = 'free',
  GOLD = 'gold',
  PLATINUM = 'platinum',
}

@Schema({ timestamps: true, collection: 'subscriptions' })
export class Subscription {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, unique: true })
  userId: Types.ObjectId;

  @Prop({ type: String, enum: SubscriptionTier, default: SubscriptionTier.FREE })
  tier: SubscriptionTier;

  @Prop()
  expiresAt?: Date;

  @Prop()
  purchasedAt?: Date;

  // receipt/transaction reference for IAP validation
  @Prop()
  transactionId?: string;

  // Daily usage counters (reset daily)
  @Prop({ default: 0 })
  dailyLikesUsed: number;

  @Prop({ default: 0 })
  dailySuperLikesUsed: number;

  @Prop({ default: 0 })
  dailyUndosUsed: number;

  @Prop()
  dailyCounterResetAt?: Date;

  // Monthly usage counters (reset monthly)
  @Prop({ default: 0 })
  monthlyBoostsUsed: number;

  @Prop()
  monthlyCounterResetAt?: Date;

  // Active boost info
  @Prop()
  boostExpiresAt?: Date;

  // Passport: override location for discover
  @Prop({ type: { lat: Number, lng: Number, city: String, country: String }, default: null })
  passportLocation?: { lat: number; lng: number; city?: string; country?: string } | null;

  // Incognito mode
  @Prop({ default: false })
  incognitoMode: boolean;

  // À-la-carte balances (purchaseable packs)
  @Prop({ default: 0 })
  superLikesBalance: number;

  @Prop({ default: 0 })
  rosesBalance: number;

  // Spotlight: appears in Top Picks for 24h
  @Prop()
  spotlightExpiresAt?: Date;
}

export const SubscriptionSchema = SchemaFactory.createForClass(Subscription);
SubscriptionSchema.index({ userId: 1 });
