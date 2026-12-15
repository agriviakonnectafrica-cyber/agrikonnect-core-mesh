/**
 * Service de réception des webhooks — cœur du CORE-PAY-02.
 *
 * ORDRE DES OPÉRATIONS (chaque étape a une raison d'être à cet endroit) :
 *
 *   1. Résolution du fournisseur au CATALOGUE. Inconnu ⇒ quarantaine
 *      (UNKNOWN_PROVIDER), jamais d'acceptation implicite.
 *   2. Calcul de l'empreinte du corps BRUT + référence protégée. Le corps
 *      lui-même n'est jamais persisté (`x-payload-persistence`).
 *   3. VÉRIFICATION CRYPTOGRAPHIQUE **AVANT** toute écriture. C'est la raison
 *      pour laquelle le reçu peut être immuable : il est inséré une seule fois
 *      avec son verdict définitif déjà connu.
 *   4. Déduplication par `(providerCode, environment, externalNotificationId)`
 *      — unicité partielle du DDL — avec repli par empreinte de payload quand le
 *      fournisseur n'envoie pas d'identifiant (contrat `x-dedup-scope`).
 *   5. Dans UNE SEULE TRANSACTION : insertion du reçu (si nouveau), du
 *      traitement, éventuellement de la référence d'événement, et des
 *      événements Outbox correspondants. Atomique ou rien.
 *
 * Un rejeu concurrent de la même notification ne peut donc pas produire deux
 * reçus : la seconde transaction perd l'arbitrage sur l'index unique et
 * retourne le reçu existant avec `Idempotency-Replayed: true` (HTTP 200).
 */
import { Inject, Injectable } from '@nestjs/common';
import {
  DatabaseService,
  ExternalConfigService,
  TransactionalOutbox,
  formatUtcMicros,
  jcsBytes,
  nowUtcMicros,
  sha256Hex,
  uuidV7,
  writeStructuredLog,
  d08Error
} from '@agrikonnect/core-common';
import { ProviderCatalog } from '../domain/provider-catalog';
import {
  SignatureKeyMaterial,
  SignatureVerdict,
  verifySignatureWithKey
} from '../domain/signature';
import {
  EVENT_DEFINITIONS,
  Pay02EventType,
  eventReferencePayload,
  outboxIdempotencyKey,
  processingPayload,
  receiptPayload
} from '../domain/event-payloads';
import {
  QUARANTINE_REASONS,
  QuarantineReason,
  RECEIPT_STATUSES,
  signatureStatusForVerdict
} from '../domain/status-catalog';
import {
  extractNotificationType,
  extractOperationReferences,
  payloadReferenceOf,
  payloadSha256,
  redact
} from '../domain/redaction';
import { EventReferenceRow, ProcessingRow, ReceiptRow, WebhookRepository } from '../persistence/webhook.repository';
import { SecretResolver } from '../config/secret-resolver';

export interface ReceiveWebhookInput {
  readonly providerCode: string;
  readonly environment: string;
  readonly rawBody: Buffer;
  readonly providerSignature: string | null;
  readonly providerTimestamp: string | null;
  readonly providerNotificationId: string | null;
  readonly correlationId: string;
  readonly causationId: string | null;
  readonly traceparent: string | null;
  readonly producerInstance: string;
  /** Instant de référence, injectable pour un test déterministe. */
  readonly nowMs?: number;
}

export interface ReceiveWebhookResult {
  readonly receipt: ReceiptRow;
  readonly processing: ProcessingRow;
  readonly replayed: boolean;
  readonly signatureVerdict: SignatureVerdict;
  readonly quarantined: boolean;
  readonly quarantineReason: QuarantineReason | null;
}

