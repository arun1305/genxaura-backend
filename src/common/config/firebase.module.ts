import { Module, Global } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import * as admin from 'firebase-admin';
import * as fs from 'fs';
import * as path from 'path';

export const FIREBASE_ADMIN = 'FIREBASE_ADMIN';

@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: FIREBASE_ADMIN,
      useFactory: (configService: ConfigService) => {
        if (!admin.apps.length) {
          // Try service account JSON file first (avoids OpenSSL issues with private key parsing)
          const serviceAccountPath = configService.get<string>('GOOGLE_APPLICATION_CREDENTIALS')
            || path.resolve(process.cwd(), 'service-account.json');

          if (fs.existsSync(serviceAccountPath)) {
            const serviceAccount = JSON.parse(fs.readFileSync(serviceAccountPath, 'utf8'));
            admin.initializeApp({
              credential: admin.credential.cert(serviceAccount),
              storageBucket: configService.get<string>('FIREBASE_STORAGE_BUCKET') || serviceAccount.project_id + '.firebasestorage.app',
              databaseURL: configService.get<string>('FIREBASE_DATABASE_URL'),
            });
            console.log('✅ Firebase Admin initialized (service account file)');
          } else {
            // Fallback to individual env vars
            const rawKey = configService.get<string>('FIREBASE_PRIVATE_KEY') || '';
            const privateKey = rawKey.includes('\\n')
              ? rawKey.replace(/\\n/g, '\n')
              : rawKey;

            admin.initializeApp({
              credential: admin.credential.cert({
                projectId: configService.get<string>('FIREBASE_PROJECT_ID'),
                privateKey,
                clientEmail: configService.get<string>('FIREBASE_CLIENT_EMAIL'),
              }),
              storageBucket: configService.get<string>('FIREBASE_STORAGE_BUCKET'),
              databaseURL: configService.get<string>('FIREBASE_DATABASE_URL'),
            });
            console.log('✅ Firebase Admin initialized (env vars)');
          }
        }
        return admin;
      },
      inject: [ConfigService],
    },
  ],
  exports: [FIREBASE_ADMIN],
})
export class FirebaseModule {}
