import { PrismaClient } from '@prisma/client';

import { loadEnv } from '../src/config/env';
import { seedDatabase } from './seed-core';

async function main(): Promise<void> {
  const env = loadEnv(process.env);
  if (env.SEED_ADMIN_PASSWORD === undefined || env.SEED_USER_PASSWORD === undefined) {
    throw new Error('SEED_ADMIN_PASSWORD and SEED_USER_PASSWORD must be set to run the seed');
  }
  const prisma = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
  try {
    await seedDatabase(prisma, {
      adminEmail: env.SEED_ADMIN_EMAIL,
      adminPassword: env.SEED_ADMIN_PASSWORD,
      userEmail: env.SEED_USER_EMAIL,
      userPassword: env.SEED_USER_PASSWORD,
    });
    console.log(`Seed complete: admin=${env.SEED_ADMIN_EMAIL}, user=${env.SEED_USER_EMAIL}`);
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
