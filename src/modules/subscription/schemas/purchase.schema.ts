import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type PurchaseDocument = Purchase & Document;

export enum PurchaseType {
  SUPER_LIKE_PACK = 'super_like_pack',
  ROSE_PACK = 'rose_pack',
  BOOST = 'boost',
  SPOTLIGHT = 'spotlight',
  SUBSCRIPTION_GOLD = 'subscription_gold',
  SUBSCRIPTION_PLATINUM = 'subscription_platinum',
}

@Schema({ timestamps: true, collection: 'purchases' })
export class Purchase {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({ type: String, enum: PurchaseType, required: true })
  type: PurchaseType;

  @Prop({ required: true })
  quantity: number;

  @Prop({ required: true })
  priceCents: number; // store in cents to avoid float issues

  // Store transaction id — unique so a receipt can't be replayed for a second grant
  @Prop()
  transactionId?: string;

  @Prop({ type: String, enum: ['ios', 'android', 'admin'] })
  platform?: string;
}

export const PurchaseSchema = SchemaFactory.createForClass(Purchase);
PurchaseSchema.index({ userId: 1, createdAt: -1 });
PurchaseSchema.index({ transactionId: 1 }, { unique: true, sparse: true });
