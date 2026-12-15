import { Inject, Injectable } from '@nestjs/common';
import { ExternalConfigService, uuidV7 } from '@agrikonnect/core-common';
import { decideRetry, readRetryPolicy, RetryDecision, RetryPolicySnapshot } from '../domain/retry-policy';
import { RelayJobRow } from '../domain/relay.types';
import { RelayRepository } from './relay.repository';
import { OutboxConnector } from '../connector/outbox-connector';
import { loadOutboxSources } from '../connector/outbox-connector';
import { PayloadModeError, PayloadTooLargeError, StreamPublisher } from './stream-publisher';

/**
 * Worker de relais : réclame un lot, publie, décide du sort de chaque job.
 *
 * GARANTIE AT-LEAST-ONCE
 * ----------------------
 * L'ordre des opérations est : réclamation (bail) → publication Redis →
 * écriture du résultat. Une panne entre publication et écriture laisse le job
 * en `PROCESSING` ; à l'expiration du bail il est rejoué, donc publié deux
 * fois. C'est **le comportement attendu** : la déduplication est la
 * responsabilité du consommateur, via `(event_id, consumer_service)` — D09/D10.
 * Le relais ne promet jamais exactly-once.
 *
 * CLASSIFICATION DES ERREURS
 * --------------------------
 * - `PayloadTooLargeError`, `PayloadModeError` : définitives → DLQ immédiate
 *   (rejouer ne changerait rien).
 * - Toute autre erreur (Redis indisponible, timeout, coupure réseau) :
 *   réessayable → `RETRY_SCHEDULED` avec backoff exponentiel jitté, jusqu'à
 *   `max_attempts` ou `max_elapsed`, puis bascule DLQ.
 *
 * Les tentatives sont horodatées AVANT publication et l'échec est enregistré
 * avec `completed_at >= started_at` (CHECK V001).
 */
@Injectable()
export class RelayWorker {
  private running = false;
  private policy?: RetryPolicySnapshot;
  private readonly startedAtByJob = new Map<string, Date>();

  constructor(
    private readonly repository: RelayRepository,
    private readonly publisher: StreamPublisher,
    private readonly config: ExternalConfigService,
    private readonly workerId: string,
    private readonly connectorFactory?: () => OutboxConnector,
    private readonly random: () => number = Math.random
  ) {}

