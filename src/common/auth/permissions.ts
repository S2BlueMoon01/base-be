export const PERMISSIONS = {
  FILES_READ: 'files:read',
  FILES_WRITE: 'files:write',
  FILES_DELETE: 'files:delete',
  USERS_READ: 'users:read',
  USERS_WRITE: 'users:write',
  USERS_DELETE: 'users:delete',
  ROLES_READ: 'roles:read',
  ROLES_WRITE: 'roles:write',
  AUDIT_READ: 'audit:read',
} as const;

export type PermissionAction = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export interface PermissionDefinition {
  action: PermissionAction;
  description: string;
}

export interface RoleDefinition {
  name: string;
  description: string;
  isSystem: boolean;
  permissions: readonly PermissionAction[];
}

export const ROLE_NAMES = {
  ADMIN: 'admin',
  USER: 'user',
} as const;

export const PERMISSION_CATALOG: readonly PermissionDefinition[] = [
  { action: PERMISSIONS.FILES_READ, description: 'List and download own files' },
  { action: PERMISSIONS.FILES_WRITE, description: 'Upload files' },
  { action: PERMISSIONS.FILES_DELETE, description: 'Delete own files' },
  { action: PERMISSIONS.USERS_READ, description: 'List and view users' },
  { action: PERMISSIONS.USERS_WRITE, description: 'Create and update users' },
  { action: PERMISSIONS.USERS_DELETE, description: 'Delete users' },
  { action: PERMISSIONS.ROLES_READ, description: 'List roles and permission catalog' },
  { action: PERMISSIONS.ROLES_WRITE, description: 'Create, update and delete roles' },
  { action: PERMISSIONS.AUDIT_READ, description: 'Read audit logs' },
];

export const ALL_PERMISSIONS: readonly PermissionAction[] = PERMISSION_CATALOG.map(
  (definition) => definition.action,
);

export const DEFAULT_ROLES: readonly RoleDefinition[] = [
  {
    name: ROLE_NAMES.ADMIN,
    description: 'Administrator with full access',
    isSystem: true,
    permissions: ALL_PERMISSIONS,
  },
  {
    name: ROLE_NAMES.USER,
    description: 'Standard user with access to own files',
    isSystem: true,
    permissions: [PERMISSIONS.FILES_READ, PERMISSIONS.FILES_WRITE, PERMISSIONS.FILES_DELETE],
  },
];
