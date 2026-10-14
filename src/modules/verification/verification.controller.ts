import {
  Controller, Get, Post, Delete, Body, Param, UseGuards, UseInterceptors, UploadedFile,
  ParseFilePipe, MaxFileSizeValidator, FileTypeValidator,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { VerificationService, ID_TYPES } from './verification.service';
import { JwtAuthGuard } from '../../guards/jwt-auth.guard';
import { CurrentUser, Public } from '../../decorators/public.decorator';
import { IsString, IsOptional, IsNumber, Min, Max, IsIn, MaxLength, IsLatitude, IsLongitude } from 'class-validator';

const imageFilePipe = () =>
  new ParseFilePipe({
    validators: [
      new MaxFileSizeValidator({ maxSize: 10 * 1024 * 1024 }), // 10MB
      new FileTypeValidator({ fileType: /^image\/(jpe?g|png|webp)$/ }),
    ],
  });

class IDVerificationDto {
  @IsIn(ID_TYPES as unknown as string[])
  idType: string;
}

class EmergencyShareDto {
  @IsString()
  @IsOptional()
  @MaxLength(200)
  dateVenueName?: string;

  @IsString()
  @IsOptional()
  @MaxLength(300)
  dateVenueAddress?: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  matchPersonName?: string;

  @IsNumber()
  @IsOptional()
  @Min(1)
  @Max(24)
  durationHours?: number;
}

class UpdateLocationDto {
  @IsLatitude()
  lat: number;

  @IsLongitude()
  lng: number;

  @IsString()
  @IsOptional()
  @MaxLength(300)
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

  // Multipart: field `selfie`
  @Post('liveness')
  @UseInterceptors(FileInterceptor('selfie'))
  async submitLiveness(
    @CurrentUser('_id') userId: string,
    @UploadedFile(imageFilePipe()) file: Express.Multer.File,
  ) {
    const result = await this.verificationService.submitLivenessCheck(userId, file);
    return { success: true, data: result };
  }

  // Multipart: fields `document` + `idType`
  @Post('id')
  @UseInterceptors(FileInterceptor('document'))
  async submitID(
    @CurrentUser('_id') userId: string,
    @Body() dto: IDVerificationDto,
    @UploadedFile(imageFilePipe()) file: Express.Multer.File,
  ) {
    const result = await this.verificationService.submitIDVerification(userId, file, dto.idType);
    return { success: true, data: result };
  }

  // Emergency Share
  @Post('emergency-share')
  async createShare(@CurrentUser('_id') userId: string, @Body() dto: EmergencyShareDto) {
    const result = await this.verificationService.createEmergencyShare(userId, dto);
    return { success: true, data: result };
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

  // Public: opened by the trusted contact, who has no account
  @Public()
  @Get('emergency-share/view/:token')
  async viewShare(@Param('token') token: string) {
    const share = await this.verificationService.getEmergencyShare(token);
    return { success: true, data: share };
  }
}
