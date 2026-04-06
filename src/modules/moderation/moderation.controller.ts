import {
  Controller, Get, Post, Patch, Body, Param, Query, UseGuards, BadRequestException,
} from '@nestjs/common';
import { ModerationService } from './moderation.service';
import { ReportCategory, ReportStatus } from './schemas/report.schema';
import { JwtAuthGuard } from '../../guards/jwt-auth.guard';
import { CurrentUser } from '../../decorators/public.decorator';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';

class SubmitReportDto {
  @IsString()
  reportedUserId: string;

  @IsEnum(ReportCategory)
  category: ReportCategory;

  @IsString()
  @IsOptional()
  @MaxLength(1000)
  details?: string;

  @IsString()
  @IsOptional()
  messageId?: string;

  @IsString()
  @IsOptional()
  matchId?: string;
}

class MarkBotheredDto {
  @IsString()
  messageId: string;
}

@Controller('moderation')
@UseGuards(JwtAuthGuard)
export class ModerationController {
  constructor(private readonly moderationService: ModerationService) {}

  @Post('report')
  async submitReport(@CurrentUser('_id') userId: string, @Body() dto: SubmitReportDto) {
    const report = await this.moderationService.submitReport(
      userId,
      dto.reportedUserId,
      dto.category,
      dto.details,
      dto.messageId,
      dto.matchId,
    );
    return { success: true, data: { reportId: report._id } };
  }

  @Post('message-bothered')
  async markBothered(@CurrentUser('_id') userId: string, @Body() dto: MarkBotheredDto) {
    await this.moderationService.markRecipientBothered(dto.messageId, userId);
    return { success: true };
  }

  @Get('history')
  async getMyHistory(@CurrentUser('_id') userId: string) {
    const history = await this.moderationService.getUserModerationHistory(userId);
    return { success: true, data: history };
  }

  @Get('gdpr/export')
  async exportData(@CurrentUser('_id') userId: string) {
    const data = await this.moderationService.exportUserData(userId);
    return { success: true, data };
  }

  // Admin endpoints (in production, add Admin guard)
  @Get('admin/queue')
  async getQueue(@Query('limit') limit = 50, @Query('offset') offset = 0) {
    const reports = await this.moderationService.getPendingReports(+limit, +offset);
    return { success: true, data: reports };
  }

  @Patch('admin/report/:reportId')
  async resolveReport(
    @Param('reportId') reportId: string,
    @Body('status') status: ReportStatus,
    @Body('note') note: string,
  ) {
    await this.moderationService.resolveReport(reportId, status, note);
    return { success: true };
  }

  @Post('admin/strike/:userId')
  async issueStrike(
    @Param('userId') userId: string,
    @Body('reason') reason: string,
  ) {
    await this.moderationService.issueStrike(userId, reason);
    return { success: true };
  }

  @Post('admin/ban/:userId')
  async banUser(
    @Param('userId') userId: string,
    @Body('reason') reason: string,
    @Body('expiresAt') expiresAt?: string,
  ) {
    await this.moderationService.banUser(userId, reason, expiresAt ? new Date(expiresAt) : undefined);
    return { success: true };
  }
}