  /**
   * Après qu'un job issu d'une outbox productrice est `DELIVERED`, la ligne
   * d'outbox correspondante est marquée `PUBLISHED` (contrat de transport §2.2).
   * Le connecteur est résolu paresseusement pour ne pas imposer sa présence aux
   * tests unitaires.
   */
  private async markSourcePublished(job: RelayJobRow): Promise<void> {
    const factory = this.connectorFactory ?? RelayWorker.defaultConnectorFactory;
    if (!factory) return;
    try {
      const connector = factory();
      const sources = connector.listSources();
      const source = sources.find((item) => item.sourceService === job.producer_service);
      if (!source) {
        process.stderr.write(`MARK_SKIP no-source producer=${job.producer_service} sources=${sources.map((x) => x.sourceService).join(',')}\n`);
        return;
      }
      const n = await connector.markPublished(source, [job.event_id]);
      if (n === 0) process.stderr.write(`MARK_ZERO event=${job.event_id} source=${source.sourceName}\n`);
    } catch (error) {
      process.stderr.write(`MARK_FAIL event=${job.event_id} ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }

  private retryPolicy(): RetryPolicySnapshot {
    if (!this.policy) this.policy = readRetryPolicy(this.config);
    return this.policy;
  }

  leaseMs(): number {
    return this.config.getDurationMs('core.relay.lease_duration');
  }

  leaseRenewalMs(): number {
    return this.config.getDurationMs('core.relay.lease_renewal');
  }

  maxInFlight(): number {
    return this.config.getInt('core.relay.max_in_flight_per_worker');
  }

  isRunning(): boolean {
    return this.running;
  }

  /**
   * Traite un lot : réclame jusqu'à `limit` jobs et traite chacun.
   * Retourne le détail, utilisé par les tests et la supervision.
   */
  async processBatch(limit?: number): Promise<{
    claimed: number;
    delivered: number;
    retryScheduled: number;
    deadLettered: number;
    outcomes: Array<{ jobId: string; status: string; stream?: string; messageId?: string }>;
  }> {
    const batch = Math.min(limit ?? this.maxInFlight(), this.maxInFlight());
    this.running = true;
    try {
      const jobs = await this.repository.claimBatch({
        workerId: this.workerId,
        leaseMs: this.leaseMs(),
        limit: batch
      });
      let delivered = 0;
      let retryScheduled = 0;
      let deadLettered = 0;
      const outcomes: Array<{ jobId: string; status: string; stream?: string; messageId?: string }> = [];
      for (const job of jobs) {
        const outcome = await this.processJob(job);
        outcomes.push({
          jobId: job.id,
          status: outcome.status,
          ...(outcome.stream ? { stream: outcome.stream } : {}),
          ...(outcome.messageId ? { messageId: outcome.messageId } : {})
        });
        if (outcome.status === 'DELIVERED') delivered += 1;
        else if (outcome.status === 'RETRY_SCHEDULED') retryScheduled += 1;
        else if (outcome.status === 'DEAD_LETTER') deadLettered += 1;
      }
      return { claimed: jobs.length, delivered, retryScheduled, deadLettered, outcomes };
    } finally {
      this.running = false;
    }
  }

  /** Traite un job déjà réclamé (statut `PROCESSING`). */
  async processJob(job: RelayJobRow): Promise<{ status: string; stream?: string; messageId?: string }> {
    const startedAt = new Date();
    const attemptNumber = (await this.repository.attemptCount(job.id)) + 1;
    try {
      const published = await this.publisher.publish(job);
      await this.repository.completeAttempt({
        attemptId: uuidV7(),
        jobId: job.id,
        attemptNumber,
        attemptStatus: 'DELIVERED',
        responseCode: 'STREAM_APPEND_OK',
        errorCode: null,
        errorMessage: null,
        startedAt,
        // delivered_at = emittedAt de l'enveloppe publiée (même instant, prouvable).
        completedAt: published.emittedAt,
        nextRetryAt: null,
        jobStatus: 'DELIVERED',
        jobAvailableAt: new Date()
      });
      this.startedAtByJob.delete(job.id);
      // Marquage de l'outbox productrice APRÈS publication réussie. Un échec de
      // marquage n'annule pas la livraison : le job reste DELIVERED et la ligne
      // sera re-collectée (dédupliquée par delivery_key), donc au pire un
      // doublon côté Redis — conforme à la garantie at-least-once.
      await this.markSourcePublished(job);
      return { status: 'DELIVERED', stream: published.stream, messageId: published.messageId };
    } catch (error) {
      return this.handleFailure(job, attemptNumber, startedAt, error);
    }
  }

  private async handleFailure(
    job: RelayJobRow,
    attemptNumber: number,
    startedAt: Date,
    error: unknown
  ): Promise<{ status: string }> {
    const definitive = error instanceof PayloadTooLargeError || error instanceof PayloadModeError;
    const errorCode = definitive
      ? 'PAYLOAD_NOT_PUBLISHABLE'
      : error instanceof Error && error.name
        ? error.name.toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 64)
        : 'PUBLISH_FAILURE';
    const errorMessage = error instanceof Error ? error.message : String(error);
    const firstStart = this.startedAtByJob.get(job.id) ?? job.created_at ?? startedAt;
    this.startedAtByJob.set(job.id, firstStart);

    let decision: RetryDecision;
    if (definitive) {
      decision = {
        retry: false,
        delayMs: 0,
        nextAttemptAt: new Date().toISOString(),
        nominalDelayMs: 0,
        attempt: attemptNumber,
        reason: 'MAX_ATTEMPTS'
      };
    } else {
      decision = decideRetry(attemptNumber, firstStart, new Date(), this.random, this.retryPolicy());
    }

    if (decision.retry) {
      const nextRetryAt = new Date(decision.nextAttemptAt);
      await this.repository.completeAttempt({
        attemptId: uuidV7(),
        jobId: job.id,
        attemptNumber,
        attemptStatus: 'RETRY_SCHEDULED',
        responseCode: null,
        errorCode,
        errorMessage,
        startedAt,
        completedAt: new Date(),
        nextRetryAt,
        jobStatus: 'RETRY_SCHEDULED',
        jobAvailableAt: nextRetryAt
      });
      return { status: 'RETRY_SCHEDULED' };
    }

    await this.repository.completeAttempt({
      attemptId: uuidV7(),
      jobId: job.id,
      attemptNumber,
      attemptStatus: 'DEAD_LETTER',
      responseCode: null,
      errorCode,
      errorMessage,
      startedAt,
      completedAt: new Date(),
      nextRetryAt: null,
      jobStatus: 'DEAD_LETTER',
      jobAvailableAt: new Date()
    });
    this.startedAtByJob.delete(job.id);
    return { status: 'DEAD_LETTER' };
  }

  /** Fabrique de connecteur par défaut (surchargée par le module Nest). */
  static defaultConnectorFactory?: () => OutboxConnector;

  /** Prolonge les baux des jobs en cours — appelé périodiquement par le planificateur. */
  async renewActiveLeases(jobIds: readonly string[]): Promise<number> {
    let renewed = 0;
    for (const jobId of jobIds) {
      if (await this.repository.renewLease(jobId, this.leaseMs(), this.workerId)) renewed += 1;
    }
    return renewed;
  }
}
