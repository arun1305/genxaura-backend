import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type SwipeDocument = Swipe & Document;

export enum SwipeType {
  LIKE = 'like',
  NOPE = 'nope',
  SUPERLIKE = 'superlike',
}

@Schema({ timestamps: true, collection: 'swipes' })
export class Swipe {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  fromUser: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  toUser: Types.ObjectId;

  @Prop({ type: String, enum: SwipeType, required: true })
  type: SwipeType;
}

export const SwipeSchema = SchemaFactory.createForClass(Swipe);

// Compound unique index: one swipe per user pair
SwipeSchema.index({ fromUser: 1, toUser: 1 }, { unique: true });
SwipeSchema.index({ fromUser: 1, type: 1 });
SwipeSchema.index({ toUser: 1, type: 1 });
SwipeSchema.index({ createdAt: -1 });
