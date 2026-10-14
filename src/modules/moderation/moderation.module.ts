import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ModerationController } from './moderation.controller';
import { ModerationService } from './moderation.service';
import { Report, ReportSchema } from './schemas/report.schema';
import { ModerationAction, ModerationActionSchema } from './schemas/moderation-action.schema';
import { TextFlag, TextFlagSchema } from './schemas/text-flag.schema';
import { User, UserSchema } from '../user/schemas/user.schema';
import { Profile, ProfileSchema } from '../profile/schemas/profile.schema';
import { Match, MatchSchema } from '../match/schemas/match.schema';
import { Message, MessageSchema } from '../chat/schemas/message.schema';
import { Swipe, SwipeSchema } from '../swipe/schemas/swipe.schema';
import { Subscription, SubscriptionSchema } from '../subscription/schemas/subscription.schema';
import { Purchase, PurchaseSchema } from '../subscription/schemas/purchase.schema';
import { Verification, VerificationSchema } from '../verification/schemas/verification.schema';
import { EmergencyShare, EmergencyShareSchema } from '../verification/schemas/emergency-share.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Report.name, schema: ReportSchema },
      { name: ModerationAction.name, schema: ModerationActionSchema },
      { name: TextFlag.name, schema: TextFlagSchema },
      { name: User.name, schema: UserSchema },
      // Read-only access for the GDPR data export
      { name: Profile.name, schema: ProfileSchema },
      { name: Match.name, schema: MatchSchema },
      { name: Message.name, schema: MessageSchema },
      { name: Swipe.name, schema: SwipeSchema },
      { name: Subscription.name, schema: SubscriptionSchema },
      { name: Purchase.name, schema: PurchaseSchema },
      { name: Verification.name, schema: VerificationSchema },
      { name: EmergencyShare.name, schema: EmergencyShareSchema },
    ]),
  ],
  controllers: [ModerationController],
  providers: [ModerationService],
  exports: [ModerationService],
})
export class ModerationModule {}
