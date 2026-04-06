// swipe.controller.ts
import { Controller, Post, Body, UseGuards, HttpCode, HttpStatus } from '@nestjs/common';
import { SwipeService } from './swipe.service';
import { CreateSwipeDto } from './dto/swipe.dto';
import { JwtAuthGuard } from '../../guards/jwt-auth.guard';
import { CurrentUser } from '../../decorators/public.decorator';

@Controller('swipe')
@UseGuards(JwtAuthGuard)
export class SwipeController {
  constructor(private readonly swipeService: SwipeService) {}

  @Post()
  async swipe(
    @CurrentUser('_id') userId: string,
    @Body() dto: CreateSwipeDto,
  ) {
    const result = await this.swipeService.swipe(userId, dto);
    return { success: true, data: result };
  }

  @Post('undo')
  async undo(@CurrentUser('_id') userId: string) {
    const result = await this.swipeService.undoSwipe(userId);
    return { success: true, data: result };
  }
}
