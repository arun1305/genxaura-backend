import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UserController } from './user.controller';
import { UserService } from './user.service';
import { User, UserSchema } from './schemas/user.schema';
import { Profile, ProfileSchema } from '../profile/schemas/profile.schema';
import { Swipe, SwipeSchema } from '../swipe/schemas/swipe.schema';
import { Match, MatchSchema } from '../match/schemas/match.schema';
import { Message, MessageSchema } from '../chat/schemas/message.schema';
import { Subscription, SubscriptionSchema } from '../subscription/schemas/subscription.schema';
import { Rose, RoseSchema } from '../subscription/schemas/rose.schema';
import { Verification, VerificationSchema } from '../verification/schemas/verification.schema';
import { EmergencyShare, EmergencyShareSchema } from '../verification/schemas/emergency-share.schema';
import {
  NotificationPreferences,
  NotificationPreferencesSchema,
} from '../notification/schemas/notification-preferences.schema';
import { Report, ReportSchema } from '../moderation/schemas/report.schema';
import { SubscriptionModule } from '../subscription/subscription.module';
import { ModerationModule } from '../moderation/moderation.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Profile.name, schema: ProfileSchema },
      { name: Swipe.name, schema: SwipeSchema },
      // Needed for block (ends matches) and full account deletion
      { name: Match.name, schema: MatchSchema },
      { name: Message.name, schema: MessageSchema },
      { name: Subscription.name, schema: SubscriptionSchema },
      { name: Rose.name, schema: RoseSchema },
      { name: Verification.name, schema: VerificationSchema },
      { name: EmergencyShare.name, schema: EmergencyShareSchema },
      { name: NotificationPreferences.name, schema: NotificationPreferencesSchema },
      { name: Report.name, schema: ReportSchema },
    ]),
    SubscriptionModule,
    ModerationModule,
  ],
  controllers: [UserController],
  providers: [UserService],
  exports: [UserService],
})
export class UserModule {}
