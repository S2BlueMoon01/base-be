import { S3Client } from '@aws-sdk/client-s3';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeTestEnv } from '@test/helpers/test-env';

import { createS3Client, StorageService } from './storage.service';

const mocks = vi.hoisted(() => ({
  getSignedUrl: vi.fn(() => Promise.resolve('https://storage.local/signed-url')),
}));

vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: mocks.getSignedUrl }));

const ENV = makeTestEnv({
  S3_BUCKET: 'test-bucket',
  S3_PRESIGN_EXPIRES_SEC: '120',
});

function setup() {
  const send = vi.fn(() => Promise.resolve({}));
  const client = { send } as unknown as S3Client;
  const storage = new StorageService(client, ENV);
  return { send, client, storage };
}

describe('createS3Client', () => {
  it('creates an S3 client configured for a MinIO-compatible endpoint', () => {
    const client = createS3Client(ENV);

    expect(client).toBeInstanceOf(S3Client);
  });
});

describe('StorageService', () => {
  beforeEach(() => {
    mocks.getSignedUrl.mockClear();
  });

  it('uploads objects into the configured bucket', async () => {
    const { storage, send } = setup();
    const body = Buffer.from('hello');

    await storage.putObject({ key: 'files/a.txt', body, contentType: 'text/plain' });

    expect(send).toHaveBeenCalledTimes(1);
    const command = (send.mock.calls[0] as unknown[])[0] as { input: Record<string, unknown> };
    expect(command.input).toMatchObject({
      Bucket: 'test-bucket',
      Key: 'files/a.txt',
      Body: body,
      ContentType: 'text/plain',
    });
  });

  it('deletes objects from the configured bucket', async () => {
    const { storage, send } = setup();

    await storage.deleteObject('files/a.txt');

    const command = (send.mock.calls[0] as unknown[])[0] as { input: Record<string, unknown> };
    expect(command.input).toMatchObject({ Bucket: 'test-bucket', Key: 'files/a.txt' });
  });

  it('signs download urls with the configured expiry', async () => {
    const { storage, client } = setup();

    await expect(storage.getSignedDownloadUrl('files/a.txt')).resolves.toBe(
      'https://storage.local/signed-url',
    );
    expect(mocks.getSignedUrl).toHaveBeenCalledWith(client, expect.anything(), { expiresIn: 120 });

    await storage.getSignedDownloadUrl('files/a.txt', 30);
    expect(mocks.getSignedUrl).toHaveBeenLastCalledWith(client, expect.anything(), {
      expiresIn: 30,
    });
  });
});
