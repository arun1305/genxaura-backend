import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './modules/auth/auth.module';
import { UserModule } from './modules/user/user.module';
import { ProfileModule } from './modules/profile/profile.module';
import { SwipeModule } from './modules/swipe/swipe.module';
import { MatchModule } from './modules/match/match.module';
import { ChatModule } from './modules/chat/chat.module';
import { NotificationModule } from './modules/notification/notification.module';
import { SubscriptionModule } from './modules/subscription/subscription.module';
import { ModerationModule } from './modules/moderation/moderation.module';
import { VerificationModule } from './modules/verification/verification.module';
import { FirebaseModule } from './common/config/firebase.module';
import { AdminModule } from './modules/admin/admin.module';

@Module({
  imports: [
    // Config — look for .env in multiple locations
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: [
        '.env',
        '../../.env',
        '../../../.env',
      ],
    }),

    // MongoDB
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => {
        const uri = configService.get<string>('MONGODB_URI') 
          || 'mongodb://localhost:27017/genxaura';
        console.log('MongoDB URI:', uri);
        return {
          uri,
          connectionFactory: (connection) => {
            connection.on('connected', () => console.log('✅ MongoDB connected'));
            connection.on('error', (err) => console.error('❌ MongoDB error:', err));
            return connection;
          },
        };
      },
      inject: [ConfigService],
    }),

    // Rate Limiting
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }]),

    // Feature Modules
    FirebaseModule,
    AuthModule,
    UserModule,
    ProfileModule,
    SwipeModule,
    MatchModule,
    ChatModule,
    NotificationModule,
    SubscriptionModule,
    ModerationModule,
    VerificationModule,
    AdminModule,
  ],
})
export class AppModule {}