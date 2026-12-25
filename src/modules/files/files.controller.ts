import { Controller, Delete, Get, HttpCode, Param, Post, Req } from '@nestjs/common';

import { PERMISSIONS } from '@/common/auth/permissions';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AppError } from '@/common/errors/app-error';
import { ERROR_CODES } from '@/common/errors/error-codes';
import { envelope } from '@/common/http/api-envelope';
import type { AuthenticatedUser } from '@/common/http/principal';

import { FileIdParamDto } from './files.dto';
import { FilesService } from './files.service';

import type { FastifyRequest } from 'fastify';

@Controller('files')
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Post()
  @RequirePermissions(PERMISSIONS.FILES_WRITE)
  async upload(@Req() request: FastifyRequest, @CurrentUser() user: AuthenticatedUser) {
    const part = await request.file();
    if (part === undefined) {
      throw AppError.badRequest(ERROR_CODES.BAD_REQUEST, 'A file part named "file" is required');
    }
    const buffer = await part.toBuffer();
    return this.files.upload(user.id, {
      buffer,
      filename: part.filename,
      mimetype: part.mimetype,
    });
  }

  @Get()
  @RequirePermissions(PERMISSIONS.FILES_READ)
  async list(@CurrentUser() user: AuthenticatedUser) {
    const items = await this.files.list(user.id);
    return envelope(items, { count: items.length });
  }

  @Get(':id/download')
  @RequirePermissions(PERMISSIONS.FILES_READ)
  getDownloadUrl(@Param() params: FileIdParamDto, @CurrentUser() user: AuthenticatedUser) {
    return this.files.getDownloadUrl(user.id, params.id);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.FILES_DELETE)
  async remove(
    @Param() params: FileIdParamDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    await this.files.remove(user.id, params.id);
  }
}
