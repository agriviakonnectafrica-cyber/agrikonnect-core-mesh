import { Controller, Get, Inject, Res } from '@nestjs/common';
import { Response } from 'express';
import {
  DatabaseService, Public, RedisStreams, RUNTIME_SETTINGS, RuntimeSettings, VaultClient, metrics
} from '@agrikonnect/core-common';
import { RegistryPolicy } from '../domain/registry-policy';

/**
 * Sondes et métriques — mêmes conventions que CORE-OBS-01 / CORE-MDM-01 / CORE-MDM-02 :
 * `/health/live`, `/health/ready` (PG `AGRIKONNECT_DB_02` + Vault + Redis), `/metrics`.
 */
@Controller()
export class HealthController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(VaultClient) private readonly vault: VaultClient,
    @Inject(RedisStreams) private readonly redis: RedisStreams,
    @Inject(RUNTIME_SETTINGS) private readonly settings: RuntimeSettings,
    @Inject(RegistryPolicy) private readonly policy: RegistryPolicy
  ) {}

  @Get('health/live')
  @Public()
  live(): { status: string; service: string; timestamp: string } {
    return { status: 'UP', service: this.settings.serviceName, timestamp: new Date().toISOString() };
  }

  @Get('health/ready')
  @Public()
  async ready(@Res({ passthrough: true }) response: Response): Promise<Record<string, unknown>> {
    const checks: Record<string, { status: string }> = {};
    const [database, vault, redis] = await Promise.allSettled([this.db.health(), this.vault.health(), this.redis.ping()]);
    checks.postgresql = { status: database.status === 'fulfilled' && database.value ? 'UP' : 'DOWN' };
    checks.vault = { status: vault.status === 'fulfilled' && vault.value ? 'UP' : 'DOWN' };
    checks.redis = { status: redis.status === 'fulfilled' && redis.value ? 'UP' : 'DOWN' };
    const ready = Object.values(checks).every((check) => check.status === 'UP');
    if (!ready) response.status(503);
    return {
      status: ready ? 'UP' : 'DEGRADED',
      service: this.settings.serviceName,
      environment: this.settings.environment,
      checks,
      configuration: {
        pagination: { default: this.policy.paginationDefault, max: this.policy.paginationMax },
        inlinePayloadMaxBytes: this.policy.inlinePayloadMaxBytes,
        objectPayloadMaxBytes: this.policy.objectPayloadMaxBytes,
        idempotencyRetentionMs: this.policy.idempotencyRetentionMs,
        slo: { readP95Ms: this.policy.readSloMs, writeP95Ms: this.policy.writeSloMs }
      }
    };
  }

  @Get('metrics')
  @Public()
  prometheus(@Res() response: Response): void {
    response.setHeader('content-type', 'text/plain; version=0.0.4; charset=utf-8');
    response.send(metrics.render());
  }
}
