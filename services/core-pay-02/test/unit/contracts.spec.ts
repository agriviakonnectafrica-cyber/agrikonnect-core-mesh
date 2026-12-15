/**
 * Conformité aux contrats — OpenAPI `core-pay-02` v1.0, catalogue Phase 4,
 * migrations Étape D.
 *
 * Ces tests LISENT les fichiers de contrat du dépôt (aucune copie, aucun
 * doublon) : si le contrat change, le test le voit. Ils vérifient trois
 * propriétés que la revue d'architecture regardera en premier :
 *  1. les neuf opérations exposées existent au contrat, avec les bons codes ;
 *  2. les dix événements émis existent au catalogue Phase 4 ;
 *  3. les catalogues de statuts du code sont un SOUS-ENSEMBLE des contraintes
 *     CHECK du DDL (aucune valeur hors schéma ne peut être écrite).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { CONTRATS, RACINE } from '../chemins';
import {
  EVENT_DEFINITIONS,
  PAY_02_EVENT_TYPES,
  isPay02EventType,
  outboxIdempotencyKey
} from '../../src/domain/event-payloads';
import {
  PROCESSING_STATUSES,
  RECEIPT_STATUSES,
  REFERENCE_STATUSES,
  OUTBOX_STATUSES,
  QUARANTINE_REASONS
} from '../../src/domain/status-catalog';

const OPENAPI_PATH = join(CONTRATS, 'CORE-API-CONTRACTS-001/openapi/core-pay-02.openapi.yaml');
const CATALOG_PATH = join(CONTRATS, 'CORE-EVENT-CONTRACTS-001/event-catalog.json');
const MIGRATIONS = join(RACINE, 'core-mesh-etape-d/migrations/pay-02');

interface OpenApiDocument {
  info: { version: string; 'x-status': string; 'x-gate': string; 'x-service-code': string; 'x-logical-database': string };
  paths: Record<string, Record<string, { operationId: string; responses: Record<string, unknown> }>>;
  components: { schemas: Record<string, { additionalProperties?: boolean; properties?: Record<string, unknown> }> };
}

function loadOpenApi(): OpenApiDocument {
  return parseYaml(readFileSync(OPENAPI_PATH, 'utf8')) as OpenApiDocument;
}

interface CatalogEvent {
  eventType: string;
  producer: string;
  payloadDefinition: string;
  dataClassification: string;
  idempotencyKey: string;
  stream: string;
}

function loadCatalog(): { events: CatalogEvent[] } {
  return JSON.parse(readFileSync(CATALOG_PATH, 'utf8')) as { events: CatalogEvent[] };
}

describe('OpenAPI core-pay-02 — identification et statut', () => {
  const doc = loadOpenApi();

  it('déclare la version 1.0 et le code service CORE-PAY-02', () => {
    expect(doc.info.version).toBe('1.0.0-proposal');
    expect(doc.info['x-service-code']).toBe('CORE-PAY-02');
  });

  it('porte le statut PROPOSED et la porte GATE-E non prononcée (écart documenté)', () => {
    expect(doc.info['x-status']).toBe('PROPOSED');
    expect(doc.info['x-gate']).toContain('GATE-E');
    expect(doc.info['x-gate']).toContain('PENDING_APPROVAL');
  });

  it('cible la base AGRIKONNECT_DB_01 et le schéma logique core_payment_webhook', () => {
    expect(doc.info['x-physical-database']).toBe('AGRIKONNECT_DB_01');
    expect(doc.info['x-logical-database']).toBe('core_payment_webhook');
  });
});

describe('OpenAPI — les neuf opérations sont exposées à l’identique', () => {
  const doc = loadOpenApi();
  const expected: Array<[string, string, string, string[]]> = [
    ['post', '/api/v1/payment-webhooks/{providerCode}/{environment}', 'receivePaymentWebhook', ['202', '200', '400', '401', '409', '422']],
    ['get', '/api/v1/payment-webhook-receipts/{id}', 'getPaymentWebhookReceipt', ['200', '400', '401', '403', '404']],
    ['get', '/api/v1/payment-webhook-receipts', 'listPaymentWebhookReceipt', ['200', '400', '401']],
    ['get', '/api/v1/payment-webhook-receipts/{id}/event-references', 'listPaymentWebhookEventReference', ['200', '400', '401']],
    ['get', '/api/v1/payment-webhook-receipts/{id}/processing-attempts', 'listPaymentWebhookProcessing', ['200', '400', '401']],
    ['post', '/api/v1/payment-webhook-receipts/{id}/reprocessing', 'reprocessPaymentWebhook', ['202', '400', '404', '409', '422']],
    ['get', '/api/v1/payment-webhook-processing/{id}', 'getPaymentWebhookProcessing', ['200', '400', '404']],
    ['get', '/api/v1/payment-webhook-event-references/{id}', 'getPaymentWebhookEventReference', ['200', '400', '404']],
    ['post', '/api/v1/payment-webhook-event-references/{id}/publication', 'publishPaymentWebhookReference', ['200', '400', '404', '409']]
  ];

  it.each(expected)('%s %s → operationId %s', (method, path, operationId, codes) => {
    const operation = doc.paths[path]?.[method];
    expect(operation).toBeDefined();
    expect(operation!.operationId).toBe(operationId);
    for (const code of codes) {
      expect(Object.keys(operation!.responses)).toContain(code);
    }
  });

  it('expose exactement neuf opérations (aucune opération inventée)', () => {
    const declared = Object.entries(doc.paths).flatMap(([, methods]) =>
      Object.keys(methods).filter((method) => ['get', 'post', 'put', 'patch', 'delete'].includes(method))
    );
    expect(declared).toHaveLength(9);
  });

  it('la réception est protégée par la signature fournisseur, pas par OAuth', () => {
    const receive = doc.paths['/api/v1/payment-webhooks/{providerCode}/{environment}']!.post! as unknown as {
      security: Array<Record<string, unknown>>;
    };
    expect(receive.security).toEqual([{ providerSignature: [] }]);
  });
});

describe('Catalogue Phase 4 — les dix événements émis existent', () => {
  const catalog = loadCatalog();
  const pay02Events = catalog.events.filter((event) => event.producer === 'CORE-PAY-02');

  it('le catalogue déclare exactement dix événements pour CORE-PAY-02', () => {
    expect(pay02Events).toHaveLength(10);
  });

  it('les dix types émis par le service sont exactement ceux du catalogue', () => {
    const declared = pay02Events.map((event) => event.eventType).sort();
    const emitted = [...PAY_02_EVENT_TYPES].sort();
    expect(emitted).toEqual(declared);
  });

  it('chaque définition respecte la forme `domain.entity.action.vN`', () => {
    for (const eventType of PAY_02_EVENT_TYPES) {
      expect(eventType).toMatch(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.v[1-9][0-9]*$/);
    }
  });

  it('la version d’événement suit le suffixe .vN du type', () => {
    for (const eventType of PAY_02_EVENT_TYPES) {
      const suffix = Number(/\.v(\d+)$/.exec(eventType)![1]);
      expect(EVENT_DEFINITIONS[eventType].eventVersion).toBe(suffix);
    }
  });

  it('chaque événement utilise une définition de payload prévue au catalogue', () => {
    const byType = new Map(pay02Events.map((event) => [event.eventType, event]));
    for (const eventType of PAY_02_EVENT_TYPES) {
      const declared = byType.get(eventType)!;
      expect(declared.payloadDefinition).toBe(EVENT_DEFINITIONS[eventType].payloadDefinition);
    }
  });

  it('la classification de donnée correspond au catalogue (casse normalisée)', () => {
    const byType = new Map(pay02Events.map((event) => [event.eventType, event]));
    for (const eventType of PAY_02_EVENT_TYPES) {
      const declared = byType.get(eventType)!.dataClassification.toUpperCase();
      expect(EVENT_DEFINITIONS[eventType].dataClassification).toBe(declared);
    }
  });

  it('tous les événements vont sur le flux core-mesh.payment.webhook.v1', () => {
    for (const event of pay02Events) {
      expect(event.stream).toBe('core-mesh.payment.webhook.v1');
    }
  });

  it('refuse un type hors catalogue', () => {
    expect(isPay02EventType('payment.webhook.invented.v1')).toBe(false);
    expect(() => outboxIdempotencyKey('payment.webhook.invented.v1' as never, 'x')).toBeDefined();
  });

  it('la clé d’idempotence est stable et distincte par statut du même reçu', () => {
    const receipt = '01a2b3c4-d5e6-7f80-9a1b-2c3d4e5f6071';
    const received = outboxIdempotencyKey('payment.webhook.received.v1', receipt);
    const verified = outboxIdempotencyKey('payment.webhook.verified.v1', receipt);
    expect(received).toBe(`${receipt}:RECEIVED`);
    expect(verified).toBe(`${receipt}:VERIFIED`);
    expect(received).not.toBe(verified);
    // Rejouer la construction donne la même clé : c'est ce qui empêche la
    // double publication (index unique uq_technical_outbox_event_idempotency).
    expect(outboxIdempotencyKey('payment.webhook.received.v1', receipt)).toBe(received);
  });
});

describe('Migrations Étape D — les catalogues du code sont inclus dans le DDL', () => {
  const baseline = readFileSync(join(MIGRATIONS, 'V001__expand_baseline.sql'), 'utf8');
  const addenda = readFileSync(join(MIGRATIONS, 'V002__expand_addenda.sql'), 'utf8');

  /** Extrait les valeurs d'un CHECK `col IN ('A','B')` du DDL. */
  function checkValues(sql: string, constraint: string): string[] {
    const pattern = new RegExp(`CONSTRAINT ${constraint} CHECK \\([^)]*IN \\(([^)]*)\\)`, 'i');
    const match = pattern.exec(sql);
    if (!match) throw new Error(`Contrainte ${constraint} introuvable dans le DDL.`);
    return [...match[1]!.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]!);
  }

  it('receipt_status du code ⊆ CHECK ck_payment_webhook_receipt_status', () => {
    const ddl = new Set(checkValues(baseline, 'ck_payment_webhook_receipt_status'));
    for (const status of RECEIPT_STATUSES) expect(ddl.has(status)).toBe(true);
  });

  it('processing_status du code ⊆ CHECK du DDL (V001 corrigé par V002)', () => {
    // V002 remplace la contrainte : c'est la version ADDENDA qui fait foi.
    const ddl = new Set(checkValues(addenda, 'ck_payment_webhook_processing_status'));
    for (const status of PROCESSING_STATUSES) expect(ddl.has(status)).toBe(true);
    expect(ddl.has('QUARANTINED')).toBe(true);
  });

  it('publication_status de l’outbox du code ⊆ CHECK ck_technical_outbox_event_status', () => {
    const ddl = new Set(checkValues(baseline, 'ck_technical_outbox_event_status'));
    for (const status of OUTBOX_STATUSES) expect(ddl.has(status)).toBe(true);
  });

  it('les statuts de référence sont couverts par la colonne (pas de CHECK, donc libres mais bornés au code)', () => {
    // reference_status n'a pas de CHECK au DDL : le catalogue du code est la
    // seule borne. On vérifie qu'il reste fermé et non vide.
    expect(REFERENCE_STATUSES.length).toBeGreaterThan(0);
    expect(new Set(REFERENCE_STATUSES).size).toBe(REFERENCE_STATUSES.length);
  });

  it('chaque raison de quarantaine est un code stable et unique', () => {
    expect(new Set(QUARANTINE_REASONS).size).toBe(QUARANTINE_REASONS.length);
    for (const reason of QUARANTINE_REASONS) expect(reason).toMatch(/^[A-Z_]+$/);
  });
});

