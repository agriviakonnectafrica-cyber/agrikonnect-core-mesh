import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertRuntimeSettings, assertNfc, createCorrelationContext, currentCorrelation, decodeCursor, encodeCursor,
  formatUtcMicros, isUuidV7, jcsText, maskSensitive, normalizeLimit, parseRfc3339Utc, runWithCorrelation,
  uuidV7, validateExternalParameters, validateKeyUsages, runtimeLoggingContext, writeStructuredLog,
  DatabaseService, DomainError
} from '../../src';

const root = resolve(__dirname, '../../../..');
const parametersPath = resolve(root, 'infra/config/81-parameters.json');
const usagesPath = resolve(root, 'infra/config/33-key-usages.json');

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

describe('Lot 0 — identifiants, temps et JCS', () => {
  it('génère des UUIDv7 RFC 9562 avec version et variante correctes', () => {
    let previous = '';
    for (let i = 0; i < 2000; i += 1) {
      const id = uuidV7(1_765_000_000_000);
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(isUuidV7(id)).toBe(true);
      if (previous) expect(id >= previous).toBe(true);
      previous = id;
    }
    expect(isUuidV7(uuidV7().toUpperCase())).toBe(false);
  });

  it('normalise les instants RFC 3339 en UTC à la microseconde', () => {
    expect(parseRfc3339Utc('2026-12-08T12:00:00+01:00').canonicalUtc).toBe('2026-12-08T11:00:00.000000Z');
    expect(parseRfc3339Utc('2026-12-08T11:00:00.1234567Z').canonicalUtc).toBe('2026-12-08T11:00:00.123456Z');
    // Troncature, jamais d'arrondi : .9999999 reste .999999 et n'avance pas d'une microseconde.
    expect(parseRfc3339Utc('2026-12-08T11:00:00.9999999Z').canonicalUtc).toBe('2026-12-08T11:00:00.999999Z');
    expect(parseRfc3339Utc('2026-12-08T11:00:00.1+00:00').canonicalUtc).toBe('2026-12-08T11:00:00.100000Z');
    expect(parseRfc3339Utc('2016-12-31T23:59:60Z').canonicalUtc).toBe('2017-01-01T00:00:00.000000Z');
    expect(formatUtcMicros(0n)).toBe('1970-01-01T00:00:00.000000Z');
    expect(() => parseRfc3339Utc('2026-02-30T10:00:00Z')).toThrow();
    expect(() => parseRfc3339Utc('2026-12-08T12:00:00')).toThrow();
  });

  it('applique JCS RFC 8785 et exige des chaînes NFC', () => {
    expect(jcsText({ z: [1, true, null], a: 'é' })).toBe('{"a":"é","z":[1,true,null]}');
    expect(() => assertNfc({ text: 'e\u0301' })).toThrow();
    expect(() => jcsText({ invalid: Number.NaN })).toThrow();
  });
});

describe('Lot 0 — configuration externalisée', () => {
  it('valide exactement les 81 paramètres approuvés pour le test', () => {
    const source = readJson(parametersPath) as { status: string; parameters: Array<{ key: string; value: string }> };
    expect(source.status).toBe('APPROVED_FOR_TEST');
    const values = Object.fromEntries(source.parameters.map((entry) => [entry.key, entry.value]));
    const validated = validateExternalParameters(values);
    expect(Object.keys(validated)).toHaveLength(81);
    expect(validated['core.pagination.max_limit']).toBe('200');
    expect(Object.isFrozen(validated)).toBe(true);
    expect(() => validateExternalParameters({ ...values, extra: 'x' })).toThrow(/supplémentaires=1/);
    const missing = { ...values } as Record<string, string>;
    delete missing['core.audit.batch_period'];
    expect(() => validateExternalParameters(missing)).toThrow(/manquants=1/);
  });

  it('valide les 33 usages de clés sans exposer de matière secrète', () => {
    const source = readJson(usagesPath) as { count: number; usages: Array<Record<string, string>> };
    const validated = validateKeyUsages(source);
    expect(Object.keys(validated)).toHaveLength(33);
    for (const usage of source.usages) {
      expect(usage).not.toHaveProperty('password');
      expect(usage).not.toHaveProperty('token');
      expect(usage).not.toHaveProperty('client_secret');
      expect(usage.storage).toContain('aucune matière secrète');
    }
  });

  it('refuse une configuration runtime incomplète ou implicite', () => {
    expect(() => assertRuntimeSettings({})).toThrow(/obligatoire/);
  });
});

