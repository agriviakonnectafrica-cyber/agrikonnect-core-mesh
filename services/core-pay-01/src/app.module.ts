/**
 * Module applicatif CORE-PAY-01 (Payment Connector Service).
 *
 * Réutilise le socle commun @agrikonnect/core-common :
 *  - `CoreConfigModule`  : runtime + Vault KV v2 (81 paramètres catalogue) ;
 *  - `CoreSecurityModule`: validation OIDC Keycloak, garde de scopes ;
 *  - `CoreDatabaseModule`: pool PostgreSQL `AGRIKONNECT_DB_01`, schéma
 *    `core_payment_connector` ;
 *  - `CoreOutboxModule`  : outbox transactionnelle (écriture atomique) ;
 *  - enveloppe d'erreur D08 et métriques Prometheus.
 */
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import {
  CoreConfigModule,
  CoreDatabaseModule,
  CoreOutboxModule,
  CoreSecurityModule,
  CorrelationMiddleware,
  D08ExceptionFilter,
  RUNTIME_SETTINGS,
  RuntimeSettings,
  TransactionalOutbox,
  resolveRuntimeSettingsPath
} from '@agrikonnect/core-common';
import { PaymentController } from './http/payment.controller';
import { HealthController } from './health/health.controller';
import { PaymentOperationService } from './domain/operation.service';
import { ProviderCatalogService } from './domain/provider-catalog.service';
import { PaymentOperationRepository } from './persistence/operation.repository';
import { InteractionRepository } from './persistence/interaction.repository';
import { SecretResolver } from './config/secret-resolver';
import { PaymentAuditTrail } from './audit/payment-audit-trail';
import { PaymentMetrics } from './telemetry/payment.metrics';
import { HttpProviderAdapter } from './provider/provider-port';
import { HttpTelemetryInterceptor } from './telemetry/http-telemetry.interceptor';

@Module({
  imports: [
    CoreConfigModule.forRoot(resolveRuntimeSettingsPath()),
    CoreSecurityModule.forRoot(),
    CoreDatabaseModule.forRoot(),
    CoreOutboxModule
  ],
  controllers: [PaymentController, HealthController],
  providers: [
    PaymentOperationService,
    ProviderCatalogService,
    PaymentOperationRepository,
    InteractionRepository,
    SecretResolver,
    PaymentAuditTrail,
    PaymentMetrics,
    TransactionalOutbox,
    {
      // Adaptateur fournisseur HTTP par défaut (exploitation).
      // Les suites d'intégration substituent explicitement l'adaptateur
      // contrôlé via `overrideProvider('PAYMENT_PROVIDER_ADAPTER')`.
      provide: 'PAYMENT_PROVIDER_ADAPTER',
      useFactory: () => new HttpProviderAdapter()
    },
    {
      provide: APP_FILTER,
      inject: [RUNTIME_SETTINGS],
      useFactory: (settings: RuntimeSettings) =>
        new D08ExceptionFilter(settings.serviceName, settings.environment, `${settings.serviceName}-${process.pid}`)
    },
    { provide: APP_INTERCEPTOR, useClass: HttpTelemetryInterceptor }
  ]
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationMiddleware).forRoutes('*');
  }
}
