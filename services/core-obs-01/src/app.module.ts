import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import {
  CoreConfigModule, CoreDatabaseModule, CoreOutboxModule, CoreRedisModule, CoreSecurityModule,
  CorrelationMiddleware, D08ExceptionFilter, RedisStreams, RUNTIME_SETTINGS, RuntimeSettings,
  resolveRuntimeSettingsPath
} from '@agrikonnect/core-common';
import { AuditRepository } from './audit/audit.repository';
import { AuditService } from './audit/audit.service';
import { AuditIntegrityService } from './integrity/integrity.service';
import { AuditController } from './http/audit.controller';
import { AuditIntegrityController } from './http/integrity.controller';
import { HealthController } from './health/health.controller';
import { HttpTelemetryInterceptor } from './telemetry/http-telemetry.interceptor';

@Module({
  imports: [
    CoreConfigModule.forRoot(resolveRuntimeSettingsPath()),
    CoreSecurityModule.forRoot(),
    CoreDatabaseModule.forRoot(),
    CoreOutboxModule,
    CoreRedisModule
  ],
  controllers: [AuditController, AuditIntegrityController, HealthController],
  providers: [
    AuditRepository,
    AuditService,
    AuditIntegrityService,
    {
      provide: APP_FILTER,
      inject: [RUNTIME_SETTINGS],
      useFactory: (settings: RuntimeSettings) => new D08ExceptionFilter(settings.serviceName, settings.environment, `${settings.serviceName}-${process.pid}`)
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: HttpTelemetryInterceptor
    }
  ]
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationMiddleware).forRoutes('*');
  }
}

export { RedisStreams };