import { Controller, Get, Inject, Res } from '@nestjs/common';
import { Response } from 'express';
import { DatabaseService, ExternalConfigService, Public, VaultClient, metrics } from '@agrikonnect/core-common';

/**
 * Sondes et métriques — `/health/live`, `/health/ready`, `/metrics`.
 *
 * Ce ne sont pas des opérations métier : elles n'apparaissent pas dans
 * l'OpenAPI `core-pay-01` (inchangé), au même titre que dans les autres
 * services du CORE-MESH.
 *
 * `/health/ready` vérifie les dépendances RÉELLES : PostgreSQL et Vault.
 * (PAY-01 ne consomme pas Redis en écriture : l'outbox est en base.)
 * Aucune sonde ne masque une indisponibilité.
 */
@Controller()
export class HealthController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(VaultClient) private readonly vault: VaultClient,
    private readonly config: ExternalConfigService
  ) {}

  @Get('health/live')
  @Public()
  live(): { status: string } {
    return { status: 'UP' };
  }

  @Get('health/ready')
  @Public()
  async ready(@Res({ passthrough: true }) res: Response): Promise<Record<string, unknown>> {
    const checks: Record<string, string> = {};
    let ok = true;

    try {
      await this.db.query('SELECT 1');
      checks.postgresql = 'UP';
    } catch {
      checks.postgresql = 'DOWN';
      ok = false;
    }

    try {
      checks.vault = (await this.vault.health()) ? 'UP' : 'DOWN';
      if (checks.vault === 'DOWN') ok = false;
    } catch {
      checks.vault = 'DOWN';
      ok = false;
    }

    res.status(ok ? 200 : 503);
    return { status: ok ? 'UP' : 'DOWN', checks };
  }

  @Get('metrics')
  @Public()
  async prometheus(@Res() res: Response): Promise<void> {
    const body = await metrics.render();
    res.type('text/plain; version=0.0.4; charset=utf-8').send(body);
  }
}
