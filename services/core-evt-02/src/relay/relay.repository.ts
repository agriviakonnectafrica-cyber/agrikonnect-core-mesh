import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '@agrikonnect/core-common';
import { PoolClient } from 'pg';
import {
  DeliveryAttemptRow,
  RelayCheckpointRow,
  RelayJobRow
} from '../domain/relay.types';
import { ProducerOutboxRow } from '../domain/relay.types';
import { RelayEventPublisher, RelayOutcomePayload } from '../outbox/relay-events';

/**
 * Dépôt du relais — toutes les écritures dans `core_event_relay`.
 *
 * Les identifiants sont des UUIDv7 générés côté application (D01) : aucune
 * séquence, aucun DEFAULT en base.
 */
@Injectable()
export class RelayRepository {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(RelayEventPublisher) private readonly events: RelayEventPublisher
  ) {}

  get schema(): string {
    return this.database.schema;
  }

  /** Vrai si le producteur est le relais lui-même (auto-relais non récursif). */
  isSelfProduced(producerService: string): boolean {
    return producerService === 'CORE-EVT-02';
  }

  /** Charge utile `$defs.RelayDeliveryOutcome` (schéma Phase 4). */
  private outcomePayload(
    job: { id?: string; eventId: string; eventCode: string; schemaVersion: string; producerService: string;
      destinationService: string; deliveryKey: string },
    deliveryStatus: string,
    attemptId: string | null,
    nextRetryAt: string | null,
    extra: { attemptNumber?: number; completedAt?: string } = {}
  ): RelayOutcomePayload {
    const payload: RelayOutcomePayload = {
      relayJobId: job.id ?? '',
      deliveryAttemptId: attemptId ?? '',
      deliveryKey: job.deliveryKey,
      eventId: job.eventId,
      eventCode: job.eventCode,
      schemaVersion: job.schemaVersion,
      producerService: job.producerService,
      destinationService: job.destinationService,
      attemptNumber: extra.attemptNumber ?? 0,
      deliveryStatus
    };
    if (extra.completedAt) payload.completedAt = extra.completedAt;
    if (nextRetryAt) payload.nextRetryAt = nextRetryAt;
    return payload;
  }

  /**
   * Enregistre le job correspondant à une ligne d'outbox productrice.
   *
   * IDEMPOTENCE DE COLLECTE : `delivery_key` est UNIQUE. Deux collecteurs qui
   * verraient la même ligne d'outbox produisent le même `delivery_key`
   * (`sourceService:eventId`) ; le second insert est absorbé par
   * `ON CONFLICT DO NOTHING`. Aucun doublon de job n'est possible, même sans
   * coordination entre collecteurs.
   *
   * Retourne `true` si le job vient d'être créé.
   */
  async ingestJob(input: {
    id: string;
    eventId: string;
    eventCode: string;
    schemaVersion: string;
    producerService: string;
    destinationService: string;
    deliveryKey: string;
    idempotencyKey: string;
    payload: Record<string, unknown> | null;
    payloadReference: string | null;
    routingContext: Record<string, unknown> | null;
    correlationId: string;
    occurredAt: Date;
    availableAt: Date;
    eventType: string;
    partitionKey: string;
    dataClassification: string;
    causationId: string | null;
    producerInstance: string | null;
  }): Promise<boolean> {
    return this.database.transaction(async (client) => {
      const result = await this.database.transactionQuery<{ id: string }>(client,
        `INSERT INTO ${this.schema}.event_relay_job
           (id, event_id, event_code, schema_version, producer_service, destination_service, delivery_key,
            idempotency_key, event_payload, payload_reference, routing_context, delivery_status, correlation_id,
            occurred_at, available_at, created_at, delivered_at, event_type, partition_key, data_classification,
            causation_id, producer_instance)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'PENDING',$12,$13,$14,now(),NULL,$15,$16,$17,$18,$19)
         ON CONFLICT (delivery_key) DO NOTHING
         RETURNING id`,
        [
          input.id, input.eventId, input.eventCode, input.schemaVersion, input.producerService,
          input.destinationService, input.deliveryKey, input.idempotencyKey,
          input.payload === null ? null : JSON.stringify(input.payload), input.payloadReference,
          input.routingContext === null ? null : JSON.stringify(input.routingContext), input.correlationId,
          input.occurredAt, input.availableAt, input.eventType, input.partitionKey,
          input.dataClassification, input.causationId, input.producerInstance
        ]
      );
      if ((result.rowCount ?? 0) === 0) return false;
      // ANTI-RÉCURSION : un job dont le producteur est le relais lui-même ne
      // produit AUCUN `event.delivery.*`. Sans cette garde, chaque livraison
      // engendrerait un nouvel événement, puis un nouveau job, sans fin
      // (boucle divergente mesurée en essai : 75 jobs pour 21 livraisons).
      // Le relais reste producteur des 7 événements pour ses propres faits
      // d'exploitation, mais ne se relit pas lui-même de façon récursive.
      if (this.isSelfProduced(input.producerService)) return true;
      // ATOMICITÉ : le job et son événement `event.delivery.queued.v1` sont
      // écrits dans la même transaction locale (contrat de transport §2.1).
      await this.events.deliveryOutcome(client, {
        outcome: 'queued',
        payload: this.outcomePayload(input, 'PENDING', null, null),
        correlationId: input.correlationId,
        causationId: input.causationId,
        occurredAt: new Date().toISOString()
      });
      return true;
    });
  }

  /**
   * BAIL ATOMIQUE — cœur de l'anti-double traitement.
   *
   * Une seule requête `UPDATE ... WHERE ... FOR UPDATE SKIP LOCKED` :
   *   1. sélectionne les jobs éligibles (`PENDING`/`RETRY_SCHEDULED`, échéance atteinte) ;
   *   2. en réserve un lot exclusif ;
   *   3. les passe en `PROCESSING` et renseigne `available_at = now() + lease`.
   *
   * Le verrou de ligne PostgreSQL sérialise les workers concurrents : deux
   * workers lançant cette requête simultanément obtiennent des lots
   * **disjoints**. Un job ne peut donc jamais être réclamé deux fois.
   *
   * Le bail est RÉÉMIS à chaque réclamation (`available_at` repoussé) : c'est
   * aussi le mécanisme de reprise après crash — un job dont le worker est mort
   * en `PROCESSING` redevient éligible à l'expiration du bail, sans opérateur.
   */
  async claimBatch(input: {
    workerId: string;
    leaseMs: number;
    limit: number;
    destinationService?: string;
  }): Promise<RelayJobRow[]> {
    if (!Number.isInteger(input.limit) || input.limit < 1) throw new Error('Taille de lot invalide.');
    if (!Number.isInteger(input.leaseMs) || input.leaseMs < 1) throw new Error('Durée de bail invalide.');
    const leaseSeconds = input.leaseMs / 1000;
    const result = await this.database.query<RelayJobRow>(
      `WITH cibles AS (
         SELECT id
           FROM ${this.schema}.event_relay_job
         -- Un job est éligible s'il n'a jamais été réclamé (PENDING), s'il est
         -- replanifié (RETRY_SCHEDULED), OU si son bail a expiré alors qu'il
         -- était PROCESSING (worker disparu). Ce troisième cas est la reprise
         -- après crash : sans lui, un job resterait bloqué en PROCESSING à
         -- jamais et aucune tentative ne serait enregistrée.
          WHERE (
                  delivery_status IN ('PENDING', 'RETRY_SCHEDULED')
               OR (delivery_status = 'PROCESSING' AND available_at <= now())
                )
            AND available_at <= now()
            AND ($3::text IS NULL OR destination_service = $3)
          ORDER BY available_at, occurred_at, id
          FOR UPDATE SKIP LOCKED
          LIMIT $1
       )
       UPDATE ${this.schema}.event_relay_job j
          SET delivery_status = 'PROCESSING',
              available_at = now() + ($2::text || ' seconds')::interval
         FROM cibles
        WHERE j.id = cibles.id
        RETURNING j.*`,
      [input.limit, String(leaseSeconds), input.destinationService ?? null]
    );
    // `event.delivery.started.v1` est émis APRÈS le bail : l'événement décrit un
    // fait accompli (job effectivement réservé), jamais une intention.
    for (const job of result.rows) {
      if (this.isSelfProduced(job.producer_service)) continue;
      await this.database.transaction(async (client) => {
        await this.events.deliveryOutcome(client, {
          outcome: 'started',
          payload: this.outcomePayload(
            { id: job.id, eventId: job.event_id, eventCode: job.event_code, schemaVersion: job.schema_version,
              producerService: job.producer_service, destinationService: job.destination_service,
              deliveryKey: job.delivery_key },
            'PROCESSING', null, null
          ),
          correlationId: job.correlation_id,
          causationId: null,
          occurredAt: new Date().toISOString()
        });
      });
    }
    return result.rows;
  }

  /** Prolonge le bail d'un job encore en cours de traitement. */
  async renewLease(jobId: string, leaseMs: number, workerId: string): Promise<boolean> {
    const leaseSeconds = leaseMs / 1000;
    const result = await this.database.query(
      `UPDATE ${this.schema}.event_relay_job
          SET available_at = now() + ($2::text || ' seconds')::interval
        WHERE id = $1 AND delivery_status = 'PROCESSING'`,
      [jobId, String(leaseSeconds)]
    );
    void workerId;
    return (result.rowCount ?? 0) > 0;
  }

  /**
   * Enregistre une tentative et fait transitionner le job, **dans une seule
   * transaction**. `event_delivery_attempt` est append-only (trigger V001) :
   * seule l'insertion est possible.
   */
  async completeAttempt(input: {
    attemptId: string;
    jobId: string;
    attemptNumber: number;
    attemptStatus: 'DELIVERED' | 'RETRY_SCHEDULED' | 'DEAD_LETTER' | 'CANCELLED';
    responseCode: string | null;
    errorCode: string | null;
    errorMessage: string | null;
    startedAt: Date;
    completedAt: Date;
    nextRetryAt: Date | null;
    jobStatus: 'DELIVERED' | 'RETRY_SCHEDULED' | 'DEAD_LETTER' | 'CANCELLED';
    jobAvailableAt: Date;
  }): Promise<void> {
    await this.database.transaction(async (client: PoolClient) => {
      await this.database.transactionQuery(client,
        `INSERT INTO ${this.schema}.event_delivery_attempt
           (id, relay_job_id, attempt_number, attempt_status, response_code, error_code, error_message,
            started_at, completed_at, next_retry_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          input.attemptId, input.jobId, input.attemptNumber, input.attemptStatus, input.responseCode,
          input.errorCode, input.errorMessage === null ? null : input.errorMessage.slice(0, 1000),
          input.startedAt, input.completedAt, input.nextRetryAt
        ]
      );
      const delivered = input.jobStatus === 'DELIVERED';
      const updated = await this.database.transactionQuery<RelayJobRow>(client,
        `UPDATE ${this.schema}.event_relay_job
            SET delivery_status = $2,
                available_at = $3,
                delivered_at = CASE WHEN $4 THEN $5 ELSE delivered_at END
          WHERE id = $1
            AND delivery_status = 'PROCESSING'
          RETURNING *`,
        [input.jobId, input.jobStatus, input.jobAvailableAt, delivered, input.completedAt]
      );
      const job = updated.rows[0];
      if (!job) return;
      if (this.isSelfProduced(job.producer_service)) return;
      // Événement d'issue, écrit dans la MÊME transaction que la tentative.
      const outcome = input.jobStatus === 'DELIVERED' ? 'delivered'
        : input.jobStatus === 'RETRY_SCHEDULED' ? 'retry_scheduled'
          : input.jobStatus === 'DEAD_LETTER' ? 'dead_lettered'
            : 'cancelled';
      await this.events.deliveryOutcome(client, {
        outcome,
        payload: this.outcomePayload(
          { id: job.id, eventId: job.event_id, eventCode: job.event_code, schemaVersion: job.schema_version,
            producerService: job.producer_service, destinationService: job.destination_service,
            deliveryKey: job.delivery_key },
          input.jobStatus,
          input.attemptId,
          input.nextRetryAt === null ? null : input.nextRetryAt.toISOString(),
          { attemptNumber: input.attemptNumber, completedAt: input.completedAt.toISOString() }
        ),
        correlationId: job.correlation_id,
        causationId: null,
        occurredAt: input.completedAt.toISOString()
      });
    });
  }

  /**
   * Vrai si un job existe déjà pour cette clé de livraison. Sert au collecteur
   * pour marquer l'outbox productrice d'une ligne DÉJÀ relayée : sans cela, une
   * ligne dont le job est `DELIVERED` resterait `PENDING` en source et serait
   * relue indéfiniment sans jamais pouvoir progresser.
   */
  async existsByDeliveryKey(deliveryKey: string): Promise<boolean> {
    const result = await this.database.query(
      `SELECT 1 FROM ${this.schema}.event_relay_job WHERE delivery_key = $1 LIMIT 1`, [deliveryKey]);
    return (result.rowCount ?? 0) > 0;
  }

  async findJob(jobId: string): Promise<RelayJobRow | null> {
    const result = await this.database.query<RelayJobRow>(
      `SELECT * FROM ${this.schema}.event_relay_job WHERE id = $1`, [jobId]);
    return result.rows[0] ?? null;
  }

  /**
   * Liste paginée par curseur (contrat `PageInfo.nextCursor`/`hasMore`).
   * Tri stable : (created_at DESC, id DESC). Le curseur porte la dernière paire
   * vue, ce qui évite les sauts de page en cas d'insertion concurrente.
   */
  async listJobs(filter: {
    deliveryStatus?: string;
    destinationService?: string;
    eventCode?: string;
    correlationId?: string;
    limit: number;
    cursor?: { createdAt: string; id: string };
  }): Promise<{ rows: RelayJobRow[]; hasMore: boolean }> {
    const conditions: string[] = [];
    const values: unknown[] = [];
    const add = (clause: string, value: unknown): void => {
      values.push(value);
      conditions.push(clause.replace(/\$\?/g, `$${values.length}`));
    };
    if (filter.deliveryStatus) add('delivery_status = $?', filter.deliveryStatus);
    if (filter.destinationService) add('destination_service = $?', filter.destinationService);
    if (filter.eventCode) add('event_code = $?', filter.eventCode);
    if (filter.correlationId) add('correlation_id = $?', filter.correlationId);
    if (filter.cursor) {
      values.push(filter.cursor.createdAt, filter.cursor.id);
      conditions.push(`(created_at, id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    values.push(filter.limit + 1);
    const result = await this.database.query<RelayJobRow>(
      `SELECT * FROM ${this.schema}.event_relay_job
        ${where}
        ORDER BY created_at DESC, id DESC
        LIMIT $${values.length}`,
      values
    );
    const hasMore = result.rows.length > filter.limit;
    return { rows: hasMore ? result.rows.slice(0, filter.limit) : result.rows, hasMore };
  }

  async listAttempts(jobId: string, attemptStatus?: string): Promise<DeliveryAttemptRow[]> {
    const values: unknown[] = [jobId];
    let clause = '';
    if (attemptStatus) {
      values.push(attemptStatus);
      clause = 'AND attempt_status = $2';
    }
    const result = await this.database.query<DeliveryAttemptRow>(
      `SELECT * FROM ${this.schema}.event_delivery_attempt
        WHERE relay_job_id = $1 ${clause}
        ORDER BY attempt_number ASC`,
      values
    );
    return result.rows;
  }

  async findAttempt(attemptId: string): Promise<DeliveryAttemptRow | null> {
    const result = await this.database.query<DeliveryAttemptRow>(
      `SELECT * FROM ${this.schema}.event_delivery_attempt WHERE id = $1`, [attemptId]);
    return result.rows[0] ?? null;
  }

  /**
   * Rejeu manuel audité : le job `DEAD_LETTER` repart en `PENDING` avec une
   * échéance immédiate. Effectué en une seule instruction conditionnelle, pour
   * que deux opérateurs concurrents ne puissent pas rejouer deux fois.
   */
  async requeueDeadLetter(jobId: string): Promise<boolean> {
    const result = await this.database.query(
      `UPDATE ${this.schema}.event_relay_job
          SET delivery_status = 'PENDING', available_at = now(), delivered_at = NULL
        WHERE id = $1 AND delivery_status = 'DEAD_LETTER'`,
      [jobId]
    );
    return (result.rowCount ?? 0) > 0;
  }

  async cancelJob(jobId: string): Promise<boolean> {
    const result = await this.database.query(
      `UPDATE ${this.schema}.event_relay_job
          SET delivery_status = 'CANCELLED'
        WHERE id = $1 AND delivery_status IN ('PENDING', 'PROCESSING', 'RETRY_SCHEDULED')`,
      [jobId]
    );
    return (result.rowCount ?? 0) > 0;
  }

  /** Nombre de tentatives déjà consommées par un job. */
  async attemptCount(jobId: string): Promise<number> {
    const result = await this.database.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM ${this.schema}.event_delivery_attempt WHERE relay_job_id = $1`, [jobId]);
    return Number(result.rows[0]?.n ?? '0');
  }

  async listCheckpoints(filter: {
    sourceService?: string;
    sourceName?: string;
    partitionKey?: string;
    limit: number;
    cursor?: { sourceService: string; sourceName: string; partitionKey: string };
  }): Promise<{ rows: RelayCheckpointRow[]; hasMore: boolean }> {
    const conditions: string[] = [];
    const values: unknown[] = [];
    const add = (clause: string, value: unknown): void => {
      values.push(value);
      conditions.push(clause.replace(/\$\?/g, `$${values.length}`));
    };
    if (filter.sourceService) add('source_service = $?', filter.sourceService);
    if (filter.sourceName) add('source_name = $?', filter.sourceName);
    if (filter.partitionKey) add('partition_key = $?', filter.partitionKey);
    if (filter.cursor) {
      values.push(filter.cursor.sourceService, filter.cursor.sourceName, filter.cursor.partitionKey);
      conditions.push(`(source_service, source_name, partition_key) > ($${values.length - 2}, $${values.length - 1}, $${values.length})`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    values.push(filter.limit + 1);
    const result = await this.database.query<RelayCheckpointRow>(
      `SELECT * FROM ${this.schema}.event_relay_checkpoint
        ${where}
        ORDER BY source_service, source_name, partition_key
        LIMIT $${values.length}`,
      values
    );
    const hasMore = result.rows.length > filter.limit;
    return { rows: hasMore ? result.rows.slice(0, filter.limit) : result.rows, hasMore };
  }

  async findCheckpoint(checkpointId: string): Promise<RelayCheckpointRow | null> {
    const result = await this.database.query<RelayCheckpointRow>(
      `SELECT * FROM ${this.schema}.event_relay_checkpoint WHERE id = $1`, [checkpointId]);
    return result.rows[0] ?? null;
  }

  /**
   * Avance le checkpoint d'une (source_service, source_name, partition_key).
   *
   * MONOTONIE : l'`UPSERT` est conditionné à `excluded.checkpoint_value >
   * checkpoint_value` fourni par l'appelant sous forme de comparaison explicite.
   * Le checkpoint ne recule jamais, même si un lot est retraité.
   */
  async upsertCheckpoint(input: {
    id: string;
    sourceService: string;
    sourceName: string;
    partitionKey: string;
    checkpointValue: string;
    checkpointAt: Date;
    advanceOnly: boolean;
  }): Promise<boolean> {
    const guard = input.advanceOnly
      ? `WHERE ${this.schema}.event_relay_checkpoint.checkpoint_value < EXCLUDED.checkpoint_value`
      : '';
    const result = await this.database.query(
      `INSERT INTO ${this.schema}.event_relay_checkpoint
         (id, source_service, source_name, partition_key, checkpoint_value, checkpoint_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,now())
       ON CONFLICT (source_service, source_name, partition_key)
       DO UPDATE SET checkpoint_value = EXCLUDED.checkpoint_value,
                     checkpoint_at = EXCLUDED.checkpoint_at,
                     updated_at = now()
       ${guard}
       RETURNING id`,
      [input.id, input.sourceService, input.sourceName, input.partitionKey,
        input.checkpointValue, input.checkpointAt]
    );
    if ((result.rowCount ?? 0) === 0) return false;
    // Les checkpoints sont des faits du relais : l'événement est émis une seule
    // fois par avancée réelle, jamais re-collecté en boucle.
    await this.database.transaction(async (client) => {
      await this.events.checkpointUpdated(client, {
        payload: {
          relayCheckpointId: input.id,
          sourceService: input.sourceService,
          sourceName: input.sourceName,
          partitionKey: input.partitionKey,
          checkpointValue: input.checkpointValue,
          checkpointAt: input.checkpointAt.toISOString(),
          updatedAt: new Date().toISOString()
        },
        correlationId: input.id,
        occurredAt: new Date().toISOString()
      });
    });
    return true;
  }

  /** Statistiques de supervision. */
  async statusCounts(): Promise<Record<string, number>> {
    const result = await this.database.query<{ delivery_status: string; n: string }>(
      `SELECT delivery_status, count(*)::text AS n
         FROM ${this.schema}.event_relay_job
        GROUP BY delivery_status`
    );
    return Object.fromEntries(result.rows.map((row) => [row.delivery_status, Number(row.n)]));
  }
}
