import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import {
  CoreConfigModule, CoreDatabaseModule, CoreOutboxModule, CoreRedisModule, CoreSecurityModule,
  CorrelationMiddleware, D08ExceptionFilter, IdempotencyService, RUNTIME_SETTINGS, RuntimeSettings,
  TransactionalOutbox, resolveRuntimeSettingsPath
} from '@agrikonnect/core-common';
import { ReferenceRepository } from './domain/reference.repository';
import { MdmPolicy } from './domain/mdm-policy';
import { ReferenceDomainService } from './domain/reference-domain.service';
import { ReferenceVersionService } from './version/reference-version.service';
import { ReferenceItemService } from './item/reference-item.service';
import { ReferenceHistoryService } from './history/reference-history.service';
import { MdmAuditTrail } from './history/mdm-audit-trail';
import { PublishedReferenceCache } from './cache/published-cache';
import { ReferenceEventPublisher } from './outbox/reference-events';
import { ReferenceDomainController } from './http/reference-domain.controller';
import { ReferenceItemController } from './http/reference-item.controller';
import { ReferenceHistoryController } from './http/reference-history.controller';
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
    ReferenceDomainController,
    ReferenceItemController,
    ReferenceHistoryController,
    HealthController
  ],
  providers: [
    ReferenceRepository,
    MdmPolicy,
    PublishedReferenceCache,
    MdmAuditTrail,
    {
      provide: ReferenceEventPublisher,
      inject: [TransactionalOutbox, RUNTIME_SETTINGS],
      useFactory: (outbox: TransactionalOutbox, settings: RuntimeSettings) =>
        new ReferenceEventPublisher(outbox, `${settings.serviceName}-${process.pid}`)
    },
    ReferenceDomainService,
    ReferenceVersionService,
    ReferenceItemService,
    ReferenceHistoryService,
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

export type { IdempotencyService };
