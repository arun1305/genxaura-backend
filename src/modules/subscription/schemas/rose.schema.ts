import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type RoseDocument = Rose & Document;

@Schema({ timestamps: true, collection: 'roses' })
export class Rose {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  fromUser: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  toUser: Types.ObjectId;

  @Prop({ default: false })
  seen: boolean;

  @Prop()
  message?: string; // optional note with the rose
}

export const RoseSchema = SchemaFactory.createForClass(Rose);
RoseSchema.index({ toUser: 1, seen: 1 });
RoseSchema.index({ fromUser: 1, toUser: 1 }, { unique: true });
