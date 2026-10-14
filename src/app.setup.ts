import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { MongoExceptionFilter } from './common/filters/mongo-exception.filter';

/**
 * HTTP/WebSocket configuration shared by main.ts and the e2e test harness,
 * so tests exercise exactly what production runs.
 */
export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix('api/v1');

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: false,
    }),
  );

  app.useGlobalFilters(new MongoExceptionFilter(app.get(HttpAdapterHost).httpAdapter));

  // CORS: restrict to configured origins (comma-separated). Mobile clients are unaffected by CORS.
  const origins = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (origins.length === 0) {
    new Logger('Bootstrap').warn('CORS_ORIGINS not set — allowing all origins. Set it in production.');
  }
  app.enableCors({ origin: origins.length ? origins : '*' });

  app.useWebSocketAdapter(new IoAdapter(app));
}
