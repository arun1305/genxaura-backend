import {
  Controller,
  Get,
  Post,
  Body,
  UseGuards,
  BadRequestException,
  Delete,
  Param,
} from '@nestjs/common';
import {
  SubscriptionService,
  SUPER_LIKE_PACKS,
  ROSE_PACKS,
  BOOST_PRICE_CENTS,
  SPOTLIGHT_PRICE_CENTS,
} from './subscription.service';
import { SubscriptionTier } from './schemas/subscription.schema';
import { JwtAuthGuard } from '../../guards/jwt-auth.guard';
import { CurrentUser } from '../../decorators/public.decorator';
import { IsEnum, IsNumber, IsOptional, IsString, Min, IsBoolean } from 'class-validator';

class ActivateDto {
  @IsEnum(SubscriptionTier)
  tier: SubscriptionTier;

  @IsNumber()
  @Min(1)
  durationDays: number;

  @IsString()
  @IsOptional()
  transactionId?: string;
}

class PassportDto {
  @IsNumber()
  lat: number;

  @IsNumber()
  lng: number;

  @IsString()
  @IsOptional()
  city?: string;

  @IsString()
  @IsOptional()
  country?: string;
}

class IncognitoDto {
  @IsBoolean()
  enabled: boolean;
}

class PurchasePackDto {
  @IsNumber()
  @Min(0)
  packIndex: number;

  @IsString()
  @IsOptional()
  transactionId?: string;
}

class SendRoseDto {
  @IsString()
  toUserId: string;

  @IsString()
  @IsOptional()
  message?: string;
}

class PurchaseWithTransactionDto {
  @IsString()
  @IsOptional()
  transactionId?: string;
}

@Controller('subscription')
@UseGuards(JwtAuthGuard)
export class SubscriptionController {
  constructor(private readonly subscriptionService: SubscriptionService) {}

  @Get('status')
  async getStatus(@CurrentUser('_id') userId: string) {
    const status = await this.subscriptionService.getStatus(userId);
    return { success: true, data: status };
  }

  // In production this would validate an Apple/Google IAP receipt.
  // For now it allows manual activation (useful for testing / admin grant).
  @Post('activate')
  async activate(@CurrentUser('_id') userId: string, @Body() dto: ActivateDto) {
    const sub = await this.subscriptionService.activateSubscription(
      userId, dto.tier, dto.durationDays, dto.transactionId,
    );
    return { success: true, data: { tier: sub.tier, expiresAt: sub.expiresAt } };
  }

  @Post('boost')
  async activateBoost(@CurrentUser('_id') userId: string) {
    try {
      const result = await this.subscriptionService.activateBoost(userId);
      return { success: true, data: result };
    } catch (err) {
      throw new BadRequestException(err.message);
    }
  }

  @Post('passport')
  async setPassport(@CurrentUser('_id') userId: string, @Body() dto: PassportDto) {
    try {
      await this.subscriptionService.setPassportLocation(userId, dto);
      return { success: true };
    } catch (err) {
      throw new BadRequestException(err.message);
    }
  }

  @Delete('passport')
  async clearPassport(@CurrentUser('_id') userId: string) {
    await this.subscriptionService.setPassportLocation(userId, null);
    return { success: true };
  }

  @Post('incognito')
  async setIncognito(@CurrentUser('_id') userId: string, @Body() dto: IncognitoDto) {
    try {
      await this.subscriptionService.setIncognitoMode(userId, dto.enabled);
      return { success: true };
    } catch (err) {
      throw new BadRequestException(err.message);
    }
  }

  // ── Shop catalog ─────────────────────────────────────────────────────

  @Get('shop')
  getShop() {
    return {
      success: true,
      data: {
        superLikePacks: SUPER_LIKE_PACKS,
        rosePacks: ROSE_PACKS,
        boostPriceCents: BOOST_PRICE_CENTS,
        spotlightPriceCents: SPOTLIGHT_PRICE_CENTS,
      },
    };
  }

  // ── Super Like packs ─────────────────────────────────────────────────

  @Post('purchase/super-likes')
  async buySuperLikes(@CurrentUser('_id') userId: string, @Body() dto: PurchasePackDto) {
    try {
      const result = await this.subscriptionService.purchaseSuperLikePack(userId, dto.packIndex, dto.transactionId);
      return { success: true, data: result };
    } catch (err) {
      throw new BadRequestException(err.message);
    }
  }

  // ── Rose packs ───────────────────────────────────────────────────────

  @Post('purchase/roses')
  async buyRoses(@CurrentUser('_id') userId: string, @Body() dto: PurchasePackDto) {
    try {
      const result = await this.subscriptionService.purchaseRosePack(userId, dto.packIndex, dto.transactionId);
      return { success: true, data: result };
    } catch (err) {
      throw new BadRequestException(err.message);
    }
  }

  @Post('roses/send')
  async sendRose(@CurrentUser('_id') userId: string, @Body() dto: SendRoseDto) {
    try {
      await this.subscriptionService.sendRose(userId, dto.toUserId, dto.message);
      return { success: true };
    } catch (err) {
      throw new BadRequestException(err.message);
    }
  }

  @Get('roses/received')
  async getReceivedRoses(@CurrentUser('_id') userId: string) {
    const roses = await this.subscriptionService.getReceivedRoses(userId);
    return { success: true, data: roses };
  }

  @Post('roses/seen/:fromUserId')
  async markRoseSeen(
    @CurrentUser('_id') userId: string,
    @Param('fromUserId') fromUserId: string,
  ) {
    await this.subscriptionService.markRoseSeen(userId, fromUserId);
    return { success: true };
  }

  // ── Extra Boost (purchase) ────────────────────────────────────────────

  @Post('purchase/boost')
  async buyBoost(@CurrentUser('_id') userId: string, @Body() dto: PurchaseWithTransactionDto) {
    try {
      const result = await this.subscriptionService.purchaseBoost(userId, dto.transactionId);
      return { success: true, data: result };
    } catch (err) {
      throw new BadRequestException(err.message);
    }
  }

  // ── Spotlight ─────────────────────────────────────────────────────────

  @Post('purchase/spotlight')
  async buySpotlight(@CurrentUser('_id') userId: string, @Body() dto: PurchaseWithTransactionDto) {
    try {
      const result = await this.subscriptionService.purchaseSpotlight(userId, dto.transactionId);
      return { success: true, data: result };
    } catch (err) {
      throw new BadRequestException(err.message);
    }
  }
}
