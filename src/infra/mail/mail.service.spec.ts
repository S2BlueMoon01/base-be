import { describe, expect, it, vi } from 'vitest';

import { createMockLogger } from '@/testing/mock-logger';

import { makeTestEnv } from '@test/helpers/test-env';

import { createMailTransport, MailService, type MailTransport } from './mail.service';

const MESSAGE = {
  to: 'user@example.com',
  subject: 'Hello',
  text: 'Plain text body',
  html: '<p>HTML body</p>',
};

describe('createMailTransport', () => {
  it('uses the json transport so tests never touch the network', async () => {
    const transport = createMailTransport(makeTestEnv({ MAIL_TRANSPORT: 'json' }));

    const info = await transport.sendMail({ from: 'no-reply@example.com', ...MESSAGE });

    expect(info.messageId).toMatch(/@example\.com>$/);
    const serialized = String(info.message);
    expect(serialized).toContain('user@example.com');
    expect(serialized).toContain('Hello');
    transport.close();
  });

  it('builds an smtp transport from env without sending anything', () => {
    const transport = createMailTransport(
      makeTestEnv({
        MAIL_TRANSPORT: 'smtp',
        MAIL_HOST: 'mailpit',
        MAIL_PORT: '1025',
        MAIL_USER: 'mailer',
        MAIL_PASSWORD: 'mailer-pass',
      }),
    );

    expect(transport.sendMail).toBeTypeOf('function');
    transport.close();
  });

  it('supports smtp without authentication', () => {
    const transport = createMailTransport(makeTestEnv({ MAIL_TRANSPORT: 'smtp' }));

    expect(transport.sendMail).toBeTypeOf('function');
    transport.close();
  });
});

describe('MailService', () => {
  it('sends mail with the configured sender and logs the result', async () => {
    const logger = createMockLogger();
    const transport = createMailTransport(makeTestEnv({ MAIL_TRANSPORT: 'json' }));
    const service = new MailService(transport, logger, makeTestEnv({ MAIL_TRANSPORT: 'json' }));

    await expect(service.send(MESSAGE)).resolves.toBeUndefined();

    expect(logger.info).toHaveBeenCalledWith(
      { messageId: expect.any(String), to: MESSAGE.to, subject: MESSAGE.subject },
      'mail sent',
    );
  });

  it('logs and rethrows transport errors so the queue can retry', async () => {
    const logger = createMockLogger();
    const transport: MailTransport = {
      sendMail: vi.fn(() => Promise.reject(new Error('smtp down'))),
      close: vi.fn(),
    };
    const service = new MailService(transport, logger, makeTestEnv());

    await expect(service.send(MESSAGE)).rejects.toThrow('smtp down');
    expect(logger.error).toHaveBeenCalledWith(
      { err: 'smtp down', to: MESSAGE.to, subject: MESSAGE.subject },
      'mail send failed',
    );
  });

  it('closes the transport on module destroy', () => {
    const transport: MailTransport = {
      sendMail: vi.fn(() =>
        Promise.resolve({ messageId: 'id' }),
      ) as unknown as MailTransport['sendMail'],
      close: vi.fn(),
    };
    const service = new MailService(transport, createMockLogger(), makeTestEnv());

    service.onModuleDestroy();

    expect(transport.close).toHaveBeenCalledTimes(1);
  });
});
