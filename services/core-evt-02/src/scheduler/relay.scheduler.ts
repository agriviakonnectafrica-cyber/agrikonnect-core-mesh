import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { SafeLogger, ExternalConfigService } from '@agrikonnect/core-common';
import { CollectorService } from '../relay/collector.service';
import { RelayWorker } from '../relay/relay-worker';

/**
 * Ordonnanceur du relais : boucle unique, cadencée par un paramètre externe.
 *
 * Le cycle est : collecte (Outbox → jobs) puis relais (jobs → Redis). Les deux
 * étapes sont indépendantes et idempotentes : une collecte qui échoue n'empêche
 * pas le relais de progresser, et inversement.
 *
 * CONCURRENCE ENTRE WORKERS
 * -------------------------
 * Plusieurs instances peuvent tourner simultanément : `claimBatch` garantit des
 * lots disjoints (`FOR UPDATE SKIP LOCKED`), il n'y a donc aucun verrou
 * applicatif à maintenir. L'échelle est horizontale sans coordination.
 */
@Injectable()
export class RelayScheduler implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private busy = false;
  private stopped = false;
  private readonly logger: SafeLogger;
  readonly cycles: Array<{
    at: string;
    collected: number;
    ingested: number;
    claimed: number;
    delivered: number;
    retryScheduled: number;
    deadLettered: number;
  }> = [];

  constructor(
    private readonly collector: CollectorService,
    private readonly worker: RelayWorker,
    private readonly config: ExternalConfigService
  ) {
    this.logger = new SafeLogger('CORE-EVT-02', 'INFO');
  }

  onModuleInit(): void {
    if (process.env.CORE_EVT_02_DISABLE_SCHEDULER === 'true') {
      this.logger.log('Ordonnanceur désactivé par configuration (tests unitaires).');
      return;
    }
    const interval = this.collector.collectIntervalMs();
    this.timer = setInterval(() => { void this.tick(); }, interval);
    this.timer.unref?.();
    this.logger.log(`Ordonnanceur démarré (cadence ${interval} ms).`);
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
  }

  /** Un cycle complet : collecte de toutes les sources puis relais. */
  async tick(): Promise<void> {
    if (this.busy || this.stopped) return;
    this.busy = true;
    try {
      const collected = await this.collector.collectAll();
      const relay = await this.worker.processBatch();
      this.cycles.push({
        at: new Date().toISOString(),
        collected: collected.reduce((sum, item) => sum + item.read, 0),
        ingested: collected.reduce((sum, item) => sum + item.ingested, 0),
        claimed: relay.claimed,
        delivered: relay.delivered,
        retryScheduled: relay.retryScheduled,
        deadLettered: relay.deadLettered
      });
      if (this.cycles.length > 200) this.cycles.splice(0, this.cycles.length - 200);
    } catch (error) {
      this.logger.error(`Cycle de relais en échec : ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.busy = false;
    }
  }

  /** Force un cycle immédiat (tests, exploitation). */
  async runOnce(): Promise<void> {
    await this.tick();
  }

  lastCycles(limit = 10): Array<Record<string, unknown>> {
    return this.cycles.slice(-limit) as unknown as Array<Record<string, unknown>>;
  }

  maxInFlight(): number {
    return this.config.getInt('core.relay.max_in_flight_per_worker');
  }
}
