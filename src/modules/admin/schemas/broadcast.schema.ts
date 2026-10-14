import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type BroadcastDocument = Broadcast & Document;

export enum BroadcastType {
  ANNOUNCEMENT = 'announcement',
  PROMOTIONAL = 'promotional',
  SYSTEM = 'system',
}

export enum BroadcastStatus {
  DRAFT = 'draft',
  PUBLISHED = 'published',
  ARCHIVED = 'archived',
}

@Schema({ timestamps: true, collection: 'broadcasts' })
export class Broadcast {
  @Prop({ required: true, maxlength: 120 })
  title: string;

  @Prop({ required: true, maxlength: 500 })
  body: string;

  @Prop({ maxlength: 200 })
  ctaLabel?: string;

  @Prop()
  ctaUrl?: string;

  @Prop({ type: String, enum: BroadcastType, default: BroadcastType.ANNOUNCEMENT })
  type: BroadcastType;

  @Prop({ type: String, enum: BroadcastStatus, default: BroadcastStatus.DRAFT })
  status: BroadcastStatus;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  createdBy: Types.ObjectId;

  @Prop()
  publishedAt?: Date;

  @Prop()
  expiresAt?: Date;
}

export const BroadcastSchema = SchemaFactory.createForClass(Broadcast);
BroadcastSchema.index({ status: 1, publishedAt: -1 });