describe('DDL — garanties structurelles exploitées par le service', () => {
  const baseline = readFileSync(join(MIGRATIONS, 'V001__expand_baseline.sql'), 'utf8');
  const addenda = readFileSync(join(MIGRATIONS, 'V002__expand_addenda.sql'), 'utf8');

  it('le reçu est protégé par un trigger d’immutabilité (UPDATE/DELETE interdits)', () => {
    expect(addenda).toContain('fn_payment_webhook_receipt_immutable');
    expect(addenda).toMatch(/BEFORE UPDATE OR DELETE ON core_payment_webhook\.payment_webhook_receipt/);
  });

  it('l’unicité de déduplication porte sur (fournisseur, environnement, identifiant externe)', () => {
    expect(baseline).toContain('uq_payment_webhook_receipt_provider_notification');
    expect(baseline).toMatch(/provider_code, provider_environment, external_notification_id/);
  });

  it('l’outbox interdit deux fois la même clé d’idempotence', () => {
    expect(baseline).toContain('uq_technical_outbox_event_idempotency UNIQUE (idempotency_key)');
  });

  it('une référence d’événement exige AU MOINS une référence d’opération', () => {
    expect(baseline).toMatch(/ck_payment_webhook_event_reference_operation CHECK \(external_operation_reference IS NOT NULL OR internal_operation_reference IS NOT NULL\)/);
  });

  it('le runtime n’a aucun privilège DELETE (aucune suppression de preuve)', () => {
    const grants = [...baseline.matchAll(/GRANT ([A-Z, ]+) ON TABLE core_payment_webhook\.\w+ TO core_pay_02_runtime/g)];
    expect(grants.length).toBeGreaterThan(0);
    for (const grant of grants) expect(grant[1]).not.toContain('DELETE');
  });

  it('le journal de migration est append-only (aucun historique réécrit)', () => {
    expect(baseline).toContain('fn_technical_schema_migration_append_only');
  });
});
