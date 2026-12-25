import { seedDatabase, type SeedOptions } from '../../prisma/seed-core';

import type { PrismaClient } from '@prisma/client';

export const SEED_OPTIONS: SeedOptions = {
  adminEmail: 'admin@example.com',
  adminPassword: 'Admin@123456',
  userEmail: 'user@example.com',
  userPassword: 'User@123456',
};

const TRUNCATE_ALL_SQL =
  'TRUNCATE TABLE audit_logs, files, refresh_tokens, user_roles, role_permissions, users, roles, permissions CASCADE';

async function resetDatabase(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe(TRUNCATE_ALL_SQL);
}

export async function resetAndSeedDatabase(prisma: PrismaClient): Promise<void> {
  await resetDatabase(prisma);
  await seedDatabase(prisma, SEED_OPTIONS);
}
