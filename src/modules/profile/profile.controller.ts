import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  ParseFilePipe,
  MaxFileSizeValidator,
  FileTypeValidator,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ProfileService } from './profile.service';
import {
  CreateProfileDto,
  UpdateProfileDto,
  UpdateLocationDto,
  ReorderPhotosDto,
} from './dto/profile.dto';
import { JwtAuthGuard } from '../../guards/jwt-auth.guard';
import { CurrentUser } from '../../decorators/public.decorator';

@Controller('profile')
@UseGuards(JwtAuthGuard)
export class ProfileController {
  constructor(private readonly profileService: ProfileService) {}

  @Get('me')
  async getMyProfile(@CurrentUser('_id') userId: string) {
    const profile = await this.profileService.getMyProfile(userId);
    return { success: true, data: profile };
  }

  @Post('setup')
  async setupProfile(
    @CurrentUser('_id') userId: string,
    @Body() dto: CreateProfileDto,
  ) {
    const profile = await this.profileService.createOrUpdateProfile(userId, dto);
    return { success: true, data: profile };
  }

  @Patch()
  async updateProfile(
    @CurrentUser('_id') userId: string,
    @Body() dto: UpdateProfileDto,
  ) {
    const profile = await this.profileService.updateProfile(userId, dto);
    return { success: true, data: profile };
  }

  @Patch('location')
  @HttpCode(HttpStatus.NO_CONTENT)
  async updateLocation(
    @CurrentUser('_id') userId: string,
    @Body() dto: UpdateLocationDto,
  ) {
    await this.profileService.updateLocation(userId, dto);
  }

  @Post('photos')
  @UseInterceptors(FileInterceptor('photo'))
  async uploadPhoto(
    @CurrentUser('_id') userId: string,
    @UploadedFile(
      new ParseFilePipe({
        validators: [
          new MaxFileSizeValidator({ maxSize: 10 * 1024 * 1024 }), // 10MB
          new FileTypeValidator({ fileType: /^image\/(jpe?g|png|webp)$/ }),
        ],
      }),
    )
    file: Express.Multer.File,
  ) {
    const result = await this.profileService.uploadPhoto(userId, file);
    return { success: true, data: result };
  }

  @Delete('photos/:storagePath')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deletePhoto(
    @CurrentUser('_id') userId: string,
    @Param('storagePath') storagePath: string,
  ) {
    await this.profileService.deletePhoto(userId, decodeURIComponent(storagePath));
  }

  @Patch('photos/reorder')
  async reorderPhotos(
    @CurrentUser('_id') userId: string,
    @Body() dto: ReorderPhotosDto,
  ) {
    const profile = await this.profileService.reorderPhotos(userId, dto);
    return { success: true, data: profile };
  }

  @Post('onboarding/complete')
  @HttpCode(HttpStatus.NO_CONTENT)
  async completeOnboarding(@CurrentUser('_id') userId: string) {
    await this.profileService.completeOnboarding(userId);
  }

  @Get(':userId')
  async getProfile(
    @CurrentUser('_id') viewerId: string,
    @Param('userId') userId: string,
  ) {
    const profile = await this.profileService.getProfileByUserId(viewerId, userId);
    return { success: true, data: profile };
  }
}
