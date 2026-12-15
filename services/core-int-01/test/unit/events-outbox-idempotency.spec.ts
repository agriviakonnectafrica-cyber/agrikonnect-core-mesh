/**
 * Catalogue d'événements Phase 4 (8 événements), Outbox et idempotence.
 *
 * Le contrat EVT-01 impose : type exact, flux exact, partition par exécution,
 * clé d'idempotence stable — deux publications du même fait ne doivent pas
 * produire deux effets.
 */
import {
  INT_01_EVENT_TYPES,
  INT_01_EVENT_STREAM,
  EVENT_DEFINITIONS,
  outboxIdempotencyKey,
  partitionKeyFor,
  isInt01EventType,
  INTEGRATION_EXECUTION_PAYLOAD_FIELDS,
  INTEGRATION_ERROR_PAYLOAD_FIELDS
} from '../../src/domain/event-payloads';
import {
  buildResultSummary,
  outcomeFromSummary,
  validateResultSummary,
  RESULT_SUMMARY_FIELDS,
  ResultSummaryError
} from '../../src/domain/execution-policy';

describe('catalogue Phase 4 — 8 événements', () => {
  it('expose exactement 8 types', () => {
    expect(INT_01_EVENT_TYPES).toHaveLength(8);
    expect(new Set(INT_01_EVENT_TYPES).size).toBe(8);
  });

  it('chaque type suit la convention integration.<fait>.v1', () => {
    for (const t of INT_01_EVENT_TYPES) {
      expect(t).toMatch(/^integration\.[a-z_]+\.[a-z_]+\.v1$/);
    }
  });

  it('couvre les six faits d’exécution + l’erreur', () => {
    expect([...INT_01_EVENT_TYPES].sort()).toEqual(
      [
        'integration.error.recorded.v1',
        'integration.execution.cancelled.v1',
        'integration.execution.failed.v1',
        'integration.execution.partially_succeeded.v1',
        'integration.execution.queued.v1',
        'integration.execution.retry_scheduled.v1',
        'integration.execution.started.v1',
        'integration.execution.succeeded.v1'
      ].sort()
    );
  });

  it('est un vocabulaire fermé', () => {
    expect(isInt01EventType('integration.execution.queued.v1')).toBe(true);
    expect(isInt01EventType('integration.execution.dead_lettered.v1')).toBe(false);
    expect(isInt01EventType('')).toBe(false);
  });

  it('définit chaque type dans EVENT_DEFINITIONS, version 1, classification CONFIDENTIEL', () => {
    for (const t of INT_01_EVENT_TYPES) {
      const def = EVENT_DEFINITIONS[t];
      expect(def).toBeDefined();
      expect(def.eventType).toBe(t);
      expect(def.eventVersion).toBe(1);
      expect(def.schemaVersion).toBe('1.0.0');
      expect(def.dataClassification).toBe('CONFIDENTIEL');
    }
  });

  it('dérive le type de l’agrégat : IntegrationExecution, sauf l’erreur', () => {
    for (const t of INT_01_EVENT_TYPES) {
      const attendu = t === 'integration.error.recorded.v1' ? 'IntegrationError' : 'IntegrationExecution';
      expect(EVENT_DEFINITIONS[t].aggregateType).toBe(attendu);
    }
  });

  it('le flux est qualifié et versionné', () => {
    expect(INT_01_EVENT_STREAM).toBe('core-mesh.integration.execution.v1');
  });
});

describe('Outbox — clé d’idempotence et partition', () => {
  it('la clé est stable pour un même (type, sujet)', () => {
    const a = outboxIdempotencyKey('integration.execution.queued.v1', 'exec-1');
    const b = outboxIdempotencyKey('integration.execution.queued.v1', 'exec-1');
    expect(a).toBe(b);
  });

  it('la clé diffère entre deux types pour le même sujet', () => {
    const a = outboxIdempotencyKey('integration.execution.queued.v1', 'exec-1');
    const b = outboxIdempotencyKey('integration.execution.started.v1', 'exec-1');
    expect(a).not.toBe(b);
  });

  it('la clé diffère entre deux sujets pour le même type', () => {
    const a = outboxIdempotencyKey('integration.execution.queued.v1', 'exec-1');
    const b = outboxIdempotencyKey('integration.execution.queued.v1', 'exec-2');
    expect(a).not.toBe(b);
  });

  it('la partition est celle de l’exécution (ordre par sujet préservé)', () => {
    const p1 = partitionKeyFor('integration.execution.queued.v1', 'exec-1');
    const p2 = partitionKeyFor('integration.execution.succeeded.v1', 'exec-1');
    const p3 = partitionKeyFor('integration.execution.succeeded.v1', 'exec-2');
    expect(p1).toBe(p2);
    expect(p3).not.toBe(p1);
  });

  it('les champs de payload sont dérivés du schéma, non redéclarés à la main', () => {
    expect(INTEGRATION_EXECUTION_PAYLOAD_FIELDS).toContain('executionId');
    expect(INTEGRATION_ERROR_PAYLOAD_FIELDS.length).toBeGreaterThan(0);
    for (const f of INTEGRATION_EXECUTION_PAYLOAD_FIELDS) expect(typeof f).toBe('string');
  });
});

