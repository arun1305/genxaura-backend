import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { VerificationController } from './verification.controller';
import { VerificationService } from './verification.service';
import { Verification, VerificationSchema } from './schemas/verification.schema';
import { EmergencyShare, EmergencyShareSchema } from './schemas/emergency-share.schema';
import { User, UserSchema } from '../user/schemas/user.schema';
import { Profile, ProfileSchema } from '../profile/schemas/profile.schema';
import { VisionModule } from '../../common/vision/vision.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Verification.name, schema: VerificationSchema },
      { name: EmergencyShare.name, schema: EmergencyShareSchema },
      { name: User.name, schema: UserSchema },
      { name: Profile.name, schema: ProfileSchema },
    ]),
    VisionModule,
  ],
  controllers: [VerificationController],
  providers: [VerificationService],
  exports: [VerificationService],
})
export class VerificationModule {}
