import { Controller, Get } from '@nestjs/common';
import { AdminService } from './admin.service';
import { Public } from '../../decorators/public.decorator';

@Controller('broadcasts')
export class BroadcastsPublicController {
  constructor(private readonly adminService: AdminService) {}

  /**
   * GET /broadcasts/active
   * Public endpoint consumed by the mobile app to display in-app banners.
   */
  @Public()
  @Get('active')
  async getActiveBroadcasts() {
    const broadcasts = await this.adminService.getActiveBroadcasts();
    return { success: true, data: broadcasts };
  }
}
