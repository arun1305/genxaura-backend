import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type MatchDocument = Match & Document;

@Schema({ timestamps: true, collection: 'matches' })
export class Match {
  @Prop({ type: [{ type: Types.ObjectId, ref: 'User' }], required: true })
  users: Types.ObjectId[];

  @Prop({ default: false })
  isSuperLike: boolean;

  @Prop({ type: Types.ObjectId, ref: 'Message' })
  lastMessage?: Types.ObjectId;

  @Prop()
  lastMessageAt?: Date;

  @Prop({ default: true })
  isActive: boolean;
}

export const MatchSchema = SchemaFactory.createForClass(Match);

MatchSchema.index({ users: 1 });
MatchSchema.index({ lastMessageAt: -1 });
MatchSchema.index({ createdAt: -1 });
