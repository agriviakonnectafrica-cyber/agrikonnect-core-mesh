/**
 * Accès aux données de `core_payment_webhook` (AGRIKONNECT_DB_01).
 *
 * CONTRAINTES STRUCTURELLES DU DDL Étape D, respectées ici sans exception :
 *  1. `payment_webhook_receipt` porte le trigger `trg_payment_webhook_receipt_immutable`
 *     (V002) : AUCUN `UPDATE` ni `DELETE` n'est possible. Le reçu est donc
 *     INSÉRÉ une seule fois, avec son verdict de signature DÉJÀ connu. C'est
 *     pourquoi la vérification cryptographique précède l'insertion.
 *  2. L'état de traitement mutabled vit dans `payment_webhook_processing`
 *     (statuts + quarantaine + reprise). Le reçu reste la preuve d'origine.
 *  3. Aucune requête ne sort du schéma : `DatabaseService.assertOwnSchema`
 *     rejette toute référence croisée (SQL inter-service interdit).
 */
import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService, writeStructuredLog } from '@agrikonnect/core-common';
import { ProcessingStatus, ReceiptStatus } from '../domain/status-catalog';

export interface ReceiptInsert {
  readonly id: string;
  readonly providerCode: string;
  readonly providerEnvironment: string;
  readonly externalNotificationId: string | null;
  readonly notificationType: string;
  readonly payloadHash: string;
  readonly payloadReference: string;
  readonly signatureValidationStatus: string;
  readonly receiptStatus: ReceiptStatus;
  readonly receivedAt: string;
  readonly verifiedAt: string | null;
}

export interface ReceiptRow {
  readonly id: string;
  readonly provider_code: string;
  readonly provider_environment: string;
  readonly external_notification_id: string | null;
  readonly notification_type: string;
  readonly payload_hash: string;
  readonly payload_reference: string;
  readonly signature_validation_status: string;
  readonly receipt_status: string;
  readonly received_at: Date;
  readonly verified_at: Date | null;
}

export interface ProcessingInsert {
  readonly id: string;
  readonly webhookReceiptId: string;
  readonly processingAttempt: number;
  readonly processingStatus: ProcessingStatus;
  readonly processingResultCode: string | null;
  readonly errorSummary: string | null;
  readonly correlationId: string;
  readonly startedAt: string;
  readonly nextRetryAt: string | null;
  readonly quarantineReason?: string | null;
  readonly quarantinedAt?: string | null;
}

export interface ProcessingRow {
  readonly id: string;
  readonly webhook_receipt_id: string;
  readonly processing_attempt: number;
  readonly processing_status: string;
  readonly processing_result_code: string | null;
  readonly error_summary: string | null;
  readonly correlation_id: string;
  readonly started_at: Date;
  readonly completed_at: Date | null;
  readonly next_retry_at: Date | null;
  readonly quarantine_reason: string | null;
  readonly quarantined_at: Date | null;
  readonly released_at: Date | null;
  readonly reviewed_by: string | null;
  readonly review_decision: string | null;
}

export interface EventReferenceInsert {
  readonly id: string;
  readonly webhookReceiptId: string;
  readonly eventType: string;
  readonly externalOperationReference: string | null;
  readonly internalOperationReference: string | null;
  readonly destinationService: string | null;
  readonly referenceStatus: string;
  readonly createdAt: string;
}

export interface EventReferenceRow {
  readonly id: string;
  readonly webhook_receipt_id: string;
  readonly event_type: string;
  readonly external_operation_reference: string | null;
  readonly internal_operation_reference: string | null;
  readonly destination_service: string | null;
  readonly reference_status: string;
  readonly created_at: Date;
  readonly published_at: Date | null;
}

/** Code SQLSTATE d'une violation d'unicité PostgreSQL. */
const UNIQUE_VIOLATION = '23505';
/** Code SQLSTATE du trigger d'immutabilité (RAISE … ERRCODE '55000'). */
const OBJECT_NOT_IN_PREREQUISITE_STATE = '55000';

