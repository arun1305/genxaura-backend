import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SwipeController } from './swipe.controller';
import { SwipeService } from './swipe.service';
import { Swipe, SwipeSchema } from './schemas/swipe.schema';
import { Match, MatchSchema } from '../match/schemas/match.schema';
import { NotificationModule } from '../notification/notification.module';
import { SubscriptionModule } from '../subscription/subscription.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Swipe.name, schema: SwipeSchema },
      { name: Match.name, schema: MatchSchema },
    ]),
    NotificationModule,
    SubscriptionModule,
  ],
  controllers: [SwipeController],
  providers: [SwipeService],
  exports: [SwipeService],
})
export class SwipeModule {}
