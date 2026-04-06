import {
  Controller, Get, Post, Delete, Body, Param, UseGuards, BadRequestException,
} from '@nestjs/common';
import { VerificationService } from './verification.service';
import { JwtAuthGuard } from '../../guards/jwt-auth.guard';
import { CurrentUser } from '../../decorators/public.decorator';
import { IsString, IsOptional, IsNumber, Min, Max } from 'class-validator';

class LivenessDto {
  @IsString()
  selfieUrl: string;
}

class IDVerificationDto {
  @IsString()
  idDocumentUrl: string;

  @IsString()
  idType: string; // 'passport' | 'drivers_license' | 'national_id'
}

class EmergencyShareDto {
  @IsString()
  @IsOptional()
  dateVenueName?: string;

  @IsString()
  @IsOptional()
  dateVenueAddress?: string;

  @IsString()
  @IsOptional()
  matchPersonName?: string;

  @IsNumber()
  @IsOptional()
  @Min(1)
  @Max(24)
  durationHours?: number;
}

class UpdateLocationDto {
  @IsNumber()
  lat: number;

  @IsNumber()
  lng: number;

  @IsString()
  @IsOptional()
  address?: string;
}

@Controller('verification')
@UseGuards(JwtAuthGuard)
export class VerificationController {
  constructor(private readonly verificationService: VerificationService) {}

  @Get('status')
  async getStatus(@CurrentUser('_id') userId: string) {
    const status = await this.verificationService.getVerificationStatus(userId);
    return { success: true, data: status };
  }

  @Post('liveness')
  async submitLiveness(@CurrentUser('_id') userId: string, @Body() dto: LivenessDto) {
    try {
      const result = await this.verificationService.submitLivenessCheck(userId, dto.selfieUrl);
      return { success: true, data: result };
    } catch (err) {
      throw new BadRequestException(err.message);
    }
  }

  @Post('id')
  async submitID(@CurrentUser('_id') userId: string, @Body() dto: IDVerificationDto) {
    try {
      const result = await this.verificationService.submitIDVerification(userId, dto.idDocumentUrl, dto.idType);
      return { success: true, data: result };
    } catch (err) {
      throw new BadRequestException(err.message);
    }
  }

  // Emergency Share
  @Post('emergency-share')
  async createShare(@CurrentUser('_id') userId: string, @Body() dto: EmergencyShareDto) {
    try {
      const result = await this.verificationService.createEmergencyShare(userId, dto);
      return { success: true, data: result };
    } catch (err) {
      throw new BadRequestException(err.message);
    }
  }

  @Get('emergency-share/active')
  async getActiveShare(@CurrentUser('_id') userId: string) {
    const share = await this.verificationService.getActiveEmergencyShare(userId);
    return { success: true, data: share };
  }

  @Post('emergency-share/location')
  async updateLocation(@CurrentUser('_id') userId: string, @Body() dto: UpdateLocationDto) {
    await this.verificationService.updateEmergencyLocation(userId, dto.lat, dto.lng, dto.address);
    return { success: true };
  }

  @Delete('emergency-share')
  async deactivateShare(@CurrentUser('_id') userId: string) {
    await this.verificationService.deactivateEmergencyShare(userId);
    return { success: true };
  }

  // Public endpoint — no auth guard
  @Get('emergency-share/view/:token')
  async viewShare(@Param('token') token: string) {
    try {
      const share = await this.verificationService.getEmergencyShare(token);
      return { success: true, data: share };
    } catch (err) {
      throw new BadRequestException('Share not found or expired');
    }
  }
}
