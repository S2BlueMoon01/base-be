import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { catchError, from, mergeMap, of, switchMap, throwError, type Observable } from 'rxjs';

import { IDEMPOTENCY_HEADER, IDEMPOTENCY_REPLAYED_HEADER } from '@/common/constants';
import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';

import { IdempotencyService } from './idempotency.service';

import type { FastifyReply, FastifyRequest } from 'fastify';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const IDEMPOTENCY_KEY_MAX_LENGTH = 255;

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly idempotency: IdempotencyService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const response = context.switchToHttp().getResponse<FastifyReply>();
    const header = request.headers[IDEMPOTENCY_HEADER];
    const key = Array.isArray(header) ? header[0] : header;
    if (!MUTATING_METHODS.has(request.method) || key === undefined || key.trim() === '') {
      return next.handle();
    }
    if (key.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
      throw AppError.badRequest(
        ERROR_CODES.BAD_REQUEST,
        `Idempotency-Key header must be at most ${IDEMPOTENCY_KEY_MAX_LENGTH} characters`,
      );
    }
    const actor = request.user?.id ?? request.ip;
    const scope = `${request.method} ${request.routeOptions.url}:${actor}`;

    return from(this.idempotency.begin({ scope, key, body: request.body })).pipe(
      switchMap((result) => {
        if (result.kind === 'replay') {
          response.header(IDEMPOTENCY_REPLAYED_HEADER, 'true');
          return of(result.body);
        }
        if (result.kind === 'pass') {
          return next.handle();
        }
        const { record } = result;
        return next.handle().pipe(
          mergeMap(async (body: unknown) => {
            await this.idempotency.complete(record, body);
            return body;
          }),
          catchError((error: unknown) =>
            from(this.idempotency.abort(record)).pipe(mergeMap(() => throwError(() => error))),
          ),
        );
      }),
    );
  }
}
