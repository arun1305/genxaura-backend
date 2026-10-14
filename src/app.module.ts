import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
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
import { SafetyModule } from './common/safety/safety.module';
import { AdminModule } from './modules/admin/admin.module';
import { AppController } from './app.controller';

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

    // Rate Limiting (applied globally via APP_GUARD below; auth routes are stricter)
    ThrottlerModule.forRoot([{ ttl: 60000, limit: () => Number(process.env.RATE_LIMIT_PER_MIN) || 120 }]),

    // Feature Modules
    FirebaseModule,
    SafetyModule,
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
  controllers: [AppController],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}