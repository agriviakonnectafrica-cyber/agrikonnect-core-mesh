import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import {
  CoreConfigModule, CoreDatabaseModule, CoreOutboxModule, CoreRedisModule, CoreSecurityModule,
  CorrelationMiddleware, D08ExceptionFilter, RUNTIME_SETTINGS, RuntimeSettings, TransactionalOutbox,
  resolveRuntimeSettingsPath
} from '@agrikonnect/core-common';
import { RegistryRepository } from './registry/registry.repository';
import { RegistryPolicy } from './domain/registry-policy';
import { DefinitionService } from './registry/definition.service';
import { SchemaVersionService } from './registry/schema-version.service';
import { RegistrationService } from './registry/registration.service';
import { RegistryEventPublisher } from './outbox/registry-events';
import { RegistryAuditTrail } from './audit/registry-audit-trail';
import { EventDefinitionController } from './http/event-definition.controller';
import { EventSchemaVersionController } from './http/event-schema.controller';
import { RegistrationController } from './http/registration.controller';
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
  controllers: [
    EventDefinitionController,
    EventSchemaVersionController,
    RegistrationController,
    HealthController
  ],
  providers: [
    RegistryRepository,
    RegistryPolicy,
    {
      provide: RegistryEventPublisher,
      inject: [TransactionalOutbox, RUNTIME_SETTINGS],
      useFactory: (outbox: TransactionalOutbox, settings: RuntimeSettings) =>
        new RegistryEventPublisher(outbox, `${settings.serviceName}-${process.pid}`)
    },
    {
      provide: APP_FILTER,
      inject: [RUNTIME_SETTINGS],
      useFactory: (settings: RuntimeSettings) =>
        new D08ExceptionFilter(settings.serviceName, settings.environment, `${settings.serviceName}-${process.pid}`)
    },
    { provide: APP_INTERCEPTOR, useClass: HttpTelemetryInterceptor },
    RegistryAuditTrail,
    DefinitionService,
    SchemaVersionService,
    RegistrationService
  ]
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationMiddleware).forRoutes('*');
  }
}
