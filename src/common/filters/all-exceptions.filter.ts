import { Catch, Inject, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';

import { APP_LOGGER, type AppLogger } from '@/common/logger/app-logger';

import { mapError, type MappedError } from './error-mapper';

import type { FastifyReply, FastifyRequest } from 'fastify';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(@Inject(APP_LOGGER) private readonly logger: AppLogger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();
    const mapped = mapError(exception);
    const requestId = request.id;
    const logMeta = {
      requestId,
      method: request.method,
      url: request.url,
      status: mapped.status,
      code: mapped.code,
      err: exception instanceof Error ? exception.message : String(exception),
      stack: exception instanceof Error ? exception.stack : undefined,
    };
    if (mapped.logLevel === 'error') {
      this.logger.error(logMeta, 'request failed');
    } else {
      this.logger.warn(logMeta, 'request rejected');
    }
    if (reply.sent) {
      return;
    }
    applyHeaders(reply, mapped);
    reply.status(mapped.status).send({
      error: {
        code: mapped.code,
        message: mapped.message,
        ...(mapped.details === undefined ? {} : { details: mapped.details }),
        requestId,
      },
    });
  }
}

function applyHeaders(reply: FastifyReply, mapped: MappedError): void {
  if (mapped.headers === undefined) {
    return;
  }
  for (const [name, value] of Object.entries(mapped.headers)) {
    reply.header(name, value);
  }
}
