/**
 * Module applicatif CORE-INT-01 (External Integration Service).
 *
 * Réutilise le socle @agrikonnect/core-common :
 *  - `CoreConfigModule`   : runtime + Vault KV v2 (81 paramètres catalogue) ;
 *  - `CoreSecurityModule` : validation OIDC Keycloak, garde de scopes global ;
 *  - `CoreDatabaseModule` : pool PostgreSQL **AGRIKONNECT_DB_02**, schéma
 *    `core_external_integration` ;
 *  - `CoreOutboxModule`   : outbox transactionnelle (écriture atomique) ;
 *  - enveloppe d'erreur D08 et métriques Prometheus.
 *
 * Spécificités du service :
 *  - `IntegrationService`    : définitions, connecteurs, transformations,
 *    exécutions, bail atomique, retry/DLQ, résultats partiels ;
 *  - `IntegrationRepository`: accès SQL strictement intra-schéma ;
 *  - `IntegrationAuditTrail`: audit scellé par Vault Transit vers CORE-OBS-01.
 */
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import {
  CoreConfigModule,
  CoreDatabaseModule,
  CoreOutboxModule,
  CoreSecurityModule,
  CorrelationMiddleware,
  D08ExceptionFilter,
  RUNTIME_SETTINGS,
  RuntimeSettings,
  resolveRuntimeSettingsPath
} from '@agrikonnect/core-common';
import { IntegrationController } from './http/integration.controller';
import { HealthController } from './health/health.controller';
import { IntegrationService } from './domain/integration.service';
import { IntegrationRepository } from './persistence/integration.repository';
import { IntegrationAuditTrail } from './audit/integration-audit-trail';
import { IntegrationMetrics } from './telemetry/integration.metrics';

@Module({
  imports: [
    CoreConfigModule.forRoot(resolveRuntimeSettingsPath()),
    CoreSecurityModule.forRoot(),
    CoreDatabaseModule.forRoot(),
    CoreOutboxModule
  ],
  controllers: [IntegrationController, HealthController],
  providers: [
    IntegrationService,
    IntegrationRepository,
    IntegrationAuditTrail,
    IntegrationMetrics,
    {
      provide: APP_FILTER,
      inject: [RUNTIME_SETTINGS],
      useFactory: (settings: RuntimeSettings) =>
        new D08ExceptionFilter(settings.serviceName, settings.environment, `${settings.serviceName}-${process.pid}`)
    }
  ]
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationMiddleware).forRoutes('*');
  }
}
