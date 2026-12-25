import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';

import { APP_ENV, type AppEnv } from '@/config/env';

import { AuditModule } from '../audit';
import { RolesModule } from '../roles';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { PermissionsGuard } from './permissions.guard';
import { TokenService } from './token.service';

@Module({
  imports: [
    AuditModule,
    RolesModule,
    JwtModule.registerAsync({
      inject: [APP_ENV],
      useFactory: (env: AppEnv) => ({
        secret: env.JWT_ACCESS_SECRET,
        signOptions: { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, TokenService, AuthGuard, PermissionsGuard],
  exports: [AuthGuard, PermissionsGuard, TokenService],
})
export class AuthModule {}