@Injectable()
export class WebhookReceiptService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(WebhookRepository) private readonly repository: WebhookRepository,
    @Inject(ProviderCatalog) private readonly catalog: ProviderCatalog,
    @Inject(SecretResolver) private readonly secrets: SecretResolver,
    @Inject(TransactionalOutbox) private readonly outbox: TransactionalOutbox,
    @Inject(ExternalConfigService) private readonly config: ExternalConfigService
  ) {}

  async receive(input: ReceiveWebhookInput): Promise<ReceiveWebhookResult> {
    const nowMs = input.nowMs ?? Date.now();
    const receivedAt = formatUtcMicros(nowUtcMicros());

    // ── 1. Fournisseur au catalogue ────────────────────────────────────────
    const resolved = this.catalog.resolve(input.providerCode, input.environment);
    if (!resolved) {
      return this.quarantineUnknownProvider(input, receivedAt, nowMs);
    }

    // ── 2. Empreinte + référence protégée (le corps n'est jamais stocké) ───
    const payloadHash = payloadSha256(input.rawBody);
    const payloadReference = payloadReferenceOf(input.providerCode, input.environment, payloadHash);

    // ── 3. Vérification cryptographique AVANT écriture ─────────────────────
    let verdict: SignatureVerdict;
    try {
      const key = await this.loadKey(resolved.policy);
      verdict = verifySignatureWithKey(resolved.policy, key, {
        rawBody: input.rawBody,
        providedSignature: input.providerSignature,
        providedTimestamp: input.providerTimestamp,
        nowMs
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      writeStructuredLog({
        level: 'WARN',
        service: 'CORE-PAY-02',
        environment: process.env.NODE_ENV ?? 'test',
        instance: input.producerInstance,
        operation: 'signature_key_resolve',
        outcome: 'FAILURE',
        message: 'Matériel de clé indisponible ; webhook placé en quarantaine.',
        errorCode: 'KEY_UNAVAILABLE',
        attributes: { providerCode: input.providerCode, detail: reason.slice(0, 200) }
      });
      return this.quarantineWithReason(
        input,
        receivedAt,
        payloadHash,
        payloadReference,
        'INVALID_SIGNATURE',
        null,
        'KEY_UNAVAILABLE'
      );
    }

    // ── 4. Déduplication ───────────────────────────────────────────────────
    // 4a. Clé privilégiée : identifiant de notification fournisseur.
    if (input.providerNotificationId) {
      const existing = await this.repository.findReceiptByProviderNotification(
        input.providerCode, input.environment, input.providerNotificationId
      );
      if (existing) return this.replayExisting(input, existing, verdict, receivedAt, payloadHash);
    }
    // 4b. Repli contractuel : même corps déjà reçu (empreinte identique).
    const samePayload = await this.repository.findReceiptByPayloadHash(
      input.providerCode, input.environment, payloadHash
    );
    if (samePayload) return this.replayExisting(input, samePayload, verdict, receivedAt, payloadHash);

    // ── 5. Transaction atomique ────────────────────────────────────────────
    if (!verdict.valid) {
      // Reçu INVALIDE : on conserve la PREUVE (l'auditabilité d'une tentative
      // frauduleuse a autant de valeur que celle d'un succès), on trace
      // l'événement catalogue `invalid_signature` et on ne crée AUCUNE
      // référence de rapprochement.
      return this.persistInvalid(input, receivedAt, payloadHash, payloadReference, verdict);
    }
    return this.persistValid(input, receivedAt, payloadHash, payloadReference, verdict);
  }

  // ─────────────────────────── résolution de clé ───────────────────────────

  /**
   * Charge le matériel de clé selon `keyStorage` du catalogue :
   *  - `VAULT_KV_V2`   : secret lu dynamiquement (`secret_ref`), jamais en base ;
   *  - `VAULT_TRANSIT` : nom de clé Transit (vérification déléguée, non supportée
   *    localement → refus explicite plutôt que faux positif).
   */
  private async loadKey(policy: { keyStorage: string; secretReference: string }): Promise<SignatureKeyMaterial> {
    if (policy.keyStorage === 'VAULT_TRANSIT') {
      return { secret: null, transitKeyName: policy.secretReference, keyVersion: 'transit' };
    }
    const resolvedSecret = await this.secrets.resolve(policy.secretReference);
    const raw = Object.values(resolvedSecret.values)[0];
    if (!raw) throw new Error('Secret fournisseur vide.');
    return {
      secret: Buffer.from(raw, 'utf8'),
      transitKeyName: null,
      keyVersion: resolvedSecret.contentDigest.slice(0, 12)
    };
  }

  // ─────────────────────────── cas de quarantaine ───────────────────────────

  private async quarantineUnknownProvider(
    input: ReceiveWebhookInput,
    receivedAt: string,
    nowMs: number
  ): Promise<ReceiveWebhookResult> {
    const payloadHash = payloadSha256(input.rawBody);
    const payloadReference = payloadReferenceOf(input.providerCode, input.environment, payloadHash);
    const verdict: SignatureVerdict = Object.freeze({
      valid: false,
      code: 'UNKNOWN_PROVIDER',
      message: 'Fournisseur non déclaré au catalogue.',
      providerTimestamp: null
    });
    return this.quarantineWithReason(input, receivedAt, payloadHash, payloadReference, 'UNKNOWN_PROVIDER', verdict, 'UNKNOWN_PROVIDER', nowMs);
  }

  private async quarantineWithReason(
    input: ReceiveWebhookInput,
    receivedAt: string,
    payloadHash: string,
    payloadReference: string,
    reason: QuarantineReason,
    verdict: SignatureVerdict | null,
    code: string,
    nowMs?: number
  ): Promise<ReceiveWebhookResult> {
    const receiptId = uuidV7();
    const processingId = uuidV7();
    const effectiveVerdict: SignatureVerdict = verdict ?? Object.freeze({
      valid: false,
      code: code as SignatureVerdict['code'],
      message: 'Matériel de clé indisponible.',
      providerTimestamp: null
    });
    const notificationType = this.notificationTypeOf(input, null) ?? 'UNKNOWN';
    const externalNotificationId = input.providerNotificationId;

    const outcome = await this.database.transaction(async (client) => {
      const receipt = await this.repository.insertReceipt(client, {
        id: receiptId,
        providerCode: input.providerCode,
        providerEnvironment: input.environment,
        externalNotificationId,
        notificationType,
        payloadHash,
        payloadReference,
        signatureValidationStatus: 'UNKNOWN',
        receiptStatus: 'REJECTED',
        receivedAt,
        verifiedAt: null
      });
      // Déduplication concurrente : un autre appel a gagné l'insertion.
      if (!receipt) return null;

      const processing = await this.repository.insertProcessing(client, {
        id: processingId,
        webhookReceiptId: receiptId,
        processingAttempt: 1,
        processingStatus: 'QUARANTINED',
        processingResultCode: reason,
        errorSummary: effectiveVerdict.message,
        correlationId: input.correlationId,
        startedAt: receivedAt,
        nextRetryAt: null,
        quarantineReason: reason,
        quarantinedAt: receivedAt
      });

      await this.appendEvent(client, {
        eventType: 'payment.webhook.rejected.v1',
        subjectId: receiptId,
        aggregateId: receiptId,
        payload: receiptPayload({
          id: receiptId,
          providerCode: input.providerCode,
          providerEnvironment: input.environment,
          notificationType,
          payloadHash,
          payloadReference,
          signatureValidationStatus: 'UNKNOWN',
          receiptStatus: 'REJECTED',
          receivedAt
        }),
        correlationId: input.correlationId,
        causationId: input.causationId,
        occurredAt: receivedAt,
        input
      });

      return { receipt, processing };
    });

    if (!outcome) {
      const existing = await this.findExistingByInput(input, payloadHash);
      if (existing) {
        return {
          receipt: existing, processing: (await this.repository.findLatestProcessing(existing.id))!,
          replayed: true, signatureVerdict: effectiveVerdict, quarantined: true, quarantineReason: reason
        };
      }
      throw d08Error(409, 'DUPLICATE_RACE_LOST', 'Un reçu identique a été créé concurremment.', true);
    }

    return {
      receipt: outcome.receipt,
      processing: outcome.processing,
      replayed: false,
      signatureVerdict: effectiveVerdict,
      quarantined: true,
      quarantineReason: reason
    };
  }

  // ─────────────────────────── persistance valide ───────────────────────────

  private async persistValid(
    input: ReceiveWebhookInput,
    receivedAt: string,
    payloadHash: string,
    payloadReference: string,
    verdict: SignatureVerdict
  ): Promise<ReceiveWebhookResult> {
    const receiptId = uuidV7();
    const processingId = uuidV7();
    const referenceId = uuidV7();
    const notificationType = this.notificationTypeOf(input, verdict) ?? 'UNKNOWN';
    const body = this.parseBodySafe(input.rawBody);
    const refs = extractOperationReferences(body);
    const externalNotificationId = input.providerNotificationId;

    const outcome = await this.database.transaction(async (client) => {
      const receipt = await this.repository.insertReceipt(client, {
        id: receiptId,
        providerCode: input.providerCode,
        providerEnvironment: input.environment,
        externalNotificationId,
        notificationType,
        payloadHash,
        payloadReference,
        signatureValidationStatus: signatureStatusForVerdict(true),
        receiptStatus: 'VERIFIED',
        receivedAt,
        verifiedAt: receivedAt
      });
      if (!receipt) return null;

      const processing = await this.repository.insertProcessing(client, {
        id: processingId,
        webhookReceiptId: receiptId,
        processingAttempt: 1,
        processingStatus: 'PENDING',
        processingResultCode: null,
        errorSummary: null,
        correlationId: input.correlationId,
        startedAt: receivedAt,
        nextRetryAt: null
      });

      // Référence de rapprochement : exigée par le DDL (au moins une référence).
      const reference = await this.repository.insertEventReference(client, {
        id: referenceId,
        webhookReceiptId: receiptId,
        eventType: notificationType,
        externalOperationReference: refs.external,
        internalOperationReference: refs.internal,
        destinationService: 'CORE-PAY-01',
        referenceStatus: 'PENDING',
        createdAt: receivedAt
      });

      // 3 événements catalogue dans la MÊME transaction.
      await this.appendEvent(client, {
        eventType: 'payment.webhook.received.v1',
        subjectId: receiptId,
        aggregateId: receiptId,
        payload: receiptPayload({
          id: receiptId,
          providerCode: input.providerCode,
          providerEnvironment: input.environment,
          notificationType,
          payloadHash,
          payloadReference,
          signatureValidationStatus: 'VALID',
          receiptStatus: 'VERIFIED',
          receivedAt
        }),
        correlationId: input.correlationId,
        causationId: input.causationId,
        occurredAt: receivedAt,
        input
      });
      await this.appendEvent(client, {
        eventType: 'payment.webhook.verified.v1',
        subjectId: receiptId,
        aggregateId: receiptId,
        payload: receiptPayload({
          id: receiptId,
          providerCode: input.providerCode,
          providerEnvironment: input.environment,
          notificationType,
          payloadHash,
          payloadReference,
          signatureValidationStatus: 'VALID',
          receiptStatus: 'VERIFIED',
          receivedAt
        }),
        correlationId: input.correlationId,
        causationId: input.causationId,
        occurredAt: receivedAt,
        input
      });
      await this.appendEvent(client, {
        eventType: 'payment.webhook.processing_started.v1',
        subjectId: processingId,
        aggregateId: processingId,
        payload: processingPayload({
          id: processingId,
          webhookReceiptId: receiptId,
          processingAttempt: 1,
          processingStatus: 'PENDING',
          processingResultCode: null,
          errorSummary: null,
          startedAt: receivedAt,
          completedAt: null
        }),
        correlationId: input.correlationId,
        causationId: input.causationId,
        occurredAt: receivedAt,
        input
      });

      return { receipt, processing, reference };
    });

    if (!outcome) {
      const existing = await this.findExistingByInput(input, payloadHash);
      if (existing) {
        const processing = (await this.repository.findLatestProcessing(existing.id))!;
        return {
          receipt: existing, processing, replayed: true, signatureVerdict: verdict,
          quarantined: processing.processing_status === 'QUARANTINED',
          quarantineReason: (processing.quarantine_reason as QuarantineReason | null)
        };
      }
      throw d08Error(409, 'DUPLICATE_RACE_LOST', 'Un reçu identique a été créé concurremment.', true);
    }

    // Le référencement est publié dans une seconde transaction courte : la
    // publication est un effet observable distinct de la réception.
    await this.publishReference(outcome.reference, input);

    return {
      receipt: outcome.receipt,
      processing: outcome.processing,
      replayed: false,
      signatureVerdict: verdict,
      quarantined: false,
      quarantineReason: null
    };
  }

  // ─────────────────────────── persistance invalide ───────────────────────────

  private async persistInvalid(
    input: ReceiveWebhookInput,
    receivedAt: string,
    payloadHash: string,
    payloadReference: string,
    verdict: SignatureVerdict
  ): Promise<ReceiveWebhookResult> {
    const receiptId = uuidV7();
    const processingId = uuidV7();
    const notificationType = this.notificationTypeOf(input, verdict) ?? 'UNKNOWN';
    const externalNotificationId = input.providerNotificationId;
    const reason: QuarantineReason = verdict.code === 'TIMESTAMP_OUT_OF_WINDOW'
      ? 'REPLAY_WINDOW_EXCEEDED'
      : 'INVALID_SIGNATURE';

    const outcome = await this.database.transaction(async (client) => {
      const receipt = await this.repository.insertReceipt(client, {
        id: receiptId,
        providerCode: input.providerCode,
        providerEnvironment: input.environment,
        externalNotificationId,
        notificationType,
        payloadHash,
        payloadReference,
        signatureValidationStatus: signatureStatusForVerdict(false),
        receiptStatus: 'INVALID_SIGNATURE',
        receivedAt,
        verifiedAt: null
      });
      if (!receipt) return null;

      const processing = await this.repository.insertProcessing(client, {
        id: processingId,
        webhookReceiptId: receiptId,
        processingAttempt: 1,
        processingStatus: 'QUARANTINED',
        processingResultCode: verdict.code,
        errorSummary: verdict.message,
        correlationId: input.correlationId,
        startedAt: receivedAt,
        nextRetryAt: null,
        quarantineReason: reason,
        quarantinedAt: receivedAt
      });

      await this.appendEvent(client, {
        eventType: 'payment.webhook.invalid_signature.v1',
        subjectId: receiptId,
        aggregateId: receiptId,
        payload: receiptPayload({
          id: receiptId,
          providerCode: input.providerCode,
          providerEnvironment: input.environment,
          notificationType,
          payloadHash,
          payloadReference,
          signatureValidationStatus: 'INVALID',
          receiptStatus: 'INVALID_SIGNATURE',
          receivedAt
        }),
        correlationId: input.correlationId,
        causationId: input.causationId,
        occurredAt: receivedAt,
        input
      });

      return { receipt, processing };
    });

    if (!outcome) {
      const existing = await this.findExistingByInput(input, payloadHash);
      if (existing) {
        return {
          receipt: existing, processing: (await this.repository.findLatestProcessing(existing.id))!,
          replayed: true, signatureVerdict: verdict, quarantined: true, quarantineReason: reason
        };
      }
      throw d08Error(409, 'DUPLICATE_RACE_LOST', 'Un reçu identique a été créé concurremment.', true);
    }

    return {
      receipt: outcome.receipt,
      processing: outcome.processing,
      replayed: false,
      signatureVerdict: verdict,
      quarantined: true,
      quarantineReason: reason
    };
  }

  // ─────────────────────────── helpers internes ───────────────────────────

  private async replayExisting(
    input: ReceiveWebhookInput,
    existing: ReceiptRow,
    verdict: SignatureVerdict,
    receivedAt: string,
    payloadHash: string
  ): Promise<ReceiveWebhookResult> {
    const processing = await this.repository.findLatestProcessing(existing.id);
    if (!processing) throw d08Error(500, 'STATE_INCONSISTENT', 'Reçu sans traitement associé.');

    // Trace de l'observation du doublon. L'événement `duplicate` décrit UN FAIT
    // DU REÇU (pas de l'appel) : sa clé d'idempotence Outbox est donc stable par
    // reçu. Deux rejeux concurrents du même reçu produisent la même clé — la
    // seconde écriture est un doublon légitime, pas une erreur d'appel. On
    // l'absorbe : la preuve du rejeu reste la réponse 200 + l'en-tête
    // `Idempotency-Replayed`, et le reçu lui-même demeure l'unique vérité.
    try {
      await this.database.transaction(async (client) => {
        await this.appendEvent(client, {
          eventType: 'payment.webhook.duplicate.v1',
          subjectId: existing.id,
          aggregateId: existing.id,
          payload: receiptPayload({
            id: existing.id,
            providerCode: existing.provider_code,
            providerEnvironment: existing.provider_environment,
            notificationType: existing.notification_type,
            payloadHash: existing.payload_hash,
            payloadReference: existing.payload_reference,
            signatureValidationStatus: existing.signature_validation_status,
            receiptStatus: existing.receipt_status,
            receivedAt: existing.received_at.toISOString()
          }),
          correlationId: input.correlationId,
          causationId: input.causationId,
          occurredAt: receivedAt,
          input
        });
      });
    } catch (error) {
      // SEULE la collision d'unicité de l'Outbox est tolérée (fait déjà tracé).
      // Toute autre erreur (base indisponible, contrainte violée) doit remonter.
      const coded = error as { code?: string; constraint?: string };
      if (coded.code !== '23505' || coded.constraint !== 'uq_technical_outbox_event_idempotency') throw error;
    }

    return {
      receipt: existing,
      processing,
      replayed: true,
      signatureVerdict: verdict,
      quarantined: processing.processing_status === 'QUARANTINED',
      quarantineReason: (processing.quarantine_reason as QuarantineReason | null)
    };
  }

  private async findExistingByInput(input: ReceiveWebhookInput, payloadHash: string): Promise<ReceiptRow | null> {
    if (input.providerNotificationId) {
      const byNotification = await this.repository.findReceiptByProviderNotification(
        input.providerCode, input.environment, input.providerNotificationId
      );
      if (byNotification) return byNotification;
    }
    return this.repository.findReceiptByPayloadHash(input.providerCode, input.environment, payloadHash);
  }

  private parseBodySafe(rawBody: Buffer): Record<string, unknown> {
    try {
      const parsed = JSON.parse(rawBody.toString('utf8')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
      return {};
    } catch {
      return {};
    }
  }

  private notificationTypeOf(input: ReceiveWebhookInput, verdict: SignatureVerdict | null): string | null {
    void verdict;
    const body = this.parseBodySafe(input.rawBody);
    const known = this.catalog.knownNotificationTypes(input.providerCode, input.environment);
    const fromBody = extractNotificationType(body, null);
    if (fromBody) return fromBody;
    return known.length > 0 ? known[0]! : null;
  }

  /**
   * Écrit un événement Outbox. La clé d'idempotence vient du catalogue
   * (`outboxIdempotencyKey`) : deux écritures du même événement sont
   * impossibles (index unique `uq_technical_outbox_event_idempotency`).
   */
  private async appendEvent(
    client: Parameters<Parameters<DatabaseService['transaction']>[0]>[0],
    args: {
      eventType: Pay02EventType;
      subjectId: string;
      aggregateId: string;
      payload: Record<string, unknown>;
      correlationId: string;
      causationId: string | null;
      occurredAt: string;
      input: ReceiveWebhookInput;
    }
  ): Promise<void> {
    const definition = EVENT_DEFINITIONS[args.eventType];
    await this.outbox.append(client, {
      eventType: definition.eventType,
      eventVersion: definition.eventVersion,
      aggregateType: definition.aggregateType,
      aggregateId: args.aggregateId,
      payload: args.payload,
      payloadReference: null,
      correlationId: args.correlationId,
      causationId: args.causationId,
      idempotencyKey: outboxIdempotencyKey(args.eventType, args.subjectId),
      occurredAt: args.occurredAt,
      schemaVersion: definition.schemaVersion,
      partitionKey: args.subjectId,
      dataClassification: definition.dataClassification,
      producerInstance: args.input.producerInstance,
      traceparent: args.input.traceparent ?? '00-00000000000000000000000000000000-0000000000000000-00'
    });
  }

  /**
   * Publie la référence de rapprochement : `payment.webhook.reconciled.v1`.
   * L'événement n'est émis QUE si la référence existe réellement — on ne
   * « rapproche » pas dans le vide.
   */
  private async publishReference(reference: EventReferenceRow, input: ReceiveWebhookInput): Promise<void> {
    const publishedAt = formatUtcMicros(nowUtcMicros());
    await this.database.transaction(async (client) => {
      const updated = await this.repository.markReferencePublished(client, reference.id, publishedAt, 'PUBLISHED');
      if (!updated) return;
      await this.appendEvent(client, {
        eventType: 'payment.webhook.reconciled.v1',
        subjectId: updated.id,
        aggregateId: updated.id,
        payload: eventReferencePayload({
          id: updated.id,
          webhookReceiptId: updated.webhook_receipt_id,
          eventType: updated.event_type,
          externalOperationReference: updated.external_operation_reference,
          internalOperationReference: updated.internal_operation_reference,
          destinationService: updated.destination_service,
          referenceStatus: updated.reference_status,
          createdAt: updated.created_at.toISOString(),
          publishedAt: updated.published_at ? updated.published_at.toISOString() : null
        }),
        correlationId: input.correlationId,
        causationId: input.causationId,
        occurredAt: publishedAt,
        input
      });
    });
  }

  /** Reprogramme ou termine un traitement — utilisé par le retraitement contrôlé. */
  async completeProcessing(
    receiptId: string,
    processingId: string,
    decision: { status: 'SUCCEEDED' | 'RETRY_SCHEDULED' | 'FAILED' | 'QUARANTINED'; resultCode: string; errorSummary: string | null },
    correlationId: string,
    producerInstance: string
  ): Promise<ProcessingRow> {
    const completedAt = formatUtcMicros(nowUtcMicros());
    const input: ReceiveWebhookInput = {
      providerCode: '', environment: '', rawBody: Buffer.alloc(0), providerSignature: null,
      providerTimestamp: null, providerNotificationId: null, correlationId, causationId: null,
      traceparent: null, producerInstance
    };
    return this.database.transaction(async (client) => {
      const updated = await this.repository.completeProcessing(
        client, processingId, decision.status, decision.resultCode, decision.errorSummary, completedAt
      );
      if (!updated) throw d08Error(404, 'NOT_FOUND', 'Traitement introuvable.');
      const eventType: Pay02EventType = decision.status === 'SUCCEEDED'
        ? 'payment.webhook.processing_succeeded.v1'
        : decision.status === 'RETRY_SCHEDULED'
          ? 'payment.webhook.processing_retry_scheduled.v1'
          : 'payment.webhook.processing_failed.v1';
      await this.appendEvent(client, {
        eventType,
        subjectId: updated.id,
        aggregateId: updated.id,
        payload: processingPayload({
          id: updated.id,
          webhookReceiptId: updated.webhook_receipt_id,
          processingAttempt: updated.processing_attempt,
          processingStatus: updated.processing_status,
          processingResultCode: updated.processing_result_code,
          errorSummary: updated.error_summary,
          startedAt: updated.started_at.toISOString(),
          completedAt: updated.completed_at ? updated.completed_at.toISOString() : null
        }),
        correlationId,
        causationId: null,
        occurredAt: completedAt,
        input
      });
      void receiptId;
      return updated;
    });
  }

  /**
   * Republie une référence existante (`POST …/publication`).
   *
   * Idempotent par construction : la clé d'idempotence de l'événement
   * `payment.webhook.reconciled.v1` est `<eventReferenceId>`, invariante. Une
   * seconde publication met à jour `published_at` mais ne crée pas d'événement
   * Outbox supplémentaire (index unique) — on capture la violation d'unicité
   * comme un succès idempotent.
   */
  async publishReferenceById(referenceId: string, correlationId: string): Promise<EventReferenceRow> {
    const reference = await this.repository.findEventReferenceById(referenceId);
    if (!reference) throw d08Error(404, 'NOT_FOUND', 'Référence d’événement introuvable.');
    const publishedAt = formatUtcMicros(nowUtcMicros());
    const producerInstance = `CORE-PAY-02-${process.pid}`;
    const input: ReceiveWebhookInput = {
      providerCode: '', environment: '', rawBody: Buffer.alloc(0), providerSignature: null,
      providerTimestamp: null, providerNotificationId: null, correlationId, causationId: null,
      traceparent: null, producerInstance
    };
    try {
      return await this.database.transaction(async (client) => {
        const updated = await this.repository.markReferencePublished(client, reference.id, publishedAt, 'PUBLISHED');
        if (!updated) throw d08Error(404, 'NOT_FOUND', 'Référence d’événement introuvable.');
        await this.appendEvent(client, {
          eventType: 'payment.webhook.reconciled.v1',
          subjectId: updated.id,
          aggregateId: updated.id,
          payload: eventReferencePayload({
            id: updated.id,
            webhookReceiptId: updated.webhook_receipt_id,
            eventType: updated.event_type,
            externalOperationReference: updated.external_operation_reference,
            internalOperationReference: updated.internal_operation_reference,
            destinationService: updated.destination_service,
            referenceStatus: updated.reference_status,
            createdAt: updated.created_at.toISOString(),
            publishedAt: updated.published_at ? updated.published_at.toISOString() : null
          }),
          correlationId,
          causationId: null,
          occurredAt: publishedAt,
          input
        });
        return updated;
      });
    } catch (error) {
      // Republication : l'événement existe déjà (clé stable). C'est un succès
      // idempotent, pas une erreur — on retourne l'état courant.
      const coded = error as { code?: string };
      if (coded.code === '23505') {
        const current = await this.repository.findEventReferenceById(referenceId);
        if (current) return current;
      }
      throw error;
    }
  }

  /**
   * Ouvre une NOUVELLE tentative de traitement sans toucher au reçu (immuable).
   * `processingAttempt` est incrémenté par la base (MAX + 1 sous transaction).
   */
  async startReprocessing(
    receiptId: string,
    reason: string,
    correlationId: string,
    producerInstance: string
  ): Promise<ProcessingRow> {
    const now = formatUtcMicros(nowUtcMicros());
    const input: ReceiveWebhookInput = {
      providerCode: '', environment: '', rawBody: Buffer.alloc(0), providerSignature: null,
      providerTimestamp: null, providerNotificationId: null, correlationId, causationId: null,
      traceparent: null, producerInstance
    };
    return this.database.transaction(async (client) => {
      const attempt = await this.repository.nextProcessingAttempt(client, receiptId);
      const processing = await this.repository.insertProcessing(client, {
        id: uuidV7(),
        webhookReceiptId: receiptId,
        processingAttempt: attempt,
        processingStatus: 'PENDING',
        processingResultCode: 'REPROCESSING_REQUESTED',
        errorSummary: reason.slice(0, 500),
        correlationId,
        startedAt: now,
        nextRetryAt: null
      });
      await this.appendEvent(client, {
        eventType: 'payment.webhook.processing_started.v1',
        subjectId: processing.id,
        aggregateId: processing.id,
        payload: processingPayload({
          id: processing.id,
          webhookReceiptId: receiptId,
          processingAttempt: processing.processing_attempt,
          processingStatus: processing.processing_status,
          processingResultCode: processing.processing_result_code,
          errorSummary: processing.error_summary,
          startedAt: processing.started_at.toISOString(),
          completedAt: null
        }),
        correlationId,
        causationId: null,
        occurredAt: now,
        input
      });
      return processing;
    });
  }

  /** Métadonnées d'audit expurgées pour CORE-OBS-01. */
  auditPayloadFor(result: ReceiveWebhookResult): Record<string, unknown> {
    return redact({
      receiptId: result.receipt.id,
      providerCode: result.receipt.provider_code,
      providerEnvironment: result.receipt.provider_environment,
      notificationType: result.receipt.notification_type,
      payloadHash: result.receipt.payload_hash,
      receiptStatus: result.receipt.receipt_status,
      signatureVerdict: result.signatureVerdict.code,
      signatureCode: result.signatureVerdict.code,
      processingStatus: result.processing.processing_status,
      replayed: result.replayed,
      quarantined: result.quarantined,
      quarantineReason: result.quarantineReason
    }) as Record<string, unknown>;
  }
}

/** Exposé pour les tests : un corps canonique stable (JCS) sert d'empreinte de requête. */
export function canonicalRequestDigest(body: unknown): string {
  return sha256Hex(jcsBytes(body));
}

/** Réexport de la liste fermée, utile aux tests de conformité DDL. */
export const RECEIPT_STATUS_CATALOG = RECEIPT_STATUSES;
/** Liste fermée des raisons de quarantaine. */
export const QUARANTINE_REASON_CATALOG = QUARANTINE_REASONS;