@Injectable()
export class WebhookRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  private get schema(): string {
    return this.database.schema;
  }

  // ───────────────────────────── reçus ─────────────────────────────

  /**
   * Insère un reçu. Renvoie `null` si l'unicité métier
   * `(provider_code, provider_environment, external_notification_id)` est déjà
   * prise : c'est le signal de DÉDUPLICATION, pas une erreur.
   */
  async insertReceipt(client: PoolClient, input: ReceiptInsert): Promise<ReceiptRow | null> {
    try {
      const result = await this.database.transactionQuery<ReceiptRow>(
        client,
        `INSERT INTO ${this.schema}.payment_webhook_receipt
          (id,provider_code,provider_environment,external_notification_id,notification_type,payload_hash,
           payload_reference,signature_validation_status,receipt_status,received_at,verified_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         RETURNING *`,
        [
          input.id, input.providerCode, input.providerEnvironment, input.externalNotificationId,
          input.notificationType, input.payloadHash, input.payloadReference,
          input.signatureValidationStatus, input.receiptStatus, input.receivedAt, input.verifiedAt
        ]
      );
      return result.rows[0] ?? null;
    } catch (error) {
      const coded = error as { code?: string; constraint?: string };
      if (coded.code === UNIQUE_VIOLATION) {
        // Déduplication : un autre appel a inséré le même identifiant externe.
        return null;
      }
      throw error;
    }
  }

  async findReceiptById(id: string): Promise<ReceiptRow | null> {
    const result = await this.database.query<ReceiptRow>(
      `SELECT * FROM ${this.schema}.payment_webhook_receipt WHERE id = $1`, [id]
    );
    return result.rows[0] ?? null;
  }

  async findReceiptByProviderNotification(
    providerCode: string,
    environment: string,
    externalNotificationId: string
  ): Promise<ReceiptRow | null> {
    const result = await this.database.query<ReceiptRow>(
      `SELECT * FROM ${this.schema}.payment_webhook_receipt
       WHERE provider_code = $1 AND provider_environment = $2 AND external_notification_id = $3`,
      [providerCode, environment, externalNotificationId]
    );
    return result.rows[0] ?? null;
  }

  /**
   * Recherche de repli par empreinte de payload, quand le fournisseur n'envoie
   * pas d'identifiant de notification (contrat `x-dedup-scope` : « stratégie de
   * secours »). Le couple (fournisseur, environnement, hash) identifie un corps
   * déjà reçu.
   */
  async findReceiptByPayloadHash(
    providerCode: string,
    environment: string,
    payloadHash: string
  ): Promise<ReceiptRow | null> {
    const result = await this.database.query<ReceiptRow>(
      `SELECT * FROM ${this.schema}.payment_webhook_receipt
       WHERE provider_code = $1 AND provider_environment = $2 AND payload_hash = $3
       ORDER BY received_at LIMIT 1`,
      [providerCode, environment, payloadHash]
    );
    return result.rows[0] ?? null;
  }

  // ─────────────────────────── traitements ───────────────────────────

  /** Prochaine tentative pour un reçu (1 si aucune). */
  async nextProcessingAttempt(client: PoolClient, receiptId: string): Promise<number> {
    const result = await this.database.transactionQuery<{ max: number | null }>(
      client,
      `SELECT MAX(processing_attempt) AS max FROM ${this.schema}.payment_webhook_processing WHERE webhook_receipt_id = $1`,
      [receiptId]
    );
    return Number(result.rows[0]?.max ?? 0) + 1;
  }

  async insertProcessing(client: PoolClient, input: ProcessingInsert): Promise<ProcessingRow> {
    const result = await this.database.transactionQuery<ProcessingRow>(
      client,
      `INSERT INTO ${this.schema}.payment_webhook_processing
        (id,webhook_receipt_id,processing_attempt,processing_status,processing_result_code,error_summary,
         correlation_id,started_at,completed_at,next_retry_at,quarantine_reason,quarantined_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NULL,$9,$10,$11)
       RETURNING *`,
      [
        input.id, input.webhookReceiptId, input.processingAttempt, input.processingStatus,
        input.processingResultCode, input.errorSummary, input.correlationId, input.startedAt,
        input.nextRetryAt, input.quarantineReason ?? null, input.quarantinedAt ?? null
      ]
    );
    return result.rows[0]!;
  }

  /** Transition d'un traitement vers un état terminal (SEUL état mutable). */
  async completeProcessing(
    client: PoolClient,
    processingId: string,
    status: ProcessingStatus,
    resultCode: string | null,
    errorSummary: string | null,
    completedAt: string,
    nextRetryAt: string | null = null
  ): Promise<ProcessingRow | null> {
    const result = await this.database.transactionQuery<ProcessingRow>(
      client,
      `UPDATE ${this.schema}.payment_webhook_processing
       SET processing_status = $2, processing_result_code = $3, error_summary = $4,
           completed_at = $5, next_retry_at = $6
       WHERE id = $1 RETURNING *`,
      [processingId, status, resultCode, errorSummary, completedAt, nextRetryAt]
    );
    return result.rows[0] ?? null;
  }

  async findProcessingById(id: string): Promise<ProcessingRow | null> {
    const result = await this.database.query<ProcessingRow>(
      `SELECT * FROM ${this.schema}.payment_webhook_processing WHERE id = $1`, [id]
    );
    return result.rows[0] ?? null;
  }

  async findLatestProcessing(receiptId: string): Promise<ProcessingRow | null> {
    const result = await this.database.query<ProcessingRow>(
      `SELECT * FROM ${this.schema}.payment_webhook_processing
       WHERE webhook_receipt_id = $1 ORDER BY processing_attempt DESC LIMIT 1`,
      [receiptId]
    );
    return result.rows[0] ?? null;
  }

  async listProcessing(receiptId: string, limit: number, cursor?: { attempt: number }): Promise<ProcessingRow[]> {
    const result = await this.database.query<ProcessingRow>(
      `SELECT * FROM ${this.schema}.payment_webhook_processing
       WHERE webhook_receipt_id = $1 ${cursor ? 'AND processing_attempt < $3' : ''}
       ORDER BY processing_attempt DESC LIMIT $2`,
      cursor ? [receiptId, limit, cursor.attempt] : [receiptId, limit]
    );
    return result.rows;
  }

  /** Met en quarantaine un traitement (transition d'état, pas de suppression). */
  async quarantineProcessing(
    client: PoolClient,
    processingId: string,
    reason: string,
    quarantinedAt: string
  ): Promise<ProcessingRow | null> {
    const result = await this.database.transactionQuery<ProcessingRow>(
      client,
      `UPDATE ${this.schema}.payment_webhook_processing
       SET processing_status = 'QUARANTINED', quarantine_reason = $2, quarantined_at = $3, completed_at = $3
       WHERE id = $1 RETURNING *`,
      [processingId, reason, quarantinedAt]
    );
    return result.rows[0] ?? null;
  }

  // ─────────────────────── références d'événement ───────────────────────

  async insertEventReference(client: PoolClient, input: EventReferenceInsert): Promise<EventReferenceRow> {
    const result = await this.database.transactionQuery<EventReferenceRow>(
      client,
      `INSERT INTO ${this.schema}.payment_webhook_event_reference
        (id,webhook_receipt_id,event_type,external_operation_reference,internal_operation_reference,
         destination_service,reference_status,created_at,published_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NULL) RETURNING *`,
      [
        input.id, input.webhookReceiptId, input.eventType, input.externalOperationReference,
        input.internalOperationReference, input.destinationService, input.referenceStatus, input.createdAt
      ]
    );
    return result.rows[0]!;
  }

  async findEventReferenceById(id: string): Promise<EventReferenceRow | null> {
    const result = await this.database.query<EventReferenceRow>(
      `SELECT * FROM ${this.schema}.payment_webhook_event_reference WHERE id = $1`, [id]
    );
    return result.rows[0] ?? null;
  }

  async listEventReferences(
    receiptId: string,
    limit: number,
    filters: { referenceStatus?: string; eventType?: string },
    cursor?: { createdAt: Date; id: string }
  ): Promise<EventReferenceRow[]> {
    const conditions = ['webhook_receipt_id = $1'];
    const values: unknown[] = [receiptId];
    if (filters.referenceStatus) {
      values.push(filters.referenceStatus);
      conditions.push(`reference_status = $${values.length}`);
    }
    if (filters.eventType) {
      values.push(filters.eventType);
      conditions.push(`event_type = $${values.length}`);
    }
    if (cursor) {
      values.push(cursor.createdAt, cursor.id);
      conditions.push(`(created_at, id) < ($${values.length - 1}, $${values.length})`);
    }
    values.push(limit);
    const result = await this.database.query<EventReferenceRow>(
      `SELECT * FROM ${this.schema}.payment_webhook_event_reference
       WHERE ${conditions.join(' AND ')}
       ORDER BY created_at DESC, id DESC LIMIT $${values.length}`,
      values
    );
    return result.rows;
  }

  /**
   * Marque une référence comme publiée (`published_at`). Le DDL n'interdit pas
   * cette mise à jour : la contrainte `ck_payment_webhook_event_reference_publication`
   * exige seulement `published_at >= created_at`.
   */
  async markReferencePublished(client: PoolClient, referenceId: string, publishedAt: string, status: string): Promise<EventReferenceRow | null> {
    const result = await this.database.transactionQuery<EventReferenceRow>(
      client,
      `UPDATE ${this.schema}.payment_webhook_event_reference
       SET published_at = $2, reference_status = $3
       WHERE id = $1 RETURNING *`,
      [referenceId, publishedAt, status]
    );
    return result.rows[0] ?? null;
  }

  /**
   * Vérifie qu'aucune écriture directe sur un reçu n'est possible. Utilisé par
   * la suite d'intégration : la protection est une GARANTIE de plateforme, pas
   * une convention applicative.
   */
  async assertReceiptImmutable(receiptId: string): Promise<{ immutable: boolean; sqlState: string | null }> {
    try {
      await this.database.query(
        `UPDATE ${this.schema}.payment_webhook_receipt SET receipt_status = 'REJECTED' WHERE id = $1`,
        [receiptId]
      );
      return { immutable: false, sqlState: null };
    } catch (error) {
      const coded = error as { code?: string };
      if (coded.code === OBJECT_NOT_IN_PREREQUISITE_STATE) return { immutable: true, sqlState: coded.code };
      writeStructuredLog({
        level: 'ERROR',
        service: 'CORE-PAY-02',
        environment: process.env.NODE_ENV ?? 'test',
        instance: `CORE-PAY-02-${process.pid}`,
        operation: 'assert_receipt_immutable',
        outcome: 'FAILURE',
        message: 'Échec inattendu du contrôle d’immutabilité.',
        errorCode: coded.code ?? 'UNKNOWN'
      });
      throw error;
    }
  }
}
