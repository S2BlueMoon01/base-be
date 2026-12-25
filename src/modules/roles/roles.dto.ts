import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const roleNameSchema = z
  .string()
  .trim()
  .min(2)
  .max(50)
  .regex(/^[a-z0-9_-]+$/, 'Role name must contain lowercase letters, digits, "-" or "_"');

const createRoleSchema = z.object({
  name: roleNameSchema,
  description: z.string().trim().max(255).optional(),
  permissions: z.array(z.string().trim().min(1)).default([]),
});

const updateRoleSchema = z.object({
  description: z.string().trim().max(255).optional(),
  permissions: z.array(z.string().trim().min(1)).optional(),
});

const roleIdParamSchema = z.object({
  id: z.uuid(),
});

export class CreateRoleDto extends createZodDto(createRoleSchema) {}
export class UpdateRoleDto extends createZodDto(updateRoleSchema) {}
export class RoleIdParamDto extends createZodDto(roleIdParamSchema) {}
