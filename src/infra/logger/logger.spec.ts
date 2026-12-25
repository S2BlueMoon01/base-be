import { Writable } from 'node:stream';

import { beforeEach, describe, expect, it } from 'vitest';

import { requestContext } from '@/common/helpers/request-context';

import { createPinoLogger, NestLoggerAdapter, PinoAppLogger } from './logger';

import type { Logger } from 'pino';

interface CapturedLines {
  stream: Writable;
  lines: () => Record<string, unknown>[];
}

function captureStream(): CapturedLines {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      callback();
    },
  });
  return {
    stream,
    lines: () =>
      chunks
        .join('')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

function flush(logger: Logger): Promise<void> {
  return new Promise((resolve) => {
    logger.flush(() => {
      resolve();
    });
  });
}

describe('logger', () => {
  let capture: CapturedLines;

  beforeEach(() => {
    capture = captureStream();
  });

  it('writes JSON lines with the configured level', async () => {
    const logger = createPinoLogger({ level: 'info', pretty: false, destination: capture.stream });
    const appLogger = new PinoAppLogger(logger);

    appLogger.debug({ step: 1 }, 'hidden');
    appLogger.info({ step: 2 }, 'visible');
    await flush(logger);

    const lines = capture.lines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: 30, msg: 'visible', step: 2 });
  });

  it('redacts sensitive fields in nested objects', async () => {
    const logger = createPinoLogger({ level: 'info', pretty: false, destination: capture.stream });
    const appLogger = new PinoAppLogger(logger);

    appLogger.info(
      { user: { password: 'p', passwordHash: 'h' }, refreshToken: 'r', authorization: 'a' },
      'redaction',
    );
    await flush(logger);

    const line = capture.lines()[0];
    expect(line).toMatchObject({
      refreshToken: '[REDACTED]',
      authorization: '[REDACTED]',
      user: { password: '[REDACTED]', passwordHash: '[REDACTED]' },
    });
  });

  it('adds requestId and userId from the async request context', async () => {
    const logger = createPinoLogger({ level: 'info', pretty: false, destination: capture.stream });
    const appLogger = new PinoAppLogger(logger);

    await requestContext.run(
      { requestId: 'req-1', startedAt: Date.now(), userId: 'user-1' },
      () => {
        appLogger.info({}, 'in-context');
        return Promise.resolve();
      },
    );
    appLogger.info({}, 'out-of-context');
    await flush(logger);

    const [inContext, outOfContext] = capture.lines();
    expect(inContext).toMatchObject({ requestId: 'req-1', userId: 'user-1', msg: 'in-context' });
    expect(outOfContext).not.toHaveProperty('requestId');
    expect(outOfContext).not.toHaveProperty('userId');
  });

  it('omits userId when the context has none', async () => {
    const logger = createPinoLogger({ level: 'info', pretty: false, destination: capture.stream });
    const appLogger = new PinoAppLogger(logger);

    await requestContext.run({ requestId: 'req-2', startedAt: Date.now() }, () => {
      appLogger.warn({}, 'anonymous');
      return Promise.resolve();
    });
    await flush(logger);

    const [line] = capture.lines();
    expect(line).toMatchObject({ requestId: 'req-2', msg: 'anonymous', level: 40 });
    expect(line).not.toHaveProperty('userId');
  });

  it('logs errors with metadata', async () => {
    const logger = createPinoLogger({ level: 'error', pretty: false, destination: capture.stream });
    const appLogger = new PinoAppLogger(logger);

    appLogger.info({}, 'suppressed');
    appLogger.error({ err: 'boom' }, 'failed');
    await flush(logger);

    const lines = capture.lines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: 50, msg: 'failed', err: 'boom' });
  });

  it('maps Nest logger calls through the adapter', async () => {
    const logger = createPinoLogger({ level: 'trace', pretty: false, destination: capture.stream });
    const adapter = new NestLoggerAdapter(logger);

    adapter.log('hello', 'App');
    adapter.error('bad', 'stack-trace', 'App');
    adapter.error('bad-no-stack', 'App');
    adapter.warn(new Error('warn-error'), 'WarnCtx');
    adapter.debug({ details: { a: 1 } }, 'DebugCtx');
    adapter.verbose('verbose', 'VerboseCtx');
    adapter.fatal('fatal', 'FatalCtx');
    await flush(logger);

    const lines = capture.lines();
    expect(lines[0]).toMatchObject({ level: 30, msg: 'hello', context: 'App' });
    expect(lines[1]).toMatchObject({
      level: 50,
      msg: 'bad',
      context: 'App',
      stack: 'stack-trace',
    });
    expect(lines[2]).toMatchObject({ level: 50, msg: 'bad-no-stack', context: 'App' });
    expect(lines[3]).toMatchObject({ level: 40, msg: 'warn-error', context: 'WarnCtx' });
    expect(lines[4]).toMatchObject({
      level: 20,
      msg: '{ details: { a: 1 } }',
      context: 'DebugCtx',
    });
    expect(lines[5]).toMatchObject({ level: 10, msg: 'verbose', context: 'VerboseCtx' });
    expect(lines[6]).toMatchObject({ level: 60, msg: 'fatal', context: 'FatalCtx' });
  });

  it('exposes a Nest logger adapter from PinoAppLogger', async () => {
    const logger = createPinoLogger({ level: 'info', pretty: false, destination: capture.stream });
    const adapter = new PinoAppLogger(logger).nestAdapter();

    adapter.log('through adapter', 'Ctx');
    await flush(logger);

    expect(capture.lines()[0]).toMatchObject({ msg: 'through adapter', context: 'Ctx' });
  });
});
