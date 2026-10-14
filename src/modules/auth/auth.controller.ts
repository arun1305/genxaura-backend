import {
  Controller,
  Post,
  Body,
  UseGuards,
  HttpCode,
  HttpStatus,
  Patch,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import {
  PhoneLoginDto,
  GoogleLoginDto,
  AppleLoginDto,
  RefreshTokenDto,
  EmailLoginDto,
  RegisterEmailDto,
  UpdateFcmTokenDto,
} from './dto/auth.dto';
import { Public } from '../../decorators/public.decorator';
import { CurrentUser } from '../../decorators/public.decorator';
import { JwtAuthGuard } from '../../guards/jwt-auth.guard';

// Credential endpoints get a much tighter limit than the global one (brute-force protection).
const AUTH_THROTTLE = {
  default: { limit: () => Number(process.env.AUTH_RATE_LIMIT_PER_MIN) || 10, ttl: 60_000 },
};

@Controller('auth')
@Throttle(AUTH_THROTTLE)
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('phone')
  @HttpCode(HttpStatus.OK)
  async loginWithPhone(@Body() dto: PhoneLoginDto) {
    const result = await this.authService.loginWithPhone(dto);
    return {
      success: true,
      data: result,
      message: result.isNew ? 'Account created' : 'Login successful',
    };
  }

  @Public()
  @Post('google')
  @HttpCode(HttpStatus.OK)
  async loginWithGoogle(@Body() dto: GoogleLoginDto) {
    const result = await this.authService.loginWithGoogle(dto);
    return { success: true, data: result };
  }

  @Public()
  @Post('apple')
  @HttpCode(HttpStatus.OK)
  async loginWithApple(@Body() dto: AppleLoginDto) {
    const result = await this.authService.loginWithApple(dto);
    return { success: true, data: result };
  }

  @Public()
  @Post('register')
  async register(@Body() dto: RegisterEmailDto) {
    const result = await this.authService.register(dto);
    return { success: true, data: result };
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async loginWithEmail(@Body() dto: EmailLoginDto) {
    const result = await this.authService.loginWithEmail(dto);
    return { success: true, data: result };
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(@Body() dto: RefreshTokenDto) {
    const result = await this.authService.refreshTokens(dto);
    return { success: true, data: result };
  }

  @UseGuards(JwtAuthGuard)
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(@CurrentUser('_id') userId: string) {
    await this.authService.logout(userId);
    return { success: true, message: 'Logged out' };
  }

  @UseGuards(JwtAuthGuard)
  @Patch('fcm-token')
  async updateFcmToken(
    @CurrentUser('_id') userId: string,
    @Body() dto: UpdateFcmTokenDto,
  ) {
    await this.authService.updateFcmToken(userId, dto.fcmToken);
    return { success: true, message: 'FCM token updated' };
  }
}
