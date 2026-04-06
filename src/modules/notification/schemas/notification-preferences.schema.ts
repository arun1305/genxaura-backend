import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type NotificationPreferencesDocument = NotificationPreferences & Document;

@Schema({ timestamps: true, collection: 'notification_preferences' })
export class NotificationPreferences {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, unique: true })
  userId: Types.ObjectId;

  // Push notification toggles
  @Prop({ default: true }) newMatch: boolean;
  @Prop({ default: true }) newMessage: boolean;
  @Prop({ default: true }) superLikeReceived: boolean;
  @Prop({ default: true }) likedYou: boolean;       // Gold+ only
  @Prop({ default: true }) boostActive: boolean;    // in-app only, controls banner
  @Prop({ default: false }) dailyRecap: boolean;    // opt-in digest
  @Prop({ default: true }) reEngagement: boolean;   // 3-day nudge

  // Global mute (overrides all)
  @Prop({ default: false }) muteAll: boolean;

  // Quiet hours (local time, 24h format)
  @Prop({ default: false }) quietHoursEnabled: boolean;
  @Prop({ default: 22 }) quietHoursStart: number;  // 22 = 10pm
  @Prop({ default: 8 })  quietHoursEnd: number;    // 8  = 8am
}

export const NotificationPreferencesSchema = SchemaFactory.createForClass(NotificationPreferences);
NotificationPreferencesSchema.index({ userId: 1 });
