/**
 * Module applicatif CORE-PAY-02 (Payment Webhook Service).
 *
 * Réutilise le socle @agrikonnect/core-common :
 *  - `CoreConfigModule`  : runtime + Vault KV v2 (81 paramètres catalogue) ;
 *  - `CoreSecurityModule`: validation OIDC Keycloak, garde de scopes ;
 *  - `CoreDatabaseModule`: pool PostgreSQL `AGRIKONNECT_DB_01`, schéma
 *    `core_payment_webhook` ;
 *  - `CoreOutboxModule`  : outbox transactionnelle (écriture atomique) ;
 *  - enveloppe d'erreur D08 et métriques Prometheus.
 *
 * Spécificités du service :
 *  - `ProviderCatalog` : catalogue fournisseur DONNÉE EXTERNE (fail-closed) ;
 *  - `SecretResolver`  : `secret_ref` → Vault KV v2, jamais de clé en base ;
 *  - `WebhookAuditTrail` : audit scellé par Vault Transit vers CORE-OBS-01.
 */
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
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
import { WebhookController } from './http/webhook.controller';
import { HealthController } from './health/health.controller';
import { WebhookReceiptService } from './domain/webhook-receipt.service';
import { ProviderCatalog } from './domain/provider-catalog';
import { WebhookRepository } from './persistence/webhook.repository';
import { SecretResolver } from './config/secret-resolver';
import { WebhookAuditTrail } from './audit/webhook-audit-trail';
import { WebhookMetrics } from './telemetry/webhook.metrics';

@Module({
  imports: [
    CoreConfigModule.forRoot(resolveRuntimeSettingsPath()),
    CoreSecurityModule.forRoot(),
    CoreDatabaseModule.forRoot(),
    CoreOutboxModule
  ],
  controllers: [WebhookController, HealthController],
  providers: [
    WebhookReceiptService,
    ProviderCatalog,
    WebhookRepository,
    SecretResolver,
    WebhookAuditTrail,
    WebhookMetrics,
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
    // La capture du corps brut est assurée par le `verify` du parseur JSON
    // global (cf. main.ts) ; le middleware de corrélation s'applique à tout.
    consumer.apply(CorrelationMiddleware).forRoutes('*');
  }
}

void APP_INTERCEPTOR;
