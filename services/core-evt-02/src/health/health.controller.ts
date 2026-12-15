import { Controller, Get, Inject, Res } from '@nestjs/common';
import { Response } from 'express';
import {
  DatabaseService, ExternalConfigService, Public, RedisStreams, RUNTIME_SETTINGS, RuntimeSettings,
  VaultClient, metrics
} from '@agrikonnect/core-common';
import { CollectorService } from '../relay/collector.service';
import { RelayRepository } from '../relay/relay.repository';

/**
 * Sondes et métriques — `/health/live`, `/health/ready`, `/metrics`.
 *
 * Ce ne sont pas des opérations métier : elles n'apparaissent donc pas dans
 * l'OpenAPI `core-evt-02` (qui reste inchangé), au même titre que pour les
 * autres services du CORE-MESH.
 *
 * `/health/ready` expose en plus l'état de collecte (volumétrie en attente par
 * source) et la répartition des jobs par statut : c'est la supervision
 * opérationnelle du relais.
 */
@Controller()
export class HealthController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(VaultClient) private readonly vault: VaultClient,
    @Inject(RedisStreams) private readonly redis: RedisStreams,
    @Inject(RUNTIME_SETTINGS) private readonly settings: RuntimeSettings,
    private readonly repository: RelayRepository,
    private readonly collector: CollectorService,
    private readonly config: ExternalConfigService
  ) {}

  @Get('health/live')
  @Public()
  live(): Record<string, unknown> {
    return { status: 'UP', service: this.settings.serviceName, timestamp: new Date().toISOString() };
  }

  @Get('health/ready')
  @Public()
  async ready(@Res({ passthrough: true }) response: Response): Promise<Record<string, unknown>> {
    const checks: Record<string, { status: string }> = {};
    const [database, vault, redis] = await Promise.allSettled([
      this.db.health(), this.vault.health(), this.redis.ping()
    ]);
    checks.postgresql = { status: database.status === 'fulfilled' && database.value ? 'UP' : 'DOWN' };
    checks.vault = { status: vault.status === 'fulfilled' && vault.value ? 'UP' : 'DOWN' };
    checks.redis = { status: redis.status === 'fulfilled' && redis.value ? 'UP' : 'DOWN' };

    const ready = Object.values(checks).every((check) => check.status === 'UP');
    if (!ready) response.status(503);

    const supervision = await this.supervision().catch(() => ({ unavailable: true }));
    return {
      status: ready ? 'UP' : 'DEGRADED',
      service: this.settings.serviceName,
      environment: this.settings.environment,
      checks,
      relay: supervision,
      configuration: {
        inlinePayloadMaxBytes: this.config.getInt('core.event.inline_payload_max_bytes'),
        objectPayloadMaxBytes: this.config.getInt('core.event.object_payload_max_bytes'),
        leaseDurationMs: this.config.getDurationMs('core.relay.lease_duration'),
        maxInFlightPerWorker: this.config.getInt('core.relay.max_in_flight_per_worker'),
        retryMaxAttempts: this.config.getInt('core.retry.max_attempts')
      }
    };
  }

  /** Supervision consolidée, également utilisée par les tests d'intégration. */
  async supervision(): Promise<Record<string, unknown>> {
    const [counts, pending] = await Promise.all([
      this.repository.statusCounts(),
      this.collector.pendingBySource()
    ]);
    return {
      deliveryStatusCounts: counts,
      pendingBySource: pending,
      totalPending: pending.reduce((sum, item) => sum + item.pending, 0)
    };
  }

  @Get('metrics')
  @Public()
  prometheus(@Res() response: Response): void {
    response.setHeader('content-type', 'text/plain; version=0.0.4; charset=utf-8');
    response.send(metrics.render());
  }
}
