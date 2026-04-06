import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type ModerationActionDocument = ModerationAction & Document;

export enum ModerationActionType {
  WARNING = 'warning',
  STRIKE = 'strike',
  TEMPORARY_BAN = 'temporary_ban',
  PERMANENT_BAN = 'permanent_ban',
  PHOTO_REMOVED = 'photo_removed',
  MESSAGE_REMOVED = 'message_removed',
}

@Schema({ timestamps: true, collection: 'moderation_actions' })
export class ModerationAction {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Report' })
  reportId?: Types.ObjectId;

  @Prop({ type: String, enum: ModerationActionType, required: true })
  type: ModerationActionType;

  @Prop({ required: true, maxlength: 500 })
  reason: string;

  @Prop({ min: 0, max: 3 })
  strikeNumber?: number;

  @Prop()
  expiresAt?: Date; // for temp bans

  @Prop({ default: 'system' })
  issuedBy: string; // 'system' or admin userId

  @Prop({ default: false })
  appealed: boolean;

  @Prop()
  appealNote?: string;
}

export const ModerationActionSchema = SchemaFactory.createForClass(ModerationAction);
ModerationActionSchema.index({ userId: 1, createdAt: -1 });
ModerationActionSchema.index({ type: 1, createdAt: -1 });
