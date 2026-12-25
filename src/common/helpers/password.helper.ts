import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';

const SCRYPT_PREFIX = 'scrypt';
const SCRYPT_COST = 16_384;
const SCRYPT_BLOCK_SIZE = 8;
const SCRYPT_PARALLELIZATION = 1;
const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_MAX_MEMORY = 64 * 1024 * 1024;
const HASH_SEGMENT_COUNT = 6;

interface ScryptParams {
  cost: number;
  blockSize: number;
  parallelization: number;
}

function deriveKey(password: string, salt: Buffer, params: ScryptParams): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(
      password,
      salt,
      SCRYPT_KEY_LENGTH,
      {
        N: params.cost,
        r: params.blockSize,
        p: params.parallelization,
        maxmem: SCRYPT_MAX_MEMORY,
      },
      (error, derivedKey) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(derivedKey);
      },
    );
  });
}

function parseStoredHash(stored: string): {
  params: ScryptParams;
  salt: Buffer;
  hash: Buffer;
} | null {
  const segments = stored.split('$');
  if (segments.length !== HASH_SEGMENT_COUNT || segments[0] !== SCRYPT_PREFIX) {
    return null;
  }
  const [, costRaw, blockSizeRaw, parallelizationRaw, saltRaw, hashRaw] = segments;
  if (
    costRaw === undefined ||
    blockSizeRaw === undefined ||
    parallelizationRaw === undefined ||
    saltRaw === undefined ||
    hashRaw === undefined
  ) {
    return null;
  }
  const cost = Number(costRaw);
  const blockSize = Number(blockSizeRaw);
  const parallelization = Number(parallelizationRaw);
  if (
    !Number.isSafeInteger(cost) ||
    !Number.isSafeInteger(blockSize) ||
    !Number.isSafeInteger(parallelization) ||
    cost <= 1 ||
    blockSize <= 0 ||
    parallelization <= 0
  ) {
    return null;
  }
  return {
    params: { cost, blockSize, parallelization },
    salt: Buffer.from(saltRaw, 'base64url'),
    hash: Buffer.from(hashRaw, 'base64url'),
  };
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const derivedKey = await deriveKey(password, salt, {
    cost: SCRYPT_COST,
    blockSize: SCRYPT_BLOCK_SIZE,
    parallelization: SCRYPT_PARALLELIZATION,
  });
  return [
    SCRYPT_PREFIX,
    SCRYPT_COST,
    SCRYPT_BLOCK_SIZE,
    SCRYPT_PARALLELIZATION,
    salt.toString('base64url'),
    derivedKey.toString('base64url'),
  ].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parseStoredHash(stored);
  if (parsed === null) {
    return false;
  }
  try {
    const derivedKey = await deriveKey(password, parsed.salt, parsed.params);
    if (derivedKey.length !== parsed.hash.length) {
      return false;
    }
    return timingSafeEqual(derivedKey, parsed.hash);
  } catch {
    return false;
  }
}
