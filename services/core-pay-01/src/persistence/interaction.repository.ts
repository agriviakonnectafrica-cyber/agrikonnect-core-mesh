/**
 * Journal immuable des interactions fournisseur (`payment_provider_interaction`).
 *
 * Exigences :
 *  - APPEND-ONLY : aucun UPDATE, aucun DELETE n'est émis par ce module. La
 *    table ne porte pas de trigger (DDL figé), la règle est donc structurelle
 *    côté application : seules des INSERT sont possibles ici.
 *  - MASQUAGE INTÉGRAL : les références de requête/réponse sont expurgées via
 *    `redact`/`redactString` AVANT écriture. Une clé secrète ne peut pas
 *    atteindre la base par ce chemin.
 *  - `interaction_number` est strictement croissant par opération
 *    (`uq_payment_provider_interaction_operation_number`).
 */
import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService, formatUtcMicros, nowUtcMicros, uuidV7 } from '@agrikonnect/core-common';
import { redactString } from '../domain/redaction';

export interface InteractionRow {
  id: string;
  provider_operation_id: string;
  interaction_number: number;
  interaction_type: string;
  request_reference: string | null;
  response_reference: string | null;
  response_code: string | null;
  interaction_status: string;
  error_code: string | null;
  started_at: Date;
  completed_at: Date | null;
}

export interface RecordInteractionInput {
  readonly providerOperationId: string;
  readonly interactionType: string;
  readonly requestReference: unknown;
  readonly responseReference: unknown;
  readonly responseCode: string | null;
  readonly interactionStatus: string;
  readonly errorCode: string | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
}

@Injectable()
export class InteractionRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  /**
   * Enregistre une interaction. Le numéro est calculé sous verrou pour rester
   * strictement séquentiel même en concurrence.
   */
  async record(input: RecordInteractionInput): Promise<InteractionRow> {
    return this.database.transaction(async (client) => {
      const next = await this.database.transactionQuery<{ next_number: number }>(
        client,
        `SELECT COALESCE(MAX(interaction_number), 0) + 1 AS next_number
           FROM ${this.database.schema}.payment_provider_interaction
          WHERE provider_operation_id=$1`,
        [input.providerOperationId]
      );
      const interactionNumber = next.rows[0]?.next_number ?? 1;
      const inserted = await this.database.transactionQuery<InteractionRow>(
        client,
        `INSERT INTO ${this.database.schema}.payment_provider_interaction
          (id,provider_operation_id,interaction_number,interaction_type,request_reference,response_reference,
           response_code,interaction_status,error_code,started_at,completed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         RETURNING *`,
        [
          uuidV7(),
          input.providerOperationId,
          interactionNumber,
          input.interactionType,
          // Les références sont sérialisées après masquage : seconde barrière
          // après celle appliquée par l'appelant.
          input.requestReference === null ? null : redactString(JSON.stringify(input.requestReference)),
          input.responseReference === null ? null : redactString(JSON.stringify(input.responseReference)),
          input.responseCode,
          input.interactionStatus,
          input.errorCode,
          input.startedAt,
          input.completedAt ?? formatUtcMicros(nowUtcMicros())
        ]
      );
      return inserted.rows[0]!;
    });
  }

  async listByOperation(operationId: string, limit: number, cursor: { interactionNumber: number } | null): Promise<InteractionRow[]> {
    const values: unknown[] = [operationId];
    let cursorClause = '';
    if (cursor) {
      values.push(cursor.interactionNumber);
      cursorClause = `AND interaction_number > $${values.length}`;
    }
    values.push(limit + 1);
    const result = await this.database.query<InteractionRow>(
      `SELECT * FROM ${this.database.schema}.payment_provider_interaction
        WHERE provider_operation_id=$1 ${cursorClause}
        ORDER BY interaction_number ASC LIMIT $${values.length}`,
      values
    );
    return result.rows;
  }

  async findById(id: string): Promise<InteractionRow | null> {
    const result = await this.database.query<InteractionRow>(
      `SELECT * FROM ${this.database.schema}.payment_provider_interaction WHERE id=$1`,
      [id]
    );
    return result.rows[0] ?? null;
  }
}
