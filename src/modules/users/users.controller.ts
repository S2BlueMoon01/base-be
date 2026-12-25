import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';

import { PERMISSIONS } from '@/common/auth/permissions';
import { CACHE_STATUS_HEADER } from '@/common/constants';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { envelope } from '@/common/http/api-envelope';
import type { AuthenticatedUser } from '@/common/http/principal';

import { CreateUserDto, ListUsersQueryDto, UpdateUserDto, UserIdParamDto } from './users.dto';
import { UsersService } from './users.service';

import type { FastifyReply } from 'fastify';

@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Post()
  @RequirePermissions(PERMISSIONS.USERS_WRITE)
  create(@Body() body: CreateUserDto, @CurrentUser() user: AuthenticatedUser) {
    return this.users.create(body, user.id);
  }

  @Get()
  @RequirePermissions(PERMISSIONS.USERS_READ)
  async list(@Query() query: ListUsersQueryDto) {
    const result = await this.users.list(query);
    return envelope(result.items, { limit: result.limit, nextCursor: result.nextCursor });
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.USERS_READ)
  async findOne(@Param() params: UserIdParamDto, @Res({ passthrough: true }) reply: FastifyReply) {
    const result = await this.users.findOne(params.id);
    reply.header(CACHE_STATUS_HEADER, result.cacheStatus);
    return result.user;
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.USERS_WRITE)
  update(
    @Param() params: UserIdParamDto,
    @Body() body: UpdateUserDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.users.update(params.id, body, user.id);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.USERS_DELETE)
  async remove(
    @Param() params: UserIdParamDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    await this.users.remove(params.id, user.id);
  }
}
