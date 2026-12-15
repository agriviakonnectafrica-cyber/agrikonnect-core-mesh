/**
 * Conformité du payload `payment.provider_interaction.recorded.v1`.
 *
 * ARBITRAGE : CORE-LOT6-PAYLOAD-ARBITRAGE-001-CORRIGENDUM v1.0 — OPTION A.
 * La source de vérité est le SCHÉMA JSON, validé ici avec Ajv
 * (`additionalProperties: false` + `required`).
 */
import Ajv2020, { ValidateFunction } from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { CONTRATS } from '../chemins';
import { readFileSync, existsSync } from 'fs';
import { dirname, join } from 'path';
import { readdirSync } from 'fs';

import {
  PAYMENT_INTERACTION_FIELDS,
  PAYMENT_INTERACTION_REQUIRED,
  PaymentInteractionPayload,
  buildPaymentInteractionPayload
} from '../../src/domain/event-payloads';

const INTERACTION_ROW = {
  id: '01a26205-5f89-7471-83f7-32d55423b453',
  provider_operation_id: '01a26205-5f79-7bbf-8185-b15416f34989',
  interaction_number: 1,
  interaction_type: 'OPERATION_EXECUTION',
  interaction_status: 'DEFINITIVE',
  request_reference: '{"operationReference":"OP-1"}',
  response_reference: '{"outcome":"FAILED"}',
  response_code: 'UNCLASSIFIED',
  error_code: 'UNCLASSIFIED',
  started_at: new Date('2026-12-10T22:14:09.021Z'),
  completed_at: new Date('2026-12-10T22:14:09.030Z'),
  created_at: new Date('2026-12-10T22:14:09.021Z')
} as unknown as Parameters<typeof buildPaymentInteractionPayload>[0];

function contractsRoot(): string | null {
  const candidates = [
    join(__dirname, '../../../../contracts'),
    CONTRATS
  ];
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  return null;
}

/** Extensions `x-*` (annotations catalogue) : neutralisées, jamais validées. */
function stripExtensions(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(stripExtensions);
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key.startsWith('x-')) continue;
      out[key] = stripExtensions(value);
    }
    return out;
  }
  return node;
}

function newAjv(strict: boolean) {
  const ajv = new Ajv2020({ allErrors: true, strict });
  addFormats(ajv);
  return ajv;
}

function compileEventSchema(payloadsPath: string, schemaPath: string, strict: boolean): ValidateFunction {
  const ajv = newAjv(strict);
  const schemasDir = dirname(payloadsPath);
  // Tous les schémas racine sont enregistrés sous leur `$id` absolu :
  // l'enveloppe et les payloads sont référencés par URI depuis le schéma d'événement.
  for (const file of readdirSync(schemasDir).filter((f) => f.endsWith('.schema.json'))) {
    const parsed = stripExtensions(JSON.parse(readFileSync(join(schemasDir, file), 'utf8'))) as Record<string, unknown>;
    ajv.addSchema(parsed, typeof parsed.$id === 'string' ? parsed.$id : file);
  }
  const target = stripExtensions(JSON.parse(readFileSync(schemaPath, 'utf8'))) as Record<string, unknown>;
  for (const file of readdirSync(join(schemasDir, 'events')).filter((f) => f.endsWith('.schema.json'))) {
    const full = join(schemasDir, 'events', file);
    if (full === schemaPath) continue; // le schéma cible est compilé ci-dessous
    const parsed = stripExtensions(JSON.parse(readFileSync(full, 'utf8'))) as Record<string, unknown>;
    if (typeof parsed.$id === 'string') ajv.addSchema(parsed);
  }
  return ajv.compile(target as object);
}

/** Enveloppe d'événement conforme au catalogue (champs requis du schéma). */
function buildEnvelope(payload: Record<string, unknown>, interactionId: string, providerOperationId: string) {
  return {
    eventId: '01a26205-5f89-7471-83f7-32d55423b453',
    eventType: 'payment.provider_interaction.recorded.v1',
    eventVersion: 1,
    schemaVersion: '1.0.0',
    occurredAt: '2026-12-10T22:14:09.021Z',
    emittedAt: '2026-12-10T22:14:09.090Z',
    producerService: 'CORE-PAY-01',
    producerInstance: 'CORE-PAY-01-test',
    correlationId: '0190a0b0-0000-7000-8000-000000000001',
    causationId: null,
    idempotencyKey: interactionId,
    partitionKey: providerOperationId,
    dataClassification: 'confidentiel',
    payload
  };
}

