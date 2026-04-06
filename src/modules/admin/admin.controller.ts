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
} from '@nestjs/common';
import { Request } from 'express';
import { AdminService } from './admin.service';
import { JwtAuthGuard } from '../../guards/jwt-auth.guard';
import { AdminGuard } from './admin.guard';

@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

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
    @Body('reason') reason: string,
    @Body('permanent') permanent: boolean,
    @Req() req: Request,
  ) {
    const adminId = (req.user as any)._id;
    return this.adminService.banUser(userId, reason, adminId, permanent ?? false);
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
    @Body('action') action: 'accept' | 'dismiss' | 'escalate',
    @Body('note') note: string,
    @Req() req: Request,
  ) {
    const adminId = (req.user as any)._id;
    return this.adminService.triageReport(reportId, action, note, adminId);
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
  moderatePhoto(
    @Body('userId') userId: string,
    @Body('storagePath') storagePath: string,
    @Body('action') action: 'approve' | 'reject',
    @Body('reason') reason?: string,
  ) {
    return this.adminService.moderatePhoto(userId, storagePath, action, reason);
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
  createBroadcast(
    @Body()
    body: {
      title: string;
      body: string;
      ctaLabel?: string;
      ctaUrl?: string;
      type: string;
      expiresAt?: Date;
    },
    @Req() req: Request,
  ) {
    const adminId = (req.user as any)._id;
    return this.adminService.createBroadcast(body, adminId);
  }
}
