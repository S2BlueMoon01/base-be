import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createMockLogger } from '@/testing/mock-logger';

import { makeTestEnv } from '@test/helpers/test-env';

import { QueueService } from './queue.service';

const mocks = vi.hoisted(() => {
  interface FakeQueueInstance {
    name: string;
    options: Record<string, unknown>;
    handlers: Map<string, (error: Error) => void>;
    add: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
  }
  const state: { last?: FakeQueueInstance } = {};
  const Queue = vi.fn(function createFakeQueue(name: string, options: Record<string, unknown>) {
    const instance: FakeQueueInstance = {
      name,
      options,
      handlers: new Map(),
      add: vi.fn(() => Promise.resolve()),
      close: vi.fn(() => Promise.resolve()),
      on: vi.fn((event: string, handler: (error: Error) => void) => {
        instance.handlers.set(event, handler);
        return instance;
      }),
    };
    state.last = instance;
    return instance;
  });
  return { Queue, state };
});

vi.mock('bullmq', () => ({ Queue: mocks.Queue }));

const MESSAGE = { to: 'user@example.com', subject: 'Hi', text: 'Hello' };

describe('QueueService', () => {
  beforeEach(() => {
    mocks.Queue.mockClear();
  });

  it('creates the mail queue with retry and cleanup defaults from the redis url', () => {
    const service = new QueueService(
      makeTestEnv({ REDIS_URL: 'redis://:pw@localhost:6380/2' }),
      createMockLogger(),
    );

    expect(service).toBeInstanceOf(QueueService);
    expect(mocks.Queue).toHaveBeenCalledWith('mail', {
      connection: { host: 'localhost', port: 6380, password: 'pw', db: 2 },
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 500,
      },
    });
  });

  it('adds mail jobs and logs queue errors', async () => {
    const logger = createMockLogger();
    const service = new QueueService(makeTestEnv(), logger);

    await service.enqueueMail(MESSAGE);

    expect(mocks.state.last?.add).toHaveBeenCalledWith('send-mail', MESSAGE);
    mocks.state.last?.handlers.get('error')?.(new Error('redis down'));
    expect(logger.warn).toHaveBeenCalledWith({ err: 'redis down' }, 'mail queue error');
  });

  it('logs and swallows enqueue failures so requests do not fail', async () => {
    const logger = createMockLogger();
    const service = new QueueService(makeTestEnv(), logger);
    mocks.state.last?.add.mockRejectedValueOnce(new Error('connection closed'));

    await expect(service.enqueueMail(MESSAGE)).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      { err: 'connection closed', to: MESSAGE.to },
      'mail enqueue failed',
    );
  });

  it('closes the queue on destroy and logs close failures', async () => {
    const logger = createMockLogger();
    const service = new QueueService(makeTestEnv(), logger);

    await service.onModuleDestroy();
    expect(mocks.state.last?.close).toHaveBeenCalledTimes(1);

    mocks.state.last?.close.mockRejectedValueOnce(new Error('already closed'));
    await expect(service.onModuleDestroy()).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith({ err: 'already closed' }, 'mail queue close failed');
  });
});
