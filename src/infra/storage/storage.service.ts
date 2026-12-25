import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable } from '@nestjs/common';

import { APP_ENV, type AppEnv } from '@/config/env';

export const S3_CLIENT = Symbol('S3_CLIENT');

export function createS3Client(env: AppEnv): S3Client {
  return new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
  });
}

export interface PutObjectInput {
  key: string;
  body: Buffer;
  contentType: string;
}

@Injectable()
export class StorageService {
  private readonly bucket: string;
  private readonly presignExpiresSec: number;

  constructor(
    @Inject(S3_CLIENT) private readonly client: S3Client,
    @Inject(APP_ENV) env: AppEnv,
  ) {
    this.bucket = env.S3_BUCKET;
    this.presignExpiresSec = env.S3_PRESIGN_EXPIRES_SEC;
  }

  async putObject(input: PutObjectInput): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: input.key,
        Body: input.body,
        ContentType: input.contentType,
      }),
    );
  }

  async getSignedDownloadUrl(key: string, expiresInSec = this.presignExpiresSec): Promise<string> {
    const command = new GetObjectCommand({ Bucket: this.bucket, Key: key });
    return getSignedUrl(this.client, command, { expiresIn: expiresInSec });
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}
