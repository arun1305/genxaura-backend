import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type TextFlagDocument = TextFlag & Document;

export enum FlagSeverity {
  LOW = 'low',
  MEDIUM = 'medium',
  HIGH = 'high',
}

export enum FlagCategory {
  HATE_SPEECH = 'hate_speech',
  SEXUAL_HARASSMENT = 'sexual_harassment',
  THREATS = 'threats',
  SPAM = 'spam',
  OFFENSIVE = 'offensive',
}

@Schema({ timestamps: true, collection: 'text_flags' })
export class TextFlag {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  senderId: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  recipientId: Types.ObjectId;

  @Prop({ required: true })
  matchId: string;

  @Prop({ required: true })
  messageId: string;

  @Prop({ required: true })
  content: string;

  @Prop({ type: String, enum: FlagSeverity, required: true })
  severity: FlagSeverity;

  @Prop({ type: [String], enum: FlagCategory })
  categories: FlagCategory[];

  @Prop({ default: false })
  recipientBothered: boolean; // did recipient tap "Yes, this bothers me"

  @Prop({ default: false })
  reportedByRecipient: boolean;
}

export const TextFlagSchema = SchemaFactory.createForClass(TextFlag);
TextFlagSchema.index({ matchId: 1 });
TextFlagSchema.index({ senderId: 1, createdAt: -1 });
