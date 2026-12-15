import { CONTRATS as R_CONTRATS } from '../chemins';
/**
 * Contrats — surface OpenAPI CORE-PAY-01 et schémas d'événements.
 *
 * Aucune modification des contrats : ce test VÉRIFIE que le service implémente
 * exactement les 14 opérations du contrat, et que les 6 événements émis
 * existent dans le catalogue GATE-E.
 */
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { load } from 'js-yaml';

const CONTRACTS = R_CONTRATS;
const OPENAPI = join(CONTRACTS, 'CORE-API-CONTRACTS-001/openapi/core-pay-01.openapi.yaml');
const EVENTS_DIR = join(CONTRACTS, 'CORE-EVENT-CONTRACTS-001/schemas/events');

interface Operation {
  method: string;
  path: string;
  operationId?: string;
}

function operations(doc: any): Operation[] {
  const out: Operation[] = [];
  for (const [path, item] of Object.entries<any>(doc.paths ?? {})) {
    for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
      if (item[method]) out.push({ method: method.toUpperCase(), path, operationId: item[method].operationId });
    }
  }
  return out;
}

describe('Contrat OpenAPI CORE-PAY-01', () => {
  const doc = load(readFileSync(OPENAPI, 'utf8')) as any;
  const ops = operations(doc);

  it('expose exactement 14 opérations sur 9 chemins', () => {
    expect(ops).toHaveLength(14);
    expect(new Set(ops.map((o) => o.path)).size).toBe(9);
  });

  it('aucune opération d’annulation ni de remboursement (B2)', () => {
    for (const op of ops) {
      expect(op.path).not.toMatch(/cancel|refund|reverse/i);
      expect(op.operationId ?? '').not.toMatch(/cancel|refund|reverse/i);
    }
  });

  it('la surface exacte est celle du contrat', () => {
    const surface = ops.map((o) => `${o.method} ${o.path}`).sort();
    expect(surface).toEqual(
      [
        'GET /api/v1/payment-operations',
        'POST /api/v1/payment-operations',
        'GET /api/v1/payment-operations/{id}',
        'GET /api/v1/payment-operations/{id}/interactions',
        'POST /api/v1/payment-operations/{id}/reconciliation',
        'GET /api/v1/payment-provider-configurations',
        'POST /api/v1/payment-provider-configurations',
        'GET /api/v1/payment-provider-configurations/{id}',
        'PATCH /api/v1/payment-provider-configurations/{id}',
        'GET /api/v1/payment-provider-interactions/{id}',
        'GET /api/v1/payment-providers',
        'POST /api/v1/payment-providers',
        'GET /api/v1/payment-providers/{id}',
        'PATCH /api/v1/payment-providers/{id}'
      ].sort()
    );
  });

  it('au moins une opération exclut configurationSnapshot', () => {
    const serialized = JSON.stringify(doc);
    expect(serialized).toContain('configurationSnapshot');
    const occurrences = serialized.split('x-excluded-sensitive-fields').length - 1;
    expect(occurrences).toBeGreaterThanOrEqual(3);
  });

  it('le contrat est versionné 1.0 et décrit la réconciliation', () => {
    expect(String(doc.info?.version ?? '')).toMatch(/^1\./);
    const surface = ops.map((o) => `${o.method} ${o.path}`);
    expect(surface).toContain('POST /api/v1/payment-operations/{id}/reconciliation');
  });

  it('DecimalAmount est une chaîne décimale (jamais number)', () => {
    const decimal = doc.components.schemas.DecimalAmount;
    expect(decimal.type).toBe('string');
    expect(String(decimal.pattern)).toMatch(/\[0-9\]|\\d/);
    expect(String(decimal.pattern)).toContain('{1,4}');
  });
});

describe('Catalogue d’événements — 6 événements réels', () => {
  const EXPECTED = [
    'payment.operation.requested.v1',
    'payment.operation.succeeded.v1',
    'payment.operation.failed.v1',
    'payment.operation.unknown.v1',
    'payment.operation.reconciled.v1',
    'payment.provider_interaction.recorded.v1'
  ];

  it('chaque schéma d’événement émis existe', () => {
    for (const event of EXPECTED) {
      const file = join(EVENTS_DIR, `${event}.schema.json`);
      expect(existsSync(file)).toBe(true);
    }
  });

  it('aucun événement d’annulation ni de remboursement', () => {
    for (const forbidden of ['payment.operation.cancelled.v1', 'payment.operation.refunded.v1']) {
      expect(existsSync(join(EVENTS_DIR, `${forbidden}.schema.json`))).toBe(false);
    }
  });

  it('les 6 schémas déclarent une enveloppe avec idempotency/partition keys', () => {
    for (const event of EXPECTED) {
      const schema = JSON.parse(readFileSync(join(EVENTS_DIR, `${event}.schema.json`), 'utf8'));
      expect(schema['x-idempotency-key']).toBeTruthy();
      expect(schema['x-partition-key']).toBeTruthy();
      expect(schema['x-stream']).toBeTruthy();
      expect(schema['x-status']).toBe('PROPOSED');
    }
  });

  it('payment.provider_interaction.recorded.v1 référence $defs.PaymentInteraction', () => {
    const schema = JSON.parse(
      readFileSync(join(EVENTS_DIR, 'payment.provider_interaction.recorded.v1.schema.json'), 'utf8')
    );
    const serialized = JSON.stringify(schema);
    expect(serialized).toContain('PaymentInteraction');
    expect(schema['x-partition-key']).toContain('providerOperationId');
  });
});
