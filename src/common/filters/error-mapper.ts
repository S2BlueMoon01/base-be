import { HttpException } from '@nestjs/common';
import { ZodValidationException } from 'nestjs-zod';

import { type AppError, isAppError } from '@/common/errors/app-error';
import { ERROR_CODES, type ErrorCode } from '@/common/errors/error-codes';

type ErrorLogLevel = 'info' | 'warn' | 'error';

interface ValidationIssue {
  path: string;
  code: string;
  message: string;
}

export interface MappedError {
  status: number;
  code: ErrorCode;
  message: string;
  details?: unknown;
  headers?: Record<string, string>;
  logLevel: ErrorLogLevel;
}

const STATUS_CODES: Record<number, ErrorCode> = {
  400: ERROR_CODES.BAD_REQUEST,
  401: ERROR_CODES.UNAUTHORIZED,
  403: ERROR_CODES.FORBIDDEN,
  404: ERROR_CODES.NOT_FOUND,
  405: ERROR_CODES.METHOD_NOT_ALLOWED,
  409: ERROR_CODES.CONFLICT,
  413: ERROR_CODES.PAYLOAD_TOO_LARGE,
  415: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
  422: ERROR_CODES.VALIDATION_ERROR,
  429: ERROR_CODES.RATE_LIMITED,
  503: ERROR_CODES.SERVICE_UNAVAILABLE,
};

const DEFAULT_MESSAGES: Record<number, string> = {
  400: 'Bad request',
  401: 'Authentication required',
  403: 'Forbidden',
  404: 'Resource not found',
  405: 'Method not allowed',
  409: 'Conflict',
  413: 'Payload too large',
  415: 'Unsupported media type',
  422: 'Validation failed',
  429: 'Too many requests',
  503: 'Service temporarily unavailable',
};

const INTERNAL_SERVER_ERROR = 'Internal server error';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function logLevelForStatus(status: number): ErrorLogLevel {
  return status >= 500 ? 'error' : 'warn';
}

function statusToCode(status: number): ErrorCode {
  if (STATUS_CODES[status] !== undefined) {
    return STATUS_CODES[status];
  }
  if (status >= 500) {
    return ERROR_CODES.INTERNAL_ERROR;
  }
  return ERROR_CODES.HTTP_ERROR;
}

function defaultMessage(status: number): string {
  return DEFAULT_MESSAGES[status] ?? (status >= 500 ? INTERNAL_SERVER_ERROR : 'Request failed');
}

function extractValidationIssues(error: unknown): ValidationIssue[] {
  if (!isRecord(error) || !Array.isArray(error.issues)) {
    return [];
  }
  const issues: ValidationIssue[] = [];
  for (const rawIssue of error.issues) {
    if (!isRecord(rawIssue)) {
      continue;
    }
    const rawPath = Array.isArray(rawIssue.path) ? rawIssue.path : [];
    issues.push({
      path: rawPath.map(String).join('.'),
      code: typeof rawIssue.code === 'string' ? rawIssue.code : 'custom',
      message: typeof rawIssue.message === 'string' ? rawIssue.message : 'Invalid value',
    });
  }
  return issues;
}

function mapValidationError(zodError: unknown): MappedError {
  const issues = extractValidationIssues(zodError);
  return {
    status: 400,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: 'Validation failed',
    details: issues.length > 0 ? issues : undefined,
    logLevel: 'warn',
  };
}

function mapAppError(error: AppError): MappedError {
  return {
    status: error.status,
    code: error.code,
    message: error.message,
    details: error.details,
    headers: error.headers,
    logLevel: logLevelForStatus(error.status),
  };
}

function mapHttpException(exception: HttpException): MappedError {
  const status = exception.getStatus();
  const response = exception.getResponse();
  let message: string | undefined;
  let details: unknown;
  if (typeof response === 'string') {
    message = response;
  } else if (isRecord(response)) {
    if (typeof response.message === 'string') {
      message = response.message;
    } else if (Array.isArray(response.message)) {
      message = response.message.map(String).join(', ');
      details = response.message;
    }
  }
  return {
    status,
    code: statusToCode(status),
    message: message ?? defaultMessage(status),
    details,
    logLevel: logLevelForStatus(status),
  };
}

function mapFastifyError(error: unknown): MappedError | undefined {
  if (!isRecord(error)) {
    return undefined;
  }
  const status = error.statusCode;
  if (typeof status !== 'number' || status < 400 || status > 599) {
    return undefined;
  }
  const fastifyCode = typeof error.code === 'string' ? error.code : '';
  if (fastifyCode === 'FST_ERR_CTP_BODY_TOO_LARGE' || status === 413) {
    return {
      status: 413,
      code: ERROR_CODES.PAYLOAD_TOO_LARGE,
      message: 'Request payload is too large',
      logLevel: 'warn',
    };
  }
  if (fastifyCode === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' || status === 415) {
    return {
      status: 415,
      code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
      message: 'Unsupported media type',
      logLevel: 'warn',
    };
  }
  if (status === 400) {
    return {
      status: 400,
      code: ERROR_CODES.BAD_REQUEST,
      message: defaultMessage(400),
      logLevel: 'warn',
    };
  }
  return {
    status,
    code: statusToCode(status),
    message: defaultMessage(status),
    logLevel: logLevelForStatus(status),
  };
}

function mapPrismaError(error: unknown): MappedError | undefined {
  if (!isRecord(error) || error.name !== 'PrismaClientKnownRequestError') {
    return undefined;
  }
  switch (error.code) {
    case 'P2002': {
      return {
        status: 409,
        code: ERROR_CODES.CONFLICT,
        message: 'Resource already exists',
        logLevel: 'warn',
      };
    }
    case 'P2025': {
      return {
        status: 404,
        code: ERROR_CODES.NOT_FOUND,
        message: 'Resource not found',
        logLevel: 'warn',
      };
    }
    case 'P2003': {
      return {
        status: 409,
        code: ERROR_CODES.CONFLICT,
        message: 'Operation violates a related resource constraint',
        logLevel: 'warn',
      };
    }
    default: {
      return undefined;
    }
  }
}

export function mapError(error: unknown): MappedError {
  if (isAppError(error)) {
    return mapAppError(error);
  }
  if (error instanceof ZodValidationException) {
    return mapValidationError(error.getZodError());
  }
  if (error instanceof HttpException) {
    return mapHttpException(error);
  }
  const fastifyMapped = mapFastifyError(error);
  if (fastifyMapped !== undefined) {
    return fastifyMapped;
  }
  const prismaMapped = mapPrismaError(error);
  if (prismaMapped !== undefined) {
    return prismaMapped;
  }
  const zodMapped = mapValidationError(error);
  if (zodMapped.details !== undefined) {
    return zodMapped;
  }
  return {
    status: 500,
    code: ERROR_CODES.INTERNAL_ERROR,
    message: INTERNAL_SERVER_ERROR,
    logLevel: 'error',
  };
}
