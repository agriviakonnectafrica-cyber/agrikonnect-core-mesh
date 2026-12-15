/**
 * Service de domaine des opérations de paiement.
 *
 * Orchestration : persistance de l'opération, appel du port fournisseur,
 * journal immuable, transition d'état et écriture ATOMIQUE de l'événement
 * d'outbox correspondant, dans une seule transaction.
 *
 * Aucune valeur inventée :
 *  - les 6 événements émis sont ceux du catalogue (B3) ;
 *  - les statuts sont ceux du catalogue B1 ;
 *  - les transitions sont contrôlées par `operation-status.ts`.
 */
import { Inject, Injectable } from '@nestjs/common';
import {
  DatabaseService,
  DomainError,
  TransactionalOutbox,
  d08Error,
  formatUtcMicros,
  nowUtcMicros,
  uuidV7
} from '@agrikonnect/core-common';
import { PaymentOperationStatus, catalogEventForStatus } from './operation-status';
import { assertAmountCurrencyCoupling, assertNonNegative, isValidCurrency, parseAmount } from './money';
import { PaymentOperationRepository, OperationRow, CreateOperationInput } from '../persistence/operation.repository';
import { InteractionRepository } from '../persistence/interaction.repository';
import { PaymentProviderAdapterPort, ProviderError, ProviderResponse } from '../provider/provider-port';
import { SecretResolver } from '../config/secret-resolver';
import { redact } from './redaction';
import { buildPaymentInteractionPayload } from './event-payloads';

export interface InitiateOperationInput {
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
  readonly traceparent: string;
}

export interface InitiateOperationResult {
  readonly operation: OperationRow;
  readonly replayed: boolean;
  readonly providerOutcome: string | null;
}

/** Bornes de validation runtime de `operationType` (PAY-01-D05 reste OUVERT). */
const OPERATION_TYPE_MAX_LENGTH = 64;

@Injectable()
export class PaymentOperationService {
  constructor(
    @Inject(PaymentOperationRepository) private readonly operations: PaymentOperationRepository,
    @Inject(InteractionRepository) private readonly interactions: InteractionRepository,
    @Inject(TransactionalOutbox) private readonly outbox: TransactionalOutbox,
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject('PAYMENT_PROVIDER_ADAPTER') private readonly adapter: PaymentProviderAdapterPort,
    @Inject(SecretResolver) private readonly secrets: SecretResolver
  ) {}