describe('Lot 0 — corrélation, pagination et masquage', () => {
  it('propage correlation_id/causation_id et conserve la trace W3C entrante', () => {
    const correlationId = uuidV7();
    const causationId = uuidV7();
    const parent = createCorrelationContext({
      correlationId,
      causationId,
      traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'
    });
    expect(parent.traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(parent.correlationId).toBe(correlationId);
    expect(parent.causationId).toBe(causationId);
    expect(parent.sampled).toBe(true);
    const observed = runWithCorrelation(parent, () => currentCorrelation());
    expect(observed).toEqual(parent);
  });

  it('rejette les en-têtes de corrélation invalides', () => {
    expect(() => createCorrelationContext({ correlationId: 'not-a-uuid' })).toThrow();
    expect(() => createCorrelationContext({ traceparent: 'invalid' })).not.toThrow();
  });

  it('produit des curseurs opaques bornés et des limites configurées', () => {
    const cursor = encodeCursor({ occurredAt: '2026-12-08T12:00:00.000000Z', id: uuidV7() });
    expect(decodeCursor<{ id: string }>(cursor).id).toMatch(/^[0-9a-f-]{36}$/);
    expect(() => decodeCursor('***')).toThrow(DomainError);
    expect(normalizeLimit(undefined, 50, 200)).toBe(50);
    expect(normalizeLimit('1000', 50, 200)).toBe(200);
    expect(() => normalizeLimit('0', 50, 200)).toThrow(DomainError);
    expect(() => normalizeLimit('abc', 50, 200)).toThrow(DomainError);
  });

  it('masque secrets, JWT, données métier et références personnelles dans les journaux', () => {
    const masked = maskSensitive({
      authorization: 'Bearer eyJhbGciOiJSUzI1NiJ9.payload.signature',
      password: 'clear-secret',
      eventData: { secret: 'clear-secret' },
      contextData: { patient: 'person-1' },
      actorReference: 'person-1',
      nested: { apiKey: 'clear-secret', hmac: 'vault:v1:abc' },
      keyReference: 'agrikonnect/test/key', correlationId: uuidV7()
    }) as Record<string, unknown>;
    expect(masked.authorization).toBe('[MASKED]');
    expect(masked.password).toBe('[MASKED]');
    expect(masked.eventData).toBe('[MASKED]');
    expect(masked.contextData).toBe('[MASKED]');
    expect(masked.actorReference).toBe('[MASKED]');
    expect(JSON.stringify(masked)).not.toContain('clear-secret');
    expect(JSON.stringify(masked)).not.toContain('person-1');
    expect(masked.keyReference).toBe('agrikonnect/test/key');
  });

  it('écrit des logs JSON UTC corrélés sans fuite de secret', () => {
    const lines: string[] = [];
    const spy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk: any) => {
      lines.push(String(chunk));
      return true;
    });
    try {
      const context = createCorrelationContext({ correlationId: uuidV7() });
      runtimeLoggingContext.run({ correlationId: context.correlationId, traceId: context.traceId, spanId: context.spanId }, () => {
        runWithCorrelation(context, () => writeStructuredLog({
          level: 'INFO', service: 'TEST', environment: 'test', instance: 'test-1',
          operation: 'unit_test', outcome: 'SUCCESS', message: 'journal',
          attributes: { password: 'never-log-this', payload: { secret: 'never-log-this' } }
        }));
      });
    } finally {
      spy.mockRestore();
    }
    const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(entry.correlation_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(entry.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(entry.span_id).toMatch(/^[0-9a-f]{16}$/);
    expect(lines.join('')).not.toContain('never-log-this');
  });
});

describe('Lot 0 — isolation SQL', () => {
  it('refuse tout accès SQL hors schéma propriétaire', async () => {
    const db = new DatabaseService({
      host: '127.0.0.1', port: 1, database: 'x', schema: 'core_audit_event', user: 'x',
      poolMin: 0, poolMax: 1, connectionTimeoutMs: 1, statementTimeoutMs: 1, applicationName: 'unit'
    });
    expect(() => db.assertOwnSchema('SELECT * FROM core_audit_event.audit_record')).not.toThrow();
    expect(() => db.assertOwnSchema('SELECT * FROM core_mdm_01.party')).toThrow(/hors schéma/);
    expect(() => db.assertOwnSchema('SELECT * FROM public.audit_record')).toThrow();
    await db.onModuleDestroy();
  });
});
