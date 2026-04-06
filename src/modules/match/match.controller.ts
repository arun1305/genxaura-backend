// match.controller.ts
import {
  Controller,
  Get,
  Delete,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { MatchService } from './match.service';
import { JwtAuthGuard } from '../../guards/jwt-auth.guard';
import { CurrentUser } from '../../decorators/public.decorator';

@Controller('matches')
@UseGuards(JwtAuthGuard)
export class MatchController {
  constructor(private readonly matchService: MatchService) {}

  @Get()
  async getMatches(@CurrentUser('_id') userId: string) {
    const matches = await this.matchService.getMatches(userId);
    return { success: true, data: matches };
  }

  @Delete(':matchId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async unmatch(
    @CurrentUser('_id') userId: string,
    @Param('matchId') matchId: string,
  ) {
    await this.matchService.unmatch(userId, matchId);
  }
}
