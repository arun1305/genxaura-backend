import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ModerationController } from './moderation.controller';
import { ModerationService } from './moderation.service';
import { Report, ReportSchema } from './schemas/report.schema';
import { ModerationAction, ModerationActionSchema } from './schemas/moderation-action.schema';
import { TextFlag, TextFlagSchema } from './schemas/text-flag.schema';
import { User, UserSchema } from '../user/schemas/user.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Report.name, schema: ReportSchema },
      { name: ModerationAction.name, schema: ModerationActionSchema },
      { name: TextFlag.name, schema: TextFlagSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [ModerationController],
  providers: [ModerationService],
  exports: [ModerationService],
})
export class ModerationModule {}
