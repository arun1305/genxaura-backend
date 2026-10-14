import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AdminController } from './admin.controller';
import { BroadcastsPublicController } from './broadcasts-public.controller';
import { AdminService } from './admin.service';
import { AdminGuard } from './admin.guard';
import { User, UserSchema } from '../user/schemas/user.schema';
import { Profile, ProfileSchema } from '../profile/schemas/profile.schema';
import { Report, ReportSchema } from '../moderation/schemas/report.schema';
import { Subscription, SubscriptionSchema } from '../subscription/schemas/subscription.schema';
import { Swipe, SwipeSchema } from '../swipe/schemas/swipe.schema';
import { Match, MatchSchema } from '../match/schemas/match.schema';
import { Message, MessageSchema } from '../chat/schemas/message.schema';
import { Broadcast, BroadcastSchema } from './schemas/broadcast.schema';
import { ModerationModule } from '../moderation/moderation.module';
import { SubscriptionModule } from '../subscription/subscription.module';
import { VerificationModule } from '../verification/verification.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Profile.name, schema: ProfileSchema },
      { name: Report.name, schema: ReportSchema },
      { name: Subscription.name, schema: SubscriptionSchema },
      { name: Swipe.name, schema: SwipeSchema },
      { name: Match.name, schema: MatchSchema },
      { name: Message.name, schema: MessageSchema },
      { name: Broadcast.name, schema: BroadcastSchema },
    ]),
    ModerationModule,
    SubscriptionModule,
    VerificationModule,
  ],
  controllers: [AdminController, BroadcastsPublicController],
  providers: [AdminService, AdminGuard],
  exports: [AdminService],
})
export class AdminModule {}
