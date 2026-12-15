/**
 * Payloads d'événements — tests unitaires.
 *
 * Vérifie que la charge publiée dans l'outbox est EXACTEMENT celle décrite par
 * les exemples du catalogue, et qu'aucun champ sensible ne s'y glisse.
 */
import {
  EVENT_DEFINITIONS,
  PAY_02_EVENT_TYPES,
  eventReferencePayload,
  outboxIdempotencyKey,
  processingPayload,
  receiptPayload
} from '../../src/domain/event-payloads';
import { isSensitiveKey } from '../../src/domain/redaction';

const receipt = {
  id: '018f0f2e-7c1a-7961-81a7-000000000961',
  providerCode: 'example-providercode',
  providerEnvironment: 'example-providerenvironment',
  notificationType: 'example-notificationtype',
  payloadHash: 'a'.repeat(64),
  payloadReference: 'vault://payments/webhooks/x/y/z',
  signatureValidationStatus: 'VALID',
  receiptStatus: 'VERIFIED',
  receivedAt: '2026-12-08T12:00:00Z'
};

describe('receiptPayload — miroir de l’exemple du catalogue', () => {
  it('produit exactement les neuf champs attendus, sans plus', () => {
    const payload = receiptPayload(receipt);
    expect(Object.keys(payload).sort()).toEqual([
      'notificationType',
      'payloadHash',
      'payloadReference',
      'providerCode',
      'providerEnvironment',
      'receiptStatus',
      'receivedAt',
      'signatureValidationStatus',
      'webhookReceiptId'
    ].sort());
  });

  it('ne contient aucun champ sensible', () => {
    for (const key of Object.keys(receiptPayload(receipt))) {
      expect(isSensitiveKey(key)).toBe(false);
    }
  });

  it('ne transporte jamais le corps fournisseur', () => {
    const payload = receiptPayload(receipt);
    expect(JSON.stringify(payload)).not.toContain('card');
    expect(payload).not.toHaveProperty('rawBody');
    expect(payload).not.toHaveProperty('body');
  });

  it('identifie le reçu par son UUIDv7', () => {
    expect(receiptPayload(receipt).webhookReceiptId).toBe(receipt.id);
  });
});

describe('processingPayload', () => {
  const processing = {
    id: '018f0f2e-7c1a-7961-81a7-000000000962',
    webhookReceiptId: receipt.id,
    processingAttempt: 2,
    processingStatus: 'RETRY_SCHEDULED',
    processingResultCode: 'PROVIDER_TIMEOUT',
    errorSummary: 'Délai fournisseur dépassé',
    startedAt: '2026-12-08T12:00:00Z',
    completedAt: null
  };

  it('expose la tentative et son statut', () => {
    const payload = processingPayload(processing);
    expect(payload.processingAttempt).toBe(2);
    expect(payload.processingStatus).toBe('RETRY_SCHEDULED');
    expect(payload.webhookProcessingId).toBe(processing.id);
  });

  it('tolère un résumé d’erreur absent sans clé manquante', () => {
    const payload = processingPayload({ ...processing, errorSummary: null, completedAt: null });
    expect(payload.errorSummary).toBeNull();
    expect(payload.completedAt).toBeNull();
  });
});

describe('eventReferencePayload', () => {
  const reference = {
    id: '018f0f2e-7c1a-7961-81a7-000000000963',
    webhookReceiptId: receipt.id,
    eventType: 'payment.captured',
    externalOperationReference: 'TX-123',
    internalOperationReference: null,
    destinationService: 'CORE-PAY-01',
    referenceStatus: 'PUBLISHED',
    createdAt: '2026-12-08T12:00:00Z',
    publishedAt: '2026-12-08T12:00:05Z'
  };

  it('porte les références d’opération nécessaires au rapprochement', () => {
    const payload = eventReferencePayload(reference);
    expect(payload.externalOperationReference).toBe('TX-123');
    expect(payload.eventReferenceId).toBe(reference.id);
    expect(payload.destinationService).toBe('CORE-PAY-01');
  });

  it('aucune référence interne inventée quand elle est absente', () => {
    expect(eventReferencePayload(reference).internalOperationReference).toBeNull();
  });
});

describe('EVENT_DEFINITIONS — cohérence interne', () => {
  it('chaque définition porte un aggregate_type en majuscules stables', () => {
    for (const definition of Object.values(EVENT_DEFINITIONS)) {
      expect(definition.aggregateType).toMatch(/^[A-Z_]+$/);
    }
  });

  it('les définitions WebhookReceipt sont classées SECRET (catalogue)', () => {
    for (const definition of Object.values(EVENT_DEFINITIONS)) {
      if (definition.payloadDefinition === 'WebhookReceipt') {
        expect(definition.dataClassification).toBe('SECRET');
      }
    }
  });

  it('les définitions WebhookProcessing et WebhookEventReference sont CONFIDENTIEL', () => {
    for (const definition of Object.values(EVENT_DEFINITIONS)) {
      if (definition.payloadDefinition !== 'WebhookReceipt') {
        expect(definition.dataClassification).toBe('CONFIDENTIEL');
      }
    }
  });

  it('aucune définition ne référence un payload hors catalogue', () => {
    const allowed = ['WebhookReceipt', 'WebhookProcessing', 'WebhookEventReference'];
    for (const definition of Object.values(EVENT_DEFINITIONS)) {
      expect(allowed).toContain(definition.payloadDefinition);
    }
  });

  describe('clés d’idempotence Outbox — stabilité par FAIT, pas par appel', () => {
    it('`duplicate` a une clé stable par reçu : deux rejeux produisent la MÊME clé', () => {
      // Régression Lot 7 : la course de rejeu produisait un 409 parce que deux
      // rejeux concurrents inséraient le même événement `duplicate`. La clé
      // doit rester stable par reçu (fait), et l'insertion être tolérante.
      const recu = '01a265c9-1613-7a1b-84fa-133595c4a9f7';
      const premiere = outboxIdempotencyKey('payment.webhook.duplicate.v1', recu);
      const seconde = outboxIdempotencyKey('payment.webhook.duplicate.v1', recu);
      expect(premiere).toBe(seconde);
      expect(premiere).toBe(`${recu}:DUPLICATE`);
    });

    it('toute clé est bornée et sans caractère hors [A-Za-z0-9_:-]', () => {
      const recu = '01a265c9-1613-7a1b-84fa-133595c4a9f7';
      for (const type of PAY_02_EVENT_TYPES) {
        const cle = outboxIdempotencyKey(type, recu);
        expect(cle.length).toBeGreaterThan(0);
        expect(cle.length).toBeLessThanOrEqual(512);
        expect(cle).toMatch(/^[A-Za-z0-9_:-]+$/);
      }
    });

    it('deux reçus DIFFÉRENTS ne partagent jamais une clé', () => {
      const a = outboxIdempotencyKey('payment.webhook.received.v1', 'recu-A');
      const b = outboxIdempotencyKey('payment.webhook.received.v1', 'recu-B');
      expect(a).not.toBe(b);
    });
  });
});