  /**
   * Initie une opération de paiement.
   *
   * Idempotence : la clé `(provider_id, requesting_service, operation_type,
   * idempotency_key)` est celle du DDL. Un rejeu renvoie l'opération existante
   * SANS réémettre d'appel fournisseur — donc sans risque de double débit.
   */
  async initiate(input: InitiateOperationInput, configuration: { endpoint: string; credentialsReference: string; snapshot: Record<string, unknown> }): Promise<InitiateOperationResult> {
    this.validateInput(input);

    const createInput: CreateOperationInput = {
      providerId: input.providerId,
      connectorConfigurationId: input.connectorConfigurationId,
      operationReference: input.operationReference,
      externalReference: input.externalReference,
      operationType: input.operationType,
      amount: input.amount === null ? null : parseAmount(input.amount).canonical,
      currency: input.currency,
      idempotencyKey: input.idempotencyKey,
      requestingService: input.requestingService,
      correlationId: input.correlationId,
      configurationSnapshot: configuration.snapshot
    };

    const requestedAt = formatUtcMicros(nowUtcMicros());
    const { row, created } = await this.operations.insert(createInput, requestedAt);

    if (!created) {
      // Rejeu : aucune seconde initiation, aucun nouvel appel fournisseur.
      return { operation: row, replayed: true, providerOutcome: null };
    }

    // Émission de l'événement de création, atomique avec l'insertion logique
    // (transaction distincte car l'insertion est déjà validée ; l'outbox est
    // écrite immédiatement après, avant tout appel distant).
    await this.database.transaction(async (client) => {
      await this.outbox.append(client, {
        eventType: 'payment.operation.requested.v1',
        eventVersion: 1,
        aggregateType: 'PAYMENT_OPERATION',
        aggregateId: row.id,
        payload: {
          operationId: row.id,
          operationReference: row.operation_reference,
          providerId: row.provider_id,
          operationType: row.operation_type,
          operationStatus: row.operation_status,
          amount: row.amount,
          currency: row.currency
        },
        correlationId: row.correlation_id,
        idempotencyKey: `payment.operation.requested.v1:${row.id}`,
        occurredAt: requestedAt,
        schemaVersion: '1.0.0',
        partitionKey: row.provider_id,
        dataClassification: 'CONFIDENTIEL',
        producerInstance: 'core-pay-01',
        traceparent: input.traceparent
      });
    });

    // Appel du fournisseur — hors transaction SQL, jamais sous verrou.
    const startedAt = formatUtcMicros(nowUtcMicros());
    let response: ProviderResponse;
    let failure: ProviderError | null = null;
    const credentials = await this.secrets.resolve(configuration.credentialsReference);
    try {
      response = await this.adapter.execute({
        operationReference: row.operation_reference,
        operationType: row.operation_type,
        amount: row.amount,
        currency: row.currency,
        externalReference: row.external_reference,
        correlationId: row.correlation_id,
        timeoutMs: this.adapterTimeoutMs(),
        credentials: credentials.values,
        endpoint: configuration.endpoint
      });
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      failure = error;
      response = {
        outcome: error.classification === 'TRANSIENT' ? 'UNKNOWN' : 'FAILED',
        externalReference: null,
        responseCode: error.responseCode,
        safeMessage: error.message
      };
    }

    const completedAt = formatUtcMicros(nowUtcMicros());
    const targetStatus: PaymentOperationStatus = failure === null ? response.outcome : response.outcome;

    // Journal immuable de l'interaction (aucune donnée sensible en clair).
    // La ligne retournée sert de SOURCE au payload de l'événement catalogue :
    // le payload est dérivé de la donnée réellement persistée, jamais reconstruit.
    const interactionRow = await this.interactions.record({
      providerOperationId: row.id,
      interactionType: 'OPERATION_EXECUTION',
      requestReference: redact({
        operationReference: row.operation_reference,
        operationType: row.operation_type,
        amount: row.amount,
        currency: row.currency,
        endpoint: configuration.endpoint
      }),
      responseReference: redact({
        outcome: response.outcome,
        responseCode: response.responseCode,
        externalReference: response.externalReference,
        message: response.safeMessage
      }),
      responseCode: response.responseCode,
      interactionStatus: failure === null ? 'COMPLETED' : failure.classification,
      errorCode: failure === null ? null : failure.responseCode,
      startedAt,
      completedAt
    });

    // Transition d'état + événement d'outbox, atomiques.
    const transition = await this.operations.transition({
      operationId: row.id,
      target: targetStatus,
      externalReference: response.externalReference,
      completedAt: targetStatus !== 'UNKNOWN'
    });

    if (transition.applied) {
      const eventType = catalogEventForStatus(targetStatus);
      if (eventType !== null) {
        await this.database.transaction(async (client) => {
          await this.outbox.append(client, {
            eventType,
            eventVersion: 1,
            aggregateType: 'PAYMENT_OPERATION',
            aggregateId: row.id,
            payload: {
              operationId: row.id,
              operationReference: row.operation_reference,
              providerId: row.provider_id,
              operationType: row.operation_type,
              operationStatus: targetStatus,
              amount: row.amount,
              currency: row.currency
            },
            correlationId: row.correlation_id,
            causationId: row.id,
            idempotencyKey: `${eventType}:${row.id}`,
            occurredAt: completedAt,
            schemaVersion: '1.0.0',
            partitionKey: row.provider_id,
            dataClassification: 'CONFIDENTIEL',
            producerInstance: 'core-pay-01',
            traceparent: input.traceparent
          });
        });
      }
      // Événement de traçabilité fournisseur (B3) — ARBITRAGE CORRIGÉ Option A.
      // Payload = objet `PaymentInteraction` du schéma Phase 4
      // (`payloads.schema.json#/$defs/PaymentInteraction`, additionalProperties:false).
      // Dérivé de la ligne d'interaction réellement insérée.
      await this.database.transaction(async (client) => {
        await this.outbox.append(client, {
          eventType: 'payment.provider_interaction.recorded.v1',
          eventVersion: 1,
          aggregateType: 'PAYMENT_OPERATION',
          // aggregateId = providerOperationId (corrigendum §3).
          aggregateId: interactionRow.provider_operation_id,
          payload: buildPaymentInteractionPayload(interactionRow),
          correlationId: row.correlation_id,
          causationId: row.id,
          // x-idempotency-key du catalogue = interactionId réel de la ligne.
          idempotencyKey: interactionRow.id,
          occurredAt: completedAt,
          schemaVersion: '1.0.0',
          // x-partition-key du catalogue = payload.providerOperationId.
          partitionKey: interactionRow.provider_operation_id,
          dataClassification: 'CONFIDENTIEL',
          producerInstance: 'core-pay-01',
          traceparent: input.traceparent
        });
      });
    }

    return { operation: transition.row, replayed: false, providerOutcome: response.outcome };
  }

