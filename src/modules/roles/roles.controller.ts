import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';

import { PERMISSIONS } from '@/common/auth/permissions';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import type { AuthenticatedUser } from '@/common/http/principal';

import { CreateRoleDto, RoleIdParamDto, UpdateRoleDto } from './roles.dto';
import { RolesService } from './roles.service';

@Controller('roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get('permissions')
  @RequirePermissions(PERMISSIONS.ROLES_READ)
  listCatalog() {
    return this.roles.listCatalog();
  }

  @Get()
  @RequirePermissions(PERMISSIONS.ROLES_READ)
  list() {
    return this.roles.listRoles();
  }

  @Post()
  @RequirePermissions(PERMISSIONS.ROLES_WRITE)
  create(@Body() body: CreateRoleDto, @CurrentUser() user?: AuthenticatedUser) {
    return this.roles.createRole(body, user?.id ?? null);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.ROLES_WRITE)
  update(
    @Param() params: RoleIdParamDto,
    @Body() body: UpdateRoleDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.roles.updateRole(params.id, body, user?.id ?? null);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.ROLES_WRITE)
  async remove(
    @Param() params: RoleIdParamDto,
    @CurrentUser() user?: AuthenticatedUser,
  ): Promise<void> {
    await this.roles.deleteRole(params.id, user?.id ?? null);
  }
}
