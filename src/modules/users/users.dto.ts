import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const passwordSchema = z.string().min(8).max(128);
const displayNameSchema = z.string().trim().min(1).max(100);
const rolesSchema = z.array(z.string().trim().min(1)).min(1);

const createUserSchema = z.object({
  email: z.email(),
  displayName: displayNameSchema,
  password: passwordSchema,
  roles: rolesSchema.optional(),
});

const updateUserSchema = z.object({
  displayName: displayNameSchema.optional(),
  password: passwordSchema.optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
  roles: rolesSchema.optional(),
});

const listUsersQuerySchema = z.object({
  cursor: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().min(1).max(100).optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
});

const userIdParamSchema = z.object({
  id: z.uuid(),
});

export class CreateUserDto extends createZodDto(createUserSchema) {}
export class UpdateUserDto extends createZodDto(updateUserSchema) {}
export class ListUsersQueryDto extends createZodDto(listUsersQuerySchema) {}
export class UserIdParamDto extends createZodDto(userIdParamSchema) {}