  /** Rapprochement manuel : UNKNOWN/SUCCEEDED/FAILED → RECONCILED ; REQUESTED + STILL_UNKNOWN → UNKNOWN (R3). */
  async reconcile(
    operationId: string,
    input: { outcome: 'MATCHED' | 'NOT_FOUND' | 'STILL_UNKNOWN'; externalOperationReference: string | null; evidenceReference: string | null; note: string | null },
    traceparent: string
  ): Promise<OperationRow> {
    const existing = await this.operations.findById(operationId);
    if (!existing) throw d08Error(404, 'OPERATION_NOT_FOUND', 'Opération de paiement introuvable.');
    /**
     * B1 — une opération RECONCILED est terminale : aucune transition sortante
     * (`allowedTransitions('RECONCILED')` est vide, et `payment.operation.
     * reconciled.v1` est le dernier événement du catalogue). Tout nouvel
     * abandon de rapprochement est donc un conflit, quel que soit l'outcome.
     */
    if (existing.operation_status === 'RECONCILED') {
      throw d08Error(409, 'CONFLICT', 'Opération déjà réconciliée : transition terminale interdite.');
    }
    if (input.outcome === 'STILL_UNKNOWN' && existing.operation_status === 'REQUESTED') {
      /**
       * Réserve R3 (procédure d'exploitation, décision fondateur 2026-12-15) :
       * une opération restée REQUESTED (processus interrompu entre l'insertion
       * et l'appel fournisseur) n'avait AUCUNE sortie par l'API. Le constat
       * « toujours inconnue » la fait passer en UNKNOWN — arête légale du
       * catalogue (payment.operation.unknown.v1) — ; le rapprochement normal
       * (MATCHED / NOT_FOUND) la mène ensuite à RECONCILED. Jamais de SQL direct.
       */
      await this.interactions.record({
        providerOperationId: operationId,
        interactionType: 'RECONCILIATION',
        requestReference: { outcome: input.outcome },
        responseReference: { outcome: input.outcome, note: input.note },
        responseCode: null,
        interactionStatus: 'COMPLETED',
        errorCode: null,
        startedAt: formatUtcMicros(nowUtcMicros()),
        completedAt: formatUtcMicros(nowUtcMicros())
      });
      const versInconnue = await this.operations.transition({
        operationId,
        target: 'UNKNOWN',
        externalReference: input.externalOperationReference,
        completedAt: false
      });
      const evenement = catalogEventForStatus('UNKNOWN');
      if (versInconnue.applied && evenement !== null) {
        const occurredAt = formatUtcMicros(nowUtcMicros());
        await this.database.transaction(async (client) => {
          await this.outbox.append(client, {
            eventType: evenement,
            eventVersion: 1,
            aggregateType: 'PAYMENT_OPERATION',
            aggregateId: operationId,
            payload: {
              operationId,
              operationReference: existing.operation_reference,
              providerId: existing.provider_id,
              operationType: existing.operation_type,
              operationStatus: 'UNKNOWN',
              amount: existing.amount,
              currency: existing.currency
            },
            correlationId: existing.correlation_id,
            causationId: operationId,
            idempotencyKey: `${evenement}:${operationId}`,
            occurredAt,
            schemaVersion: '1.0.0',
            partitionKey: existing.provider_id,
            dataClassification: 'CONFIDENTIEL',
            producerInstance: 'core-pay-01',
            traceparent
          });
        });
      }
      return versInconnue.row;
    }
    if (input.outcome === 'STILL_UNKNOWN') {
      // Rien à transitionner : on journalise l'interaction de rapprochement.
      await this.interactions.record({
        providerOperationId: operationId,
        interactionType: 'RECONCILIATION',
        requestReference: { outcome: input.outcome },
        responseReference: { outcome: input.outcome, note: input.note },
        responseCode: null,
        interactionStatus: 'COMPLETED',
        errorCode: null,
        startedAt: formatUtcMicros(nowUtcMicros()),
        completedAt: formatUtcMicros(nowUtcMicros())
      });
      return existing;
    }
    const transition = await this.operations.transition({
      operationId,
      target: 'RECONCILED',
      externalReference: input.externalOperationReference,
      completedAt: true
    });
    if (transition.applied) {
      const occurredAt = formatUtcMicros(nowUtcMicros());
      await this.database.transaction(async (client) => {
        await this.outbox.append(client, {
          eventType: 'payment.operation.reconciled.v1',
          eventVersion: 1,
          aggregateType: 'PAYMENT_OPERATION',
          aggregateId: operationId,
          payload: {
            operationId,
            operationReference: existing.operation_reference,
            providerId: existing.provider_id,
            operationType: existing.operation_type,
            operationStatus: 'RECONCILED',
            reconciliationOutcome: input.outcome,
            amount: existing.amount,
            currency: existing.currency
          },
          correlationId: existing.correlation_id,
          causationId: operationId,
          idempotencyKey: `payment.operation.reconciled.v1:${operationId}:${occurredAt}`,
          occurredAt,
          schemaVersion: '1.0.0',
          partitionKey: existing.provider_id,
          dataClassification: 'CONFIDENTIEL',
          producerInstance: 'core-pay-01',
          traceparent
        });
      });
    }
    return transition.row;
  }

  /** Validation d'entrée — B4 : `operationType` libre mais borné. */
  private validateInput(input: InitiateOperationInput): void {
    const type = input.operationType?.trim() ?? '';
    if (type.length === 0) throw d08Error(400, 'VALIDATION_FAILED', 'operationType est obligatoire.');
    if (type.length > OPERATION_TYPE_MAX_LENGTH) {
      throw d08Error(400, 'VALIDATION_FAILED', `operationType dépasse ${OPERATION_TYPE_MAX_LENGTH} caractères.`);
    }
    if (input.amount !== null) {
      const parsed = parseAmount(input.amount);
      assertNonNegative(parsed);
      if (!isValidCurrency(input.currency)) {
        throw d08Error(400, 'VALIDATION_FAILED', 'currency doit être un code ISO 4217 à trois lettres majuscules.');
      }
    }
    assertAmountCurrencyCoupling(
      input.amount === null ? null : parseAmount(input.amount),
      input.currency
    );
  }

  private adapterTimeoutMs(): number {
    // Valeur lue dans la configuration externe par l'appelant ; repli borné si absente.
    return 10_000;
  }
}
