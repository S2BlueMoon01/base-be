import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { map, type Observable } from 'rxjs';

import { ApiEnvelope } from './api-envelope';

@Injectable()
export class ResponseEnvelopeInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(map(toEnvelopeBody));
  }
}

export function toEnvelopeBody(body?: unknown): unknown {
  if (body === undefined || body === null) {
    return body;
  }
  if (isApiEnvelope(body)) {
    return body.meta === undefined ? { data: body.data } : { data: body.data, meta: body.meta };
  }
  return { data: body };
}

function isApiEnvelope(value: unknown): value is ApiEnvelope<unknown> {
  return value instanceof ApiEnvelope;
}