describe('résumé d’exécution — arbitrage ③', () => {
  it('expose exactement les 5 champs approuvés', () => {
    expect([...RESULT_SUMMARY_FIELDS].sort()).toEqual(
      ['errorCount', 'failedRecords', 'succeededRecords', 'totalRecords', 'truncated'].sort()
    );
  });

  it('buildResultSummary normalise et applique truncated=false par défaut', () => {
    const s = buildResultSummary({ totalRecords: 10, succeededRecords: 9, failedRecords: 1, errorCount: 1 });
    expect(s).toEqual({
      totalRecords: 10,
      succeededRecords: 9,
      failedRecords: 1,
      errorCount: 1,
      truncated: false
    });
  });

  it('rejette un résumé non conforme (schéma minimisé)', () => {
    expect(() => validateResultSummary({ totalRecords: 1 })).toThrow(ResultSummaryError);
    expect(() => validateResultSummary({ ...buildResultSummary({ totalRecords: 0, succeededRecords: 0, failedRecords: 0, errorCount: 0 }), extra: 'x' })).toThrow(ResultSummaryError);
  });

  it('rejette les compteurs négatifs ou incohérents', () => {
    expect(() => buildResultSummary({ totalRecords: -1, succeededRecords: 0, failedRecords: 0, errorCount: 0 })).toThrow(ResultSummaryError);
    // succès + échecs > total
    expect(() => buildResultSummary({ totalRecords: 2, succeededRecords: 2, failedRecords: 2, errorCount: 0 })).toThrow(ResultSummaryError);
    // plus d'erreurs que de lignes en échec
    expect(() => buildResultSummary({ totalRecords: 2, succeededRecords: 0, failedRecords: 2, errorCount: 3 })).toThrow(ResultSummaryError);
  });

  it('n’accepte aucun payload métier : le résumé est minimisé', () => {
    const s = buildResultSummary({ totalRecords: 1, succeededRecords: 1, failedRecords: 0, errorCount: 0 });
    expect(JSON.stringify(s)).not.toMatch(/payload|records\\s*:/);
  });
});

describe('résumé → issue (PARTIALLY_SUCCEEDED traçable)', () => {
  it('aucun échec → SUCCEEDED', () => {
    expect(outcomeFromSummary(buildResultSummary({ totalRecords: 5, succeededRecords: 5, failedRecords: 0, errorCount: 0 }))).toBe('SUCCEEDED');
  });

  it('succès partiels → PARTIALLY_SUCCEEDED', () => {
    expect(outcomeFromSummary(buildResultSummary({ totalRecords: 5, succeededRecords: 3, failedRecords: 2, errorCount: 2 }))).toBe('PARTIALLY_SUCCEEDED');
  });

  it('uniquement des échecs → FAILED', () => {
    expect(outcomeFromSummary(buildResultSummary({ totalRecords: 5, succeededRecords: 0, failedRecords: 5, errorCount: 5 }))).toBe('FAILED');
  });

  it('exécution vide → SUCCEEDED (rien à faire n’est pas un échec)', () => {
    expect(outcomeFromSummary(buildResultSummary({ totalRecords: 0, succeededRecords: 0, failedRecords: 0, errorCount: 0 }))).toBe('SUCCEEDED');
  });

  it('troncature explicite conservée jusqu’à la persistance', () => {
    const s = buildResultSummary({ totalRecords: 1000, succeededRecords: 1000, failedRecords: 0, errorCount: 0, truncated: true });
    expect(s.truncated).toBe(true);
    expect(outcomeFromSummary(s)).toBe('SUCCEEDED');
  });
});
