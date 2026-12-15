import { Controller, Get, Inject, Res } from '@nestjs/common';
import { Response } from 'express';
import {
  DatabaseService, Public, RedisStreams, RUNTIME_SETTINGS, RuntimeSettings, VaultClient, metrics
} from '@agrikonnect/core-common';
import { MappingPolicy } from '../domain/mapping-policy';
import { NamespacePolicyTable } from '../namespace/namespace-policy-table';

/**
 * Sondes et métriques — mêmes conventions que CORE-OBS-01 / CORE-MDM-01 :
 * `/health/live`, `/health/ready` (PG + Vault + Redis), `/metrics` Prometheus.
 */
@Controller()
export class HealthController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(VaultClient) private readonly vault: VaultClient,
    @Inject(RedisStreams) private readonly redis: RedisStreams,
    @Inject(RUNTIME_SETTINGS) private readonly settings: RuntimeSettings,
    private readonly policy: MappingPolicy,
    private readonly namespacePolicies: NamespacePolicyTable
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
        conflictTargetBusinessDays: this.policy.conflictTargetBusinessDays,
        importMaxRows: this.policy.importMaxRows,
        pagination: this.policy.paginationDefaults,
        namespacePolicies: this.namespacePolicies.size,
        slo: this.policy.slo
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
