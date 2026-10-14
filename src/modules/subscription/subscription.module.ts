import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SubscriptionController } from './subscription.controller';
import { SubscriptionService } from './subscription.service';
import { PurchaseVerificationService } from './purchase-verification.service';
import { Subscription, SubscriptionSchema } from './schemas/subscription.schema';
import { Purchase, PurchaseSchema } from './schemas/purchase.schema';
import { Rose, RoseSchema } from './schemas/rose.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Subscription.name, schema: SubscriptionSchema },
      { name: Purchase.name, schema: PurchaseSchema },
      { name: Rose.name, schema: RoseSchema },
    ]),
  ],
  controllers: [SubscriptionController],
  providers: [SubscriptionService, PurchaseVerificationService],
  exports: [SubscriptionService],
})
export class SubscriptionModule {}
