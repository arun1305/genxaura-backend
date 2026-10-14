import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type MatchDocument = Match & Document;

@Schema({ timestamps: true, collection: 'matches' })
export class Match {
  @Prop({ type: [{ type: MongooseSchema.Types.ObjectId, ref: 'User' }], required: true })
  users: Types.ObjectId[];

  @Prop({ default: false })
  isSuperLike: boolean;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Message' })
  lastMessage?: Types.ObjectId;

  @Prop()
  lastMessageAt?: Date;

  @Prop({ default: true })
  isActive: boolean;

  // Sorted "<idA>:<idB>" — unique, so two simultaneous mutual likes can't create two matches
  @Prop()
  pairKey?: string;
}

export const MatchSchema = SchemaFactory.createForClass(Match);

MatchSchema.index({ users: 1 });
MatchSchema.index({ pairKey: 1 }, { unique: true, sparse: true });
MatchSchema.index({ lastMessageAt: -1 });
MatchSchema.index({ createdAt: -1 });

export const matchPairKey = (a: string, b: string) => [a, b].sort().join(':');