describe('Contrat — schéma JSON (source de vérité)', () => {
  const root = contractsRoot();
  const schemaPath = root
    ? join(root, 'CORE-EVENT-CONTRACTS-001/schemas/events/payment.provider_interaction.recorded.v1.schema.json')
    : '';
  const payloadsPath = root ? join(root, 'CORE-EVENT-CONTRACTS-001/schemas/payloads.schema.json') : '';

  it('les fichiers de contrat sont présents', () => {
    expect(root).not.toBeNull();
    expect(existsSync(schemaPath)).toBe(true);
    expect(existsSync(payloadsPath)).toBe(true);
  });

  it('le payload généré valide le schéma (Ajv 2020-12)', () => {
    // strict:false — l'enveloppe du catalogue emploie `not`/`oneOf` sur des
    // propriétés conditionnelles, motifs légaux mais hors du sous-ensemble
    // strict d'Ajv. La validation elle-même reste intégrale.
    const validator = compileEventSchema(payloadsPath, schemaPath, false);
    const payload = buildPaymentInteractionPayload(INTERACTION_ROW);
    const event = buildEnvelope(payload, payload.interactionId, payload.providerOperationId);
    const valid = validator(event);
    if (!valid) console.error(JSON.stringify(validator.errors?.slice(0, 3), null, 1));
    expect(valid).toBe(true);
  });

  it('un champ supplémentaire est rejeté (additionalProperties: false)', () => {
    const validator = compileEventSchema(payloadsPath, schemaPath, false);
    const payload = { ...buildPaymentInteractionPayload(INTERACTION_ROW), inventedField: 'x' };
    const event = buildEnvelope(payload, payload.interactionId, payload.providerOperationId);
    expect(validator(event)).toBe(false);
  });

  it('un champ requis manquant est rejeté', () => {
    const validator = compileEventSchema(payloadsPath, schemaPath, false);
    const base = { ...buildPaymentInteractionPayload(INTERACTION_ROW) } as Record<string, unknown>;
    for (const field of PAYMENT_INTERACTION_REQUIRED) {
      const copy = { ...base };
      delete copy[field];
      const event = buildEnvelope(copy, base.interactionId as string, base.providerOperationId as string);
      expect(validator(event)).toBe(false);
    }
  });
});

describe('Payload — mapping ligne → objet (Option A)', () => {
  it('ne produit que les champs du schéma', () => {
    const payload = buildPaymentInteractionPayload(INTERACTION_ROW);
    expect(Object.keys(payload).sort()).toEqual([...PAYMENT_INTERACTION_FIELDS].sort());
    expect(Object.keys(payload)).toHaveLength(10);
  });

  it('mappe chaque colonne vers son champ', () => {
    const payload = buildPaymentInteractionPayload(INTERACTION_ROW);
    expect(payload.interactionId).toBe('01a26205-5f89-7471-83f7-32d55423b453');
    expect(payload.providerOperationId).toBe('01a26205-5f79-7bbf-8185-b15416f34989');
    expect(payload.interactionNumber).toBe(1);
    expect(payload.interactionType).toBe('OPERATION_EXECUTION');
    expect(payload.interactionStatus).toBe('DEFINITIVE');
    expect(payload.responseCode).toBe('UNCLASSIFIED');
    expect(payload.errorCode).toBe('UNCLASSIFIED');
  });

  it('ne divulgue jamais request_reference ni created_at (hors schéma)', () => {
    const payload = buildPaymentInteractionPayload(INTERACTION_ROW) as unknown as Record<string, unknown>;
    expect(payload.request_reference).toBeUndefined();
    expect(payload.created_at).toBeUndefined();
    expect(JSON.stringify(payload)).not.toContain('operationReference');
  });

  it('formate les dates en RFC 3339 UTC (date-time)', () => {
    const payload: PaymentInteractionPayload = buildPaymentInteractionPayload(INTERACTION_ROW);
    expect(payload.startedAt).toBe('2026-12-10T22:14:09.021Z');
    expect(payload.completedAt).toBe('2026-12-10T22:14:09.030Z');
    expect(new Date(payload.startedAt).toISOString()).toBe(payload.startedAt);
  });

  it('accepte completedAt null (interaction en cours)', () => {
    const payload = buildPaymentInteractionPayload({ ...INTERACTION_ROW, completed_at: null } as typeof INTERACTION_ROW);
    expect(payload.completedAt).toBeNull();
    expect(payload.startedAt).toMatch(/Z$/);
  });

  it('accepte des dates au format chaîne (driver SQL)', () => {
    const payload = buildPaymentInteractionPayload({
      ...INTERACTION_ROW,
      started_at: '2026-12-10T22:14:09.021Z',
      completed_at: '2026-12-10T22:14:09.030Z'
    } as typeof INTERACTION_ROW);
    expect(payload.startedAt).toBe('2026-12-10T22:14:09.021Z');
  });

  it('interactionNumber reste un nombre (pas une chaîne)', () => {
    const payload = buildPaymentInteractionPayload({ ...INTERACTION_ROW, interaction_number: 3 } as typeof INTERACTION_ROW);
    expect(typeof payload.interactionNumber).toBe('number');
    expect(payload.interactionNumber).toBe(3);
  });

  it('aucune clé synthétique d’idempotence (idempotencyKey = interactionId réel)', () => {
    const payload = buildPaymentInteractionPayload(INTERACTION_ROW);
    expect((payload as unknown as Record<string, unknown>).idempotencyKey).toBeUndefined();
    // La clé d'idempotence de l'événement EST payload.interactionId (cf. service).
    expect(payload.interactionId).not.toContain(':');
  });
});

describe('Constantes de champ — garde-fous de conformité', () => {
  it('les 10 champs du schéma sont connus', () => {
    expect([...PAYMENT_INTERACTION_FIELDS]).toEqual([
      'interactionId', 'providerOperationId', 'interactionNumber', 'interactionType',
      'responseReference', 'responseCode', 'interactionStatus', 'errorCode',
      'startedAt', 'completedAt'
    ]);
  });

  it('les 6 champs requis sont connus', () => {
    expect([...PAYMENT_INTERACTION_REQUIRED].sort()).toEqual([
      'interactionId', 'interactionNumber', 'interactionStatus',
      'interactionType', 'providerOperationId', 'startedAt'
    ]);
  });

  it('tout champ requis existe dans la liste complète', () => {
    for (const field of PAYMENT_INTERACTION_REQUIRED) {
      expect(PAYMENT_INTERACTION_FIELDS).toContain(field);
    }
  });
});
