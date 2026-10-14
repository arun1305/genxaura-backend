// ── swipe.dto.ts ──────────────────────────────────────────────────────
import { IsEnum, IsMongoId } from 'class-validator';
import { SwipeType } from '../schemas/swipe.schema';

export class CreateSwipeDto {
  @IsMongoId()
  toUserId: string;

  @IsEnum(SwipeType)
  type: SwipeType;
}
