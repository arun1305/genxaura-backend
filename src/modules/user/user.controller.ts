import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { UserService } from './user.service';
import { JwtAuthGuard } from '../../guards/jwt-auth.guard';
import { CurrentUser } from '../../decorators/public.decorator';
import { IsString, IsNotEmpty, MaxLength } from 'class-validator';

class BlockReportDto {
  @IsString()
  @IsNotEmpty()
  targetId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}

@Controller('users')
@UseGuards(JwtAuthGuard)
export class UserController {
  constructor(private readonly userService: UserService) {}

  @Get('discover')
  async discover(
    @CurrentUser('_id') userId: string,
    @Query('page') page = 1,
    @Query('limit') limit = 20,
  ) {
    const result = await this.userService.discoverUsers(userId, +page, +limit);
    return { success: true, data: result };
  }

  @Get('blocked')
  async getBlocked(@CurrentUser('_id') userId: string) {
    const profiles = await this.userService.getBlockedUsers(userId);
    return { success: true, data: profiles };
  }

  @Get('liked-me')
  async getLikedMe(@CurrentUser('_id') userId: string) {
    const profiles = await this.userService.getWhoLikedMe(userId);
    return { success: true, data: profiles };
  }

  @Post('block/:targetId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async block(
    @CurrentUser('_id') userId: string,
    @Param('targetId') targetId: string,
  ) {
    await this.userService.blockUser(userId, targetId);
  }

  @Post('report/:targetId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async report(
    @CurrentUser('_id') userId: string,
    @Param('targetId') targetId: string,
    @Body('reason') reason: string,
  ) {
    await this.userService.reportUser(userId, targetId, reason);
  }

  @Delete('block/:targetId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async unblock(
    @CurrentUser('_id') userId: string,
    @Param('targetId') targetId: string,
  ) {
    await this.userService.unblockUser(userId, targetId);
  }

  @Delete('account')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteAccount(@CurrentUser('_id') userId: string) {
    await this.userService.deleteAccount(userId);
  }
}
