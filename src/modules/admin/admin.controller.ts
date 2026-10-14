import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Query,
  Req,
  UseGuards,
  ParseIntPipe,
  DefaultValuePipe,
  ParseEnumPipe,
} from '@nestjs/common';
import { Request } from 'express';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { AdminService } from './admin.service';
import { JwtAuthGuard } from '../../guards/jwt-auth.guard';
import { AdminGuard } from './admin.guard';
import { BroadcastType } from './schemas/broadcast.schema';
import { SubscriptionTier } from '../subscription/schemas/subscription.schema';
import { SubscriptionService } from '../subscription/subscription.service';
import { VerificationService } from '../verification/verification.service';
import { VerificationType } from '../verification/schemas/verification.schema';

class BanDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;

  @IsBoolean()
  @IsOptional()
  permanent?: boolean;
}

class TriageDto {
  @IsIn(['accept', 'dismiss', 'escalate'])
  action: 'accept' | 'dismiss' | 'escalate';

  @IsString()
  @IsOptional()
  @MaxLength(500)
  note?: string;
}

class ModeratePhotoDto {
  @IsMongoId()
  userId: string;

  @IsString()
  @IsNotEmpty()
  storagePath: string;

  @IsIn(['approve', 'reject'])
  action: 'approve' | 'reject';

  @IsString()
  @IsOptional()
  @MaxLength(300)
  reason?: string;
}

class CreateBroadcastDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  title: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  body: string;

  @IsEnum(BroadcastType)
  type: BroadcastType;

  @IsString()
  @IsOptional()
  @MaxLength(40)
  ctaLabel?: string;

  @IsUrl({ protocols: ['https'], require_protocol: true })
  @IsOptional()
  ctaUrl?: string;

  @IsDateString()
  @IsOptional()
  expiresAt?: string;
}

class GrantSubscriptionDto {
  @IsEnum(SubscriptionTier)
  tier: SubscriptionTier;

  @IsInt()
  @Min(1)
  @Max(365)
  durationDays: number;
}

class RejectVerificationDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  reason: string;
}

@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin')
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly subscriptionService: SubscriptionService,
    private readonly verificationService: VerificationService,
  ) {}

  // ─── Dashboard ────────────────────────────────────────────────────────────

  @Get('metrics')
  getDashboardMetrics() {
    return this.adminService.getDashboardMetrics();
  }

  // ─── Users ────────────────────────────────────────────────────────────────

  @Get('users')
  searchUsers(
    @Query('q') q: string = '',
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    return this.adminService.searchUsers(q, page, limit);
  }

  @Get('users/:userId')
  getUserDetail(@Param('userId') userId: string) {
    return this.adminService.getUserDetail(userId);
  }

  @Post('users/:userId/ban')
  banUser(
    @Param('userId') userId: string,
    @Body() dto: BanDto,
    @Req() req: Request,
  ) {
    const adminId = (req.user as any)._id;
    return this.adminService.banUser(userId, dto.reason, adminId, dto.permanent ?? false);
  }

  @Post('users/:userId/shadow-ban')
  shadowBanUser(@Param('userId') userId: string, @Req() req: Request) {
    const adminId = (req.user as any)._id;
    return this.adminService.shadowBanUser(userId, adminId);
  }

  @Post('users/:userId/unban')
  unbanUser(@Param('userId') userId: string) {
    return this.adminService.unbanUser(userId);
  }

  @Post('users/:userId/subscription')
  async grantSubscription(@Param('userId') userId: string, @Body() dto: GrantSubscriptionDto) {
    const sub = await this.subscriptionService.grantSubscription(userId, dto.tier, dto.durationDays);
    return { tier: sub.tier, expiresAt: sub.expiresAt ?? null };
  }

  // ─── Reports ──────────────────────────────────────────────────────────────

  @Get('reports')
  getReportQueue(
    @Query('status') status: string = 'pending',
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    return this.adminService.getReportQueue(status, page, limit);
  }

  @Post('reports/:reportId/triage')
  triageReport(
    @Param('reportId') reportId: string,
    @Body() dto: TriageDto,
    @Req() req: Request,
  ) {
    const adminId = (req.user as any)._id;
    return this.adminService.triageReport(reportId, dto.action, dto.note, adminId);
  }

  // ─── Photo Moderation ─────────────────────────────────────────────────────

  @Get('photos')
  getPhotoModerationQueue(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    return this.adminService.getPhotoModerationQueue(page, limit);
  }

  @Post('photos/moderate')
  moderatePhoto(@Body() dto: ModeratePhotoDto) {
    return this.adminService.moderatePhoto(dto.userId, dto.storagePath, dto.action, dto.reason);
  }

  // ─── Verifications (liveness selfies / ID documents) ─────────────────────

  @Get('verifications')
  listVerifications(
    @Query('status') status: string = 'pending',
    @Query('type', new ParseEnumPipe(VerificationType, { optional: true })) type: VerificationType | undefined,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    return this.verificationService.listForReview(status, type, page, limit);
  }

  @Post('verifications/:userId/:type/approve')
  async approveVerification(
    @Param('userId') userId: string,
    @Param('type', new ParseEnumPipe(VerificationType)) type: VerificationType,
  ) {
    await this.verificationService.approve(userId, type);
    return { success: true };
  }

  @Post('verifications/:userId/:type/reject')
  async rejectVerification(
    @Param('userId') userId: string,
    @Param('type', new ParseEnumPipe(VerificationType)) type: VerificationType,
    @Body() dto: RejectVerificationDto,
  ) {
    await this.verificationService.reject(userId, type, dto.reason);
    return { success: true };
  }

  // ─── Subscriptions ────────────────────────────────────────────────────────

  @Get('subscriptions')
  getSubscriptionStats() {
    return this.adminService.getSubscriptionStats();
  }

  // ─── Broadcasts ───────────────────────────────────────────────────────────

  @Get('broadcasts')
  listBroadcasts(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    return this.adminService.listBroadcasts(page, limit);
  }

  @Post('broadcasts')
  createBroadcast(@Body() dto: CreateBroadcastDto, @Req() req: Request) {
    const adminId = (req.user as any)._id;
    return this.adminService.createBroadcast(
      { ...dto, expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : undefined },
      adminId,
    );
  }
}
