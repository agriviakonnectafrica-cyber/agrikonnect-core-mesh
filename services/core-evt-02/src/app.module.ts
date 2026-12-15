import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import {
  CoreConfigModule, CoreDatabaseModule, CoreOutboxModule, CoreRedisModule, CoreSecurityModule,
  CorrelationMiddleware, D08ExceptionFilter, EXTERNAL_CONFIG, RUNTIME_SETTINGS, RuntimeSettings,
  TransactionalOutbox, resolveRuntimeSettingsPath, readSecretFile, ExternalConfigService
} from '@agrikonnect/core-common';
import { RelayRepository } from './relay/relay.repository';
import { StreamPublisher } from './relay/stream-publisher';
import { RelayWorker } from './relay/relay-worker';
import { CollectorService } from './relay/collector.service';
import { OutboxConnector, loadOutboxSources } from './connector/outbox-connector';
import { RelayEventPublisher } from './outbox/relay-events';
import { RelayAuditTrail } from './audit/relay-audit-trail';
import { RelayController } from './http/relay.controller';
import { HealthController } from './health/health.controller';
import { RelayScheduler } from './scheduler/relay.scheduler';
import { HttpTelemetryInterceptor } from './telemetry/http-telemetry.interceptor';

const OUTBOX_SOURCES_FILE = process.env.CORE_EVT_02_OUTBOX_SOURCES
  ?? `${__dirname}/../../../infra/config/outbox-sources.json`;

@Module({
  imports: [
    CoreConfigModule.forRoot(resolveRuntimeSettingsPath()),
    CoreSecurityModule.forRoot(),
    CoreDatabaseModule.forRoot(),
    CoreOutboxModule,
    CoreRedisModule
  ],
  controllers: [RelayController, HealthController],
  providers: [
    RelayRepository,
    StreamPublisher,
    {
      provide: RelayWorker,
      inject: [RelayRepository, StreamPublisher, EXTERNAL_CONFIG, RUNTIME_SETTINGS, OutboxConnector],
      useFactory: (
        repository: RelayRepository,
        publisher: StreamPublisher,
        config: ExternalConfigService,
        settings: RuntimeSettings,
        connector: OutboxConnector
      ) => {
        // Le worker réutilise le connecteur partagé pour marquer les outbox
        // productrices après publication (aucune connexion supplémentaire).
        RelayWorker.defaultConnectorFactory = () => connector;
        return new RelayWorker(
          repository, publisher, config, `${settings.serviceName}-${process.pid}`, () => connector
        );
      }
    },
    {
      /**
       * Le connecteur d'accès Outbox exige un identifiant dédié, distinct du
       * runtime (isolation SQL). Son mot de passe est lu dans Vault KV v2 :
       * le workspace ne contient jamais de secret.
       */
      provide: OutboxConnector,
      inject: [RUNTIME_SETTINGS],
      useFactory: async (settings: RuntimeSettings) => {
        const sources = loadOutboxSources(OUTBOX_SOURCES_FILE);
        const credentialFile = process.env.CORE_EVT_02_CONNECTOR_PASSWORD_FILE;
        if (!credentialFile) {
          throw new Error('CORE_EVT_02_CONNECTOR_PASSWORD_FILE est obligatoire (aucun secret implicite).');
        }
        return new OutboxConnector(
          {
            host: settings.database.host,
            port: settings.database.port,
            user: process.env.CORE_EVT_02_CONNECTOR_USER ?? 'core_evt_02_outbox_connector',
            password: readSecretFile(credentialFile),
            connectTimeoutMs: settings.database.connectionTimeoutMs,
            statementTimeoutMs: settings.database.statementTimeoutMs,
            applicationName: `${settings.database.applicationName}-connector`
          },
          sources
        );
      }
    },
    CollectorService,
    {
      provide: RelayEventPublisher,
      inject: [TransactionalOutbox, RUNTIME_SETTINGS, EXTERNAL_CONFIG],
      useFactory: (outbox: TransactionalOutbox, settings: RuntimeSettings, config: ExternalConfigService) =>
        new RelayEventPublisher(
          outbox,
          `${settings.serviceName}-${process.pid}`,
          () => config.getInt('core.event.inline_payload_max_bytes')
        )
    },
    RelayAuditTrail,
    RelayScheduler,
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
