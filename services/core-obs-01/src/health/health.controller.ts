import { Controller, Get, Inject, Res } from '@nestjs/common';
import { Response } from 'express';
import {
  DatabaseService, Public, RUNTIME_SETTINGS, RedisStreams, RuntimeSettings, VaultClient, metrics
} from '@agrikonnect/core-common';

@Controller()
export class HealthController {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(VaultClient) private readonly vault: VaultClient,
    @Inject(RedisStreams) private readonly redis: RedisStreams,
    @Inject(RUNTIME_SETTINGS) private readonly settings: RuntimeSettings
  ) {}

  @Get('health/live')
  @Public()
  live(): { status: string; service: string; timestamp: string } {
    return { status: 'UP', service: this.settings.serviceName, timestamp: new Date().toISOString() };
  }

  @Get('health/ready')
  @Public()
  async ready(@Res({ passthrough: true }) response: Response): Promise<Record<string, unknown>> {
    const [database, vault, redis] = await Promise.allSettled([
      this.database.health(), this.vault.health(), this.redis.ping()
    ]);
    const dependencies = {
      postgresql: database.status === 'fulfilled' ? 'UP' : 'DOWN',
      vault: vault.status === 'fulfilled' && vault.value ? 'UP' : 'DOWN',
      redis: redis.status === 'fulfilled' && redis.value ? 'UP' : 'DOWN'
    };
    const ready = Object.values(dependencies).every((status) => status === 'UP');
    if (!ready) response.status(503);
    return { status: ready ? 'UP' : 'DEGRADED', service: this.settings.serviceName, dependencies, timestamp: new Date().toISOString() };
  }

  @Get('metrics')
  @Public()
  prometheus(@Res() response: Response): void {
    response.setHeader('content-type', 'text/plain; version=0.0.4; charset=utf-8');
    response.send(metrics.render());
  }
}