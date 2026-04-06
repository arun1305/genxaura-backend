import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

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
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({ type: String, enum: PurchaseType, required: true })
  type: PurchaseType;

  @Prop({ required: true })
  quantity: number;

  @Prop({ required: true })
  priceCents: number; // store in cents to avoid float issues

  @Prop()
  transactionId?: string;
}

export const PurchaseSchema = SchemaFactory.createForClass(Purchase);
PurchaseSchema.index({ userId: 1, createdAt: -1 });
