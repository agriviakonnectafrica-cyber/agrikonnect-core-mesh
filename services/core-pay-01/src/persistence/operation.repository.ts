/**
 * Dépôt des opérations de paiement (CORE-PAY-01).
 *
 * Invariants appliqués :
 *  - `uq_payment_provider_operation_idempotency_scope`
 *    (provider_id, requesting_service, operation_type, idempotency_key) :
 *    un rejeu identique renvoie l'opération existante, jamais une seconde.
 *  - Machine d'états (B1) : seules les transitions exprimables par le catalogue
 *    d'événements sont acceptées. Le DDL ne porte pas de CHECK (réserve portée),
 *    l'application est donc le point d'application de la règle.
 *  - Aucune donnée secrète n'est écrite : `configuration_snapshot` ne contient
 *    que des paramètres non sensibles.
 */
import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService, d08Error, formatUtcMicros, nowUtcMicros, uuidV7 } from '@agrikonnect/core-common';
import { PaymentOperationStatus, INITIAL_STATUS, isAllowedTransition } from '../domain/operation-status';

export interface OperationRow {
  id: string;
  provider_id: string;
  connector_configuration_id: string;
  operation_reference: string;
  external_reference: string | null;
  operation_type: string;
  operation_status: PaymentOperationStatus;
  amount: string | null;
  currency: string | null;
  idempotency_key: string;
  requesting_service: string;
  correlation_id: string;
  configuration_snapshot: Record<string, unknown>;
  requested_at: Date;
  completed_at: Date | null;
}

export interface CreateOperationInput {
  readonly providerId: string;
  readonly connectorConfigurationId: string;
  readonly operationReference: string;
  readonly externalReference: string | null;
  readonly operationType: string;
  readonly amount: string | null;
  readonly currency: string | null;
  readonly idempotencyKey: string;
  readonly requestingService: string;
  readonly correlationId: string;
  readonly configurationSnapshot: Record<string, unknown>;
}

export interface TransitionInput {
  readonly operationId: string;
  readonly target: PaymentOperationStatus;
  readonly externalReference: string | null;
  readonly completedAt: boolean;
}

@Injectable()
export class PaymentOperationRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  /** Recherche une opération par sa clé d'idempotence métier (portée DDL). */
  async findByIdempotencyScope(input: CreateOperationInput): Promise<OperationRow | null> {
    const result = await this.database.query<OperationRow>(
      `SELECT * FROM ${this.database.schema}.payment_provider_operation
        WHERE provider_id=$1 AND requesting_service=$2 AND operation_type=$3 AND idempotency_key=$4`,
      [input.providerId, input.requestingService, input.operationType, input.idempotencyKey]
    );
    return result.rows[0] ?? null;
  }

  async findById(id: string): Promise<OperationRow | null> {
    const result = await this.database.query<OperationRow>(
      `SELECT * FROM ${this.database.schema}.payment_provider_operation WHERE id=$1`,
      [id]
    );
    return result.rows[0] ?? null;
  }

  /** Liste paginée par curseur (occurred_at, id) — jamais par OFFSET. */
  async list(input: { limit: number; cursor: { requestedAt: string; id: string } | null; filters: { providerId?: string; status?: string } }): Promise<OperationRow[]> {
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (input.filters.providerId) {
      values.push(input.filters.providerId);
      conditions.push(`provider_id=$${values.length}`);
    }
    if (input.filters.status) {
      values.push(input.filters.status);
      conditions.push(`operation_status=$${values.length}`);
    }
    if (input.cursor) {
      values.push(input.cursor.requestedAt, input.cursor.id);
      conditions.push(`(requested_at, id) > ($${values.length - 1}::timestamptz, $${values.length}::uuid)`);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    values.push(input.limit + 1);
    const result = await this.database.query<OperationRow>(
      `SELECT * FROM ${this.database.schema}.payment_provider_operation ${where}
        ORDER BY requested_at ASC, id ASC LIMIT $${values.length}`,
      values
    );
    return result.rows;
  }

  /**
   * Crée une opération.
   *
   * L'insertion s'appuie sur la contrainte d'unicité du DDL : en cas de rejeu
   * concurrent, `ON CONFLICT DO NOTHING` puis relecture renvoie l'existante.
   */
  async insert(input: CreateOperationInput, requestedAt: string): Promise<{ row: OperationRow; created: boolean }> {
    const id = uuidV7();
    const inserted = await this.database.query<OperationRow>(
      `INSERT INTO ${this.database.schema}.payment_provider_operation
        (id,provider_id,connector_configuration_id,operation_reference,external_reference,operation_type,
         operation_status,amount,currency,idempotency_key,requesting_service,correlation_id,
         configuration_snapshot,requested_at,completed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NULL)
       ON CONFLICT (provider_id, requesting_service, operation_type, idempotency_key) DO NOTHING
       RETURNING *`,
      [
        id,
        input.providerId,
        input.connectorConfigurationId,
        input.operationReference,
        input.externalReference,
        input.operationType,
        INITIAL_STATUS,
        input.amount,
        input.currency,
        input.idempotencyKey,
        input.requestingService,
        input.correlationId,
        JSON.stringify(input.configurationSnapshot),
        requestedAt
      ]
    );
    if (inserted.rowCount === 1) return { row: inserted.rows[0]!, created: true };
    const existing = await this.findByIdempotencyScope(input);
    if (!existing) throw d08Error(409, 'OPERATION_CONFLICT', 'Conflit d’idempotence sur l’opération.');
    return { row: existing, created: false };
  }

  /**
   * Applique une transition d'état sous verrou de ligne.
   *
   * Le verrou `FOR UPDATE` garantit qu'aucune transition concurrente ne peut
   * s'intercaler entre la lecture de l'état courant et l'écriture du suivant.
   */
  async transition(input: TransitionInput): Promise<{ row: OperationRow; from: PaymentOperationStatus; applied: boolean }> {
    return this.database.transaction(async (client) => {
      const current = await this.database.transactionQuery<OperationRow>(
        client,
        `SELECT * FROM ${this.database.schema}.payment_provider_operation WHERE id=$1 FOR UPDATE`,
        [input.operationId]
      );
      const row = current.rows[0];
      if (!row) throw d08Error(404, 'OPERATION_NOT_FOUND', 'Opération de paiement introuvable.');
      const from = row.operation_status;
      if (from === input.target) {
        // Idempotence de transition : rejouer le même état cible n'est pas une erreur.
        return { row, from, applied: false };
      }
      if (!isAllowedTransition(from, input.target)) {
        throw d08Error(
          409,
          'OPERATION_TRANSITION_REJECTED',
          `Transition ${from} → ${input.target} non autorisée par le catalogue d’événements.`
        );
      }
      const completedAt = input.completedAt ? formatUtcMicros(nowUtcMicros()) : null;
      const updated = await this.database.transactionQuery<OperationRow>(
        client,
        `UPDATE ${this.database.schema}.payment_provider_operation
            SET operation_status=$2,
                external_reference=COALESCE($3, external_reference),
                completed_at=COALESCE($4::timestamptz, completed_at)
          WHERE id=$1
          RETURNING *`,
        [input.operationId, input.target, input.externalReference, completedAt]
      );
      return { row: updated.rows[0]!, from, applied: true };
    });
  }
}
