import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';

import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { Public } from '@/common/decorators/public.decorator';
import type { AuthenticatedUser } from '@/common/http/principal';

import { LoginDto, LogoutDto, RefreshDto } from './auth.dto';
import { AuthService, type RequestMeta } from './auth.service';

import type { FastifyRequest } from 'fastify';

function requestMeta(request: FastifyRequest): RequestMeta {
  return { ip: request.ip, userAgent: request.headers['user-agent'] };
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  login(@Body() body: LoginDto, @Req() request: FastifyRequest) {
    return this.auth.login(body, requestMeta(request));
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  refresh(@Body() body: RefreshDto, @Req() request: FastifyRequest) {
    return this.auth.refresh({ refreshToken: body.refreshToken, ...requestMeta(request) });
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Body() body?: LogoutDto): Promise<void> {
    await this.auth.logout(body?.refreshToken);
  }

  @Post('logout-all')
  @HttpCode(204)
  async logoutAll(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    await this.auth.logoutAll(user.id);
  }

  @Get('me')
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.me(user.id);
  }
}
