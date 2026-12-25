import { faker } from '@faker-js/faker';

import { ROLE_NAMES } from '@/common/auth/permissions';
import { hashPassword } from '@/common/helpers/password.helper';
import { normalizeEmail } from '@/common/helpers/sanitize.helper';

import type { PrismaClient } from '@prisma/client';

const FACTORY_PASSWORD = 'FactoryPass123!';

let cachedPasswordHash: string | undefined;

async function factoryPasswordHash(): Promise<string> {
  cachedPasswordHash ??= await hashPassword(FACTORY_PASSWORD);
  return cachedPasswordHash;
}

export interface FactoryUserOptions {
  email?: string;
  displayName?: string;
  password?: string;
  roleName?: string | null;
  status?: 'ACTIVE' | 'DISABLED';
}

export async function createUserFactory(
  prisma: PrismaClient,
  options: FactoryUserOptions = {},
): Promise<{
  user: { id: string; email: string; displayName: string };
  password: string;
}> {
  const email = normalizeEmail(
    options.email ??
      faker.internet.email({ firstName: faker.string.alphanumeric(10) }).toLowerCase(),
  );
  const displayName = options.displayName ?? faker.person.fullName();
  const password = options.password ?? FACTORY_PASSWORD;
  const passwordHash =
    options.password === undefined ? await factoryPasswordHash() : await hashPassword(password);
  const user = await prisma.user.create({
    data: {
      email,
      displayName,
      passwordHash,
      status: options.status ?? 'ACTIVE',
    },
    select: { id: true, email: true, displayName: true },
  });
  const roleName = options.roleName === undefined ? ROLE_NAMES.USER : options.roleName;
  if (roleName !== null) {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    await prisma.userRole.create({ data: { userId: user.id, roleId: role.id } });
  }
  return { user, password };
}
