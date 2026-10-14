import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from '../../modules/user/schemas/user.schema';
import { UserAccessService } from './user-access.service';

@Global()
@Module({
  imports: [MongooseModule.forFeature([{ name: User.name, schema: UserSchema }])],
  providers: [UserAccessService],
  exports: [UserAccessService],
})
export class SafetyModule {}
