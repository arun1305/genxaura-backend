// ── swipe.dto.ts ──────────────────────────────────────────────────────
import { IsEnum, IsString, IsNotEmpty } from 'class-validator';
import { SwipeType } from '../schemas/swipe.schema';

export class CreateSwipeDto {
  @IsString()
  @IsNotEmpty()
  toUserId: string;

  @IsEnum(SwipeType)
  type: SwipeType;
}
