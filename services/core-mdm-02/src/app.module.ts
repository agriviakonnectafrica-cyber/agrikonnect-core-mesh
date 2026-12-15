import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import {
  CoreConfigModule, CoreDatabaseModule, CoreOutboxModule, CoreRedisModule, CoreSecurityModule,
  CorrelationMiddleware, D08ExceptionFilter, RUNTIME_SETTINGS, RuntimeSettings, TransactionalOutbox,
  resolveRuntimeSettingsPath
} from '@agrikonnect/core-common';
import { MappingRepository } from './mapping/mapping.repository';
import { MappingPolicy } from './domain/mapping-policy';
import { MappingService } from './mapping/mapping.service';
import { ResolutionService } from './mapping/resolution.service';
import { HistoryService } from './mapping/history.service';
import { NamespaceService } from './namespace/namespace.service';
import { NamespacePolicyTable } from './namespace/namespace-policy-table';
import { MappingEventPublisher } from './outbox/mapping-events';
import { MappingAuditTrail } from './audit/mapping-audit-trail';
import {
  IdentifierMappingController, IdentifierResolutionController
} from './http/identifier-mapping.controller';
import {
  IdentifierMappingHistoryController, IdentifierMappingValidationController
} from './http/identifier-history.controller';
import { IdentifierNamespaceController } from './http/identifier-namespace.controller';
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
    IdentifierNamespaceController,
    IdentifierMappingController,
    IdentifierResolutionController,
    IdentifierMappingHistoryController,
    IdentifierMappingValidationController,
    HealthController
  ],
  providers: [
    MappingRepository,
    MappingPolicy,
    NamespacePolicyTable,
    {
      provide: MappingEventPublisher,
      inject: [TransactionalOutbox, RUNTIME_SETTINGS],
      useFactory: (outbox: TransactionalOutbox, settings: RuntimeSettings) =>
        new MappingEventPublisher(outbox, `${settings.serviceName}-${process.pid}`)
    },
    {
      provide: APP_FILTER,
      inject: [RUNTIME_SETTINGS],
      useFactory: (settings: RuntimeSettings) =>
        new D08ExceptionFilter(settings.serviceName, settings.environment, `${settings.serviceName}-${process.pid}`)
    },
    { provide: APP_INTERCEPTOR, useClass: HttpTelemetryInterceptor },
    MappingAuditTrail,
    MappingService,
    ResolutionService,
    HistoryService,
    NamespaceService
  ]
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationMiddleware).forRoutes('*');
  }
}
