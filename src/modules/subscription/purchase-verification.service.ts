import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type PurchasePlatform = 'ios' | 'android';

export interface PurchaseProof {
  platform: PurchasePlatform;
  receipt: string;
  transactionId: string;
}

/**
 * Verifies an App Store / Google Play purchase before anything is granted.
 *
 * Store verification needs the team's store credentials (App Store Server API key /
 * Google Play service account), so until a verifier is configured every purchase is
 * refused with 402. For local development only, ALLOW_UNVERIFIED_PURCHASES=true accepts
 * any receipt — never set it in production.
 */
@Injectable()
export class PurchaseVerificationService {
  private readonly logger = new Logger(PurchaseVerificationService.name);

  constructor(private readonly configService: ConfigService) {}

  async verify(proof: PurchaseProof): Promise<void> {
    if (!proof?.receipt || !proof?.transactionId) {
      throw this.notVerified();
    }

    if (this.configService.get<string>('ALLOW_UNVERIFIED_PURCHASES') === 'true') {
      this.logger.warn(
        `ALLOW_UNVERIFIED_PURCHASES is on — accepting ${proof.platform} transaction ${proof.transactionId} without store verification`,
      );
      return;
    }

    // TODO: verify with App Store Server API (ios) / Google Play Developer API (android).
    this.logger.error(`No store verifier configured for ${proof.platform}; refusing purchase`);
    throw this.notVerified();
  }

  private notVerified(): HttpException {
    return new HttpException(
      { statusCode: HttpStatus.PAYMENT_REQUIRED, message: 'Purchase could not be verified', error: 'Payment Required' },
      HttpStatus.PAYMENT_REQUIRED,
    );
  }
}
