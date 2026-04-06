import { Controller, Get } from '@nestjs/common';
import { Public } from './decorators/public.decorator';

@Controller()
export class AppController {
  @Public()
  @Get()
  healthCheck() {
    return {
      status: 'ok',
      app: 'GenXAura API',
      version: '1.0.0',
      timestamp: new Date().toISOString(),
    };
  }
}