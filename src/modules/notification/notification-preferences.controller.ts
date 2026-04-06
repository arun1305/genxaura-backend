import { Controller, Get, Patch, Body, UseGuards } from '@nestjs/common';
import { NotificationPreferencesService } from './notification-preferences.service';
import { JwtAuthGuard } from '../../guards/jwt-auth.guard';
import { CurrentUser } from '../../decorators/public.decorator';
import { IsBoolean, IsNumber, IsOptional, Max, Min } from 'class-validator';

class UpdatePrefsDto {
  @IsBoolean() @IsOptional() newMatch?: boolean;
  @IsBoolean() @IsOptional() newMessage?: boolean;
  @IsBoolean() @IsOptional() superLikeReceived?: boolean;
  @IsBoolean() @IsOptional() likedYou?: boolean;
  @IsBoolean() @IsOptional() boostActive?: boolean;
  @IsBoolean() @IsOptional() dailyRecap?: boolean;
  @IsBoolean() @IsOptional() reEngagement?: boolean;
  @IsBoolean() @IsOptional() muteAll?: boolean;
  @IsBoolean() @IsOptional() quietHoursEnabled?: boolean;
  @IsNumber() @Min(0) @Max(23) @IsOptional() quietHoursStart?: number;
  @IsNumber() @Min(0) @Max(23) @IsOptional() quietHoursEnd?: number;
}

@Controller('notifications/preferences')
@UseGuards(JwtAuthGuard)
export class NotificationPreferencesController {
  constructor(private readonly prefsService: NotificationPreferencesService) {}

  @Get()
  async getPrefs(@CurrentUser('_id') userId: string) {
    const prefs = await this.prefsService.getOrCreate(userId);
    return { success: true, data: prefs };
  }

  @Patch()
  async updatePrefs(@CurrentUser('_id') userId: string, @Body() dto: UpdatePrefsDto) {
    const prefs = await this.prefsService.update(userId, dto);
    return { success: true, data: prefs };
  }
}
