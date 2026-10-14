import {
  Controller,
  Get,
  Post,
  Body,
  UseGuards,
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
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PurchasePlatform } from './purchase-verification.service';

/** Proof of payment from the App Store / Google Play — required for every purchase. */
class PurchaseProofDto {
  @IsIn(['ios', 'android'])
  platform: PurchasePlatform;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100_000)
  receipt: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  transactionId: string;
}

class ActivateDto extends PurchaseProofDto {
  @IsIn([SubscriptionTier.GOLD, SubscriptionTier.PLATINUM])
  tier: SubscriptionTier;

  @IsInt()
  @Min(1)
  @Max(365)
  durationDays: number;
}

class PassportDto {
  @IsLatitude()
  lat: number;

  @IsLongitude()
  lng: number;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  city?: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  country?: string;
}

class IncognitoDto {
  @IsBoolean()
  enabled: boolean;
}

class PurchasePackDto extends PurchaseProofDto {
  @IsInt()
  @Min(0)
  packIndex: number;
}

class SendRoseDto {
  @IsMongoId()
  toUserId: string;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  message?: string;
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

  // Grants a plan only after the store receipt is verified (see PurchaseVerificationService).
  // Admin comps go through POST /admin/users/:userId/subscription.
  @Post('activate')
  async activate(@CurrentUser('_id') userId: string, @Body() dto: ActivateDto) {
    const sub = await this.subscriptionService.activateSubscription(userId, dto.tier, dto.durationDays, dto);
    return { success: true, data: { tier: sub.tier, expiresAt: sub.expiresAt } };
  }

  @Post('boost')
  async activateBoost(@CurrentUser('_id') userId: string) {
    const result = await this.subscriptionService.activateBoost(userId);
    return { success: true, data: result };
  }

  @Post('passport')
  async setPassport(@CurrentUser('_id') userId: string, @Body() dto: PassportDto) {
    await this.subscriptionService.setPassportLocation(userId, dto);
    return { success: true };
  }

  @Delete('passport')
  async clearPassport(@CurrentUser('_id') userId: string) {
    await this.subscriptionService.setPassportLocation(userId, null);
    return { success: true };
  }

  @Post('incognito')
  async setIncognito(@CurrentUser('_id') userId: string, @Body() dto: IncognitoDto) {
    await this.subscriptionService.setIncognitoMode(userId, dto.enabled);
    return { success: true };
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

  // ── Purchases (receipt required) ─────────────────────────────────────

  @Post('purchase/super-likes')
  async buySuperLikes(@CurrentUser('_id') userId: string, @Body() dto: PurchasePackDto) {
    const result = await this.subscriptionService.purchaseSuperLikePack(userId, dto.packIndex, dto);
    return { success: true, data: result };
  }

  @Post('purchase/roses')
  async buyRoses(@CurrentUser('_id') userId: string, @Body() dto: PurchasePackDto) {
    const result = await this.subscriptionService.purchaseRosePack(userId, dto.packIndex, dto);
    return { success: true, data: result };
  }

  @Post('purchase/boost')
  async buyBoost(@CurrentUser('_id') userId: string, @Body() dto: PurchaseProofDto) {
    const result = await this.subscriptionService.purchaseBoost(userId, dto);
    return { success: true, data: result };
  }

  @Post('purchase/spotlight')
  async buySpotlight(@CurrentUser('_id') userId: string, @Body() dto: PurchaseProofDto) {
    const result = await this.subscriptionService.purchaseSpotlight(userId, dto);
    return { success: true, data: result };
  }

  // ── Roses ────────────────────────────────────────────────────────────

  @Post('roses/send')
  async sendRose(@CurrentUser('_id') userId: string, @Body() dto: SendRoseDto) {
    await this.subscriptionService.sendRose(userId, dto.toUserId, dto.message);
    return { success: true };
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
}
