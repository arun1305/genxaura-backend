import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ScheduleModule } from '@nestjs/schedule';
import { NotificationService } from './notification.service';
import { NotificationPreferencesService } from './notification-preferences.service';
import { NotificationPreferencesController } from './notification-preferences.controller';
import { NotificationSchedulerService } from './notification-scheduler.service';
import { NotificationPreferences, NotificationPreferencesSchema } from './schemas/notification-preferences.schema';
import { User, UserSchema } from '../user/schemas/user.schema';
import { Profile, ProfileSchema } from '../profile/schemas/profile.schema';
import { Match, MatchSchema } from '../match/schemas/match.schema';
import { Message, MessageSchema } from '../chat/schemas/message.schema';
import { Subscription, SubscriptionSchema } from '../subscription/schemas/subscription.schema';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    MongooseModule.forFeature([
      { name: NotificationPreferences.name, schema: NotificationPreferencesSchema },
      { name: User.name, schema: UserSchema },
      { name: Profile.name, schema: ProfileSchema },
      { name: Match.name, schema: MatchSchema },
      { name: Message.name, schema: MessageSchema },
      { name: Subscription.name, schema: SubscriptionSchema },
    ]),
  ],
  controllers: [NotificationPreferencesController],
  providers: [
    NotificationService,
    NotificationPreferencesService,
    NotificationSchedulerService,
  ],
  exports: [NotificationService, NotificationPreferencesService],
})
export class NotificationModule {}
