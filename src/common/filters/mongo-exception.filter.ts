import { ArgumentsHost, Catch, HttpStatus } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Response } from 'express';

/**
 * Maps database-level errors that are really client errors to proper HTTP statuses:
 *  - malformed ObjectIds (Mongoose CastError / BSONError)  → 400
 *  - Mongoose schema validation errors                     → 400
 *  - duplicate key (E11000)                                → 409
 * Everything else falls through to Nest's default handling.
 */
@Catch()
export class MongoExceptionFilter extends BaseExceptionFilter {
  catch(exception: any, host: ArgumentsHost) {
    if (host.getType() !== 'http') return super.catch(exception, host);

    const mapped = this.map(exception);
    if (!mapped) return super.catch(exception, host);

    const res = host.switchToHttp().getResponse<Response>();
    res.status(mapped.statusCode).json(mapped);
  }

  private map(err: any): { statusCode: number; message: string; error: string } | null {
    if (!err || typeof err !== 'object') return null;

    if (err.name === 'CastError' || err.name === 'BSONError') {
      return { statusCode: HttpStatus.BAD_REQUEST, message: 'Invalid identifier', error: 'Bad Request' };
    }
    if (err.name === 'ValidationError' && err.errors) {
      const message = Object.values(err.errors).map((e: any) => e.message).join('; ');
      return { statusCode: HttpStatus.BAD_REQUEST, message, error: 'Bad Request' };
    }
    if (err.code === 11000) {
      return { statusCode: HttpStatus.CONFLICT, message: 'Duplicate resource', error: 'Conflict' };
    }
    return null;
  }
}
