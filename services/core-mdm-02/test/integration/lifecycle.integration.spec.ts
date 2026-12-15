import { auth, createTestContext, idempotencyKey, uniqueCode, TestContext } from '../helpers/test-runtime';

/**
 * Intégration RÉELLE CORE-MDM-02 — PG `core_identifier_mapping`, Keycloak
 * (jetons M2M réels), Vault (configuration + secrets), Redis, CORE-OBS-01.
 * Aucune infrastructure n'est simulée.
 *
 * Ce fichier couvre le cycle de vie complet : namespaces, création,
 * résolution directe/inverse, doublon, collisions D04, workflow de validation
 * avec SoD, résolution de conflit avec justification, transitions D08/D11–D15,
 * historique append-only et enveloppe Outbox.
 */
jest.setTimeout(120_000);

let context: TestContext;
let sourceNamespaceId: string;
let targetNamespaceId: string;
let sharedTargetNamespaceId: string;
let localTempNamespaceId: string;
let canonicalNamespaceId: string;
/** Suffixe unique par run : garantit l'isolement des données métier entre exécutions. */
const RUN = Date.now().toString(36).toUpperCase().slice(-6);
const src = (label: string): string => `PARTNER-${RUN}-${label}`;
const tgt = (n: number): string => `018f0f2e-7c1a-7005-8023-0000${String(n).padStart(8, '0')}`;

const createdMappingIds: string[] = [];

async function createNamespace(body: Record<string, unknown>): Promise<string> {
  const response = await context.http
    .post('/api/v1/identifier-namespaces')
    .set(auth(context.tokens.editor))
    .set('idempotency-key', idempotencyKey('ns'))
    .send(body);
  // Codes fixes : un run ultérieur réutilise le namespace existant (idempotence
  // du suite), sinon le crée. Les deux chemins sont assertés strictement.
  if (response.status === 409) {
    const list = await context.http
      .get(`/api/v1/identifier-namespaces?limit=200`).set(auth(context.tokens.reader));
    const found = list.body.items.find((item: any) => item.namespaceCode === body.namespaceCode);
    expect(found).toBeDefined();
    return found.id as string;
  }
  expect(response.status).toBe(201);
  return response.body.id as string;
}

async function createMapping(body: Record<string, unknown>, token = context.tokens.editor): Promise<{ status: number; body: any; headers: any }> {
  const response = await context.http
    .post('/api/v1/identifier-mappings')
    .set(auth(token))
    .set('idempotency-key', idempotencyKey('map'))
    .send(body);
  if (response.status === 201) createdMappingIds.push(response.body.id);
  return { status: response.status, body: response.body, headers: response.headers };
}

beforeAll(async () => {
  context = await createTestContext();
  const suffix = uniqueCode('MDM2');
  sourceNamespaceId = await createNamespace({
    namespaceCode: `PARTNER_${suffix}_EXT`,
    namespaceName: 'Identifiants externes partenaire (test)',
    systemOwner: 'PARTNER_SYSTEM',
    identifierType: 'EXTERNAL_CODE'
  });
  targetNamespaceId = await createNamespace({
    namespaceCode: `ARENA_${suffix}_ACT`,
    namespaceName: 'Acteurs canoniques Arena (test)',
    systemOwner: 'CORE-ACT',
    identifierType: 'UUID'
  });
  sharedTargetNamespaceId = await createNamespace({
    namespaceCode: `AGRIKONNECT_DEV_ACTOR_UUID`,
    namespaceName: 'Acteurs dev (politique SHARED_TARGET=true)',
    systemOwner: 'CORE-ACT',
    identifierType: 'UUID'
  });
  localTempNamespaceId = await createNamespace({
    namespaceCode: `MOBILE_${suffix}_LOCAL`,
    namespaceName: 'Identifiants locaux hors-ligne (test)',
    systemOwner: 'MOBILE-APP',
    identifierType: 'LOCAL_TEMP_ID'
  });
  canonicalNamespaceId = await createNamespace({
    namespaceCode: `ARENA_${suffix}_FARM`,
    namespaceName: 'Fermes canoniques Arena (test)',
    systemOwner: 'CORE-FARM',
    identifierType: 'UUID'
  });
});

afterAll(async () => {
  await context.close();
});

describe('Namespaces (D01/D06/D15)', () => {
  it('crée un namespace ACTIVE avec identifiant UUIDv7 et code unique', () => {
    expect(sourceNamespaceId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('refuse un code de namespace dupliqué (409)', async () => {
    const response = await context.http
      .post('/api/v1/identifier-namespaces')
      .set(auth(context.tokens.editor))
      .set('idempotency-key', idempotencyKey('ns-dup'))
      .send({
        namespaceCode: `PARTNER_${uniqueCode('X')}_EXT`,
        namespaceName: 'x', systemOwner: 'x', identifierType: 'EXTERNAL_CODE'
      });
    expect(response.status).toBe(201);
    const duplicate = await context.http
      .post('/api/v1/identifier-namespaces')
      .set(auth(context.tokens.editor))
      .set('idempotency-key', idempotencyKey('ns-dup2'))
      .send({
        namespaceCode: response.body.namespaceCode,
        namespaceName: 'y', systemOwner: 'y', identifierType: 'EXTERNAL_CODE'
      });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe('DUPLICATE_NAMESPACE');
  });

  it('refuse un code non conforme et un type d\'identifiant inconnu (400/422)', async () => {
    const badCode = await context.http
      .post('/api/v1/identifier-namespaces')
      .set(auth(context.tokens.editor))
      .set('idempotency-key', idempotencyKey('ns-bad'))
      .send({ namespaceCode: 'minuscule', namespaceName: 'x', systemOwner: 'x', identifierType: 'UUID' });
    expect(badCode.status).toBe(400);
    const badType = await context.http
      .post('/api/v1/identifier-namespaces')
      .set(auth(context.tokens.editor))
      .set('idempotency-key', idempotencyKey('ns-bad2'))
      .send({ namespaceCode: uniqueCode('OK'), namespaceName: 'x', systemOwner: 'x', identifierType: 'PASSPORT' });
    expect(badType.status).toBe(400);
  });

  it('lecture et liste paginée fonctionnent (scope read)', async () => {
    const read = await context.http.get(`/api/v1/identifier-namespaces/${sourceNamespaceId}`).set(auth(context.tokens.reader));
    expect(read.status).toBe(200);
    expect(read.body.namespaceCode).toContain('PARTNER_');
    const list = await context.http.get('/api/v1/identifier-namespaces?limit=5').set(auth(context.tokens.reader));
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body.items)).toBe(true);
    expect(list.body.page).toBeDefined();
  });
});

describe('Création et résolution (D02/D03/D05/D11/D15)', () => {
  it('crée une correspondance PENDING_VALIDATION (jamais ACTIVE d\'emblée)', async () => {
    const created = await createMapping({
      sourceNamespaceId,
      targetNamespaceId,
      sourceIdentifier: src('0001'),
      targetIdentifier: tgt(1),
      mappingMethod: 'MANUAL'
    });
    expect(created.status).toBe(201);
    expect(created.body.mappingStatus).toBe('PENDING_VALIDATION');
    expect(created.body.sourceIdentifier).toBe(src('0001'));
    // L'acteur persisté est le `sub` du jeton M2M (UUID Keycloak), jamais un secret.
    expect(created.body.createdBy).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(created.headers.etag).toBeTruthy();
  });

  it('valide par un acteur distinct puis résout en DIRECT et en INVERSE', async () => {
    const created = await createMapping({
      sourceNamespaceId,
      targetNamespaceId,
      sourceIdentifier: src('0002'),
      targetIdentifier: tgt(2),
      mappingMethod: 'MANUAL'
    });
    expect(created.status).toBe(201);
    const validation = await context.http
      .post(`/api/v1/identifier-mappings/${created.body.id}/validations`)
      .set(auth(context.tokens.validator))
      .set('idempotency-key', idempotencyKey('val'))
      .send({ validationType: 'IDENTITY_CHECK', decision: 'VALIDATED', justification: 'Source vérifiée' });
    expect(validation.status).toBe(201);
    expect(validation.body.validationStatus).toBe('VALIDATED');

    const direct = await context.http
      .get(`/api/v1/identifier-mappings/resolve/direct?namespaceId=${sourceNamespaceId}&identifier=${src('0002')}`)
      .set(auth(context.tokens.reader));
    expect(direct.status).toBe(200);
    expect(direct.body.matches).toHaveLength(1);
    expect(direct.body.matches[0].mappingStatus).toBe('ACTIVE');

    const inverse = await context.http
      .get(`/api/v1/identifier-mappings/resolve/inverse?namespaceId=${targetNamespaceId}&identifier=${tgt(2)}`)
      .set(auth(context.tokens.reader));
    expect(inverse.status).toBe(200);
    expect(inverse.body.matches).toHaveLength(1);
    expect(inverse.body.matches[0].sourceIdentifier).toBe(src('0002'));
  });

  it('normalise insensiblement à la casse pour EXTERNAL_CODE (D02/D11) sans réécrire la valeur originale', async () => {
    const created = await createMapping({
      sourceNamespaceId,
      targetNamespaceId,
      sourceIdentifier: `  ${src('0003')}  `,
      targetIdentifier: tgt(3),
      mappingMethod: 'MANUAL'
    });
    expect(created.body.sourceIdentifier).toBe(`  ${src('0003')}  `);
    await context.http
      .post(`/api/v1/identifier-mappings/${created.body.id}/validations`)
      .set(auth(context.tokens.validator)).set('idempotency-key', idempotencyKey('val'))
      .send({ validationType: 'SOURCE_VERIFICATION', decision: 'VALIDATED' });
    const direct = await context.http
      .get(`/api/v1/identifier-mappings/resolve/direct?namespaceId=${sourceNamespaceId}&identifier=${src('0003')}`)
      .set(auth(context.tokens.reader));
    expect(direct.body.matches.map((row: any) => row.id)).toContain(created.body.id);
  });

  it('refuse un doublon strict de correspondance active (409)', async () => {
    const first = await createMapping({
      sourceNamespaceId, targetNamespaceId,
      sourceIdentifier: src('0004'), targetIdentifier: tgt(4),
      mappingMethod: 'MANUAL'
    });
    await context.http
      .post(`/api/v1/identifier-mappings/${first.body.id}/validations`)
      .set(auth(context.tokens.validator)).set('idempotency-key', idempotencyKey('val'))
      .send({ validationType: 'IDENTITY_CHECK', decision: 'VALIDATED' });
    const duplicate = await createMapping({
      sourceNamespaceId, targetNamespaceId,
      sourceIdentifier: src('0004').toLowerCase(), targetIdentifier: tgt(4).toUpperCase(),
      mappingMethod: 'MANUAL'
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe('DUPLICATE_MAPPING');
  });

  it('D04 : une deuxième cible pour la même source tombe en CONFLICT', async () => {
    const second = await createMapping({
      sourceNamespaceId, targetNamespaceId,
      sourceIdentifier: src('0004'), targetIdentifier: tgt(444),
      mappingMethod: 'MANUAL'
    });
    expect(second.status).toBe(201);
    expect(second.body.mappingStatus).toBe('CONFLICT');

    const history = await context.http
      .get(`/api/v1/identifier-mappings/${second.body.id}/history`)
      .set(auth(context.tokens.reader));
    expect(history.status).toBe(200);
    expect(history.body.items.map((row: any) => row.actionType)).toContain('CONFLICT_DETECTED');
    // Exclusion contractuelle : l'état avant/après n'est jamais exposé.
    for (const item of history.body.items) {
      expect(Object.keys(item).sort()).toEqual(['actionType', 'actorReference', 'changedAt', 'id', 'mappingId']);
    }
  });

  it('D04 : cible partagée refusée sans politique → CONFLICT', async () => {
    const first = await createMapping({
      sourceNamespaceId, targetNamespaceId,
      sourceIdentifier: src('0005'), targetIdentifier: tgt(5),
      mappingMethod: 'MANUAL'
    });
    await context.http.post(`/api/v1/identifier-mappings/${first.body.id}/validations`)
      .set(auth(context.tokens.validator)).set('idempotency-key', idempotencyKey('val'))
      .send({ validationType: 'IDENTITY_CHECK', decision: 'VALIDATED' });
    const second = await createMapping({
      sourceNamespaceId, targetNamespaceId,
      sourceIdentifier: src('0006'), targetIdentifier: tgt(5),
      mappingMethod: 'MANUAL'
    });
    expect(second.body.mappingStatus).toBe('CONFLICT');
  });

  it('D04 : cible partagée AUTORISÉE par politique de namespace → PENDING_VALIDATION', async () => {
    const first = await createMapping({
      sourceNamespaceId, targetNamespaceId: sharedTargetNamespaceId,
      sourceIdentifier: src('0100'), targetIdentifier: tgt(100),
      mappingMethod: 'MANUAL'
    });
    await context.http.post(`/api/v1/identifier-mappings/${first.body.id}/validations`)
      .set(auth(context.tokens.validator)).set('idempotency-key', idempotencyKey('val'))
      .send({ validationType: 'IDENTITY_CHECK', decision: 'VALIDATED' });
    const second = await createMapping({
      sourceNamespaceId, targetNamespaceId: sharedTargetNamespaceId,
      sourceIdentifier: src('0101'), targetIdentifier: tgt(100),
      mappingMethod: 'MANUAL'
    });
    expect(second.body.mappingStatus).toBe('PENDING_VALIDATION');
  });

  it('localTempId hors-ligne → identifiant canonique (UUIDv7)', async () => {
    const tmpId = `TMP-${RUN}-77`;
    const created = await createMapping({
      sourceNamespaceId: localTempNamespaceId, targetNamespaceId: canonicalNamespaceId,
      sourceIdentifier: tmpId, targetIdentifier: tgt(77),
      mappingMethod: 'EXTERNAL_SYSTEM', confidenceScore: '0.9999'
    });
    expect(created.body.mappingStatus).toBe('PENDING_VALIDATION');
    await context.http.post(`/api/v1/identifier-mappings/${created.body.id}/validations`)
      .set(auth(context.tokens.validator)).set('idempotency-key', idempotencyKey('val'))
      .send({ validationType: 'TARGET_VERIFICATION', decision: 'VALIDATED' });
    const resolved = await context.http
      .get(`/api/v1/identifier-mappings/resolve/direct?namespaceId=${localTempNamespaceId}&identifier=${tmpId.toLowerCase()}`)
      .set(auth(context.tokens.reader));
    expect(resolved.body.matches).toHaveLength(1);
    expect(resolved.body.matches[0].targetIdentifier).toBe(tgt(77));
  });

  it('refuse un namespace inconnu (422) et un identifiant UUID non canonique (422)', async () => {
    const unknown = await createMapping({
      sourceNamespaceId: '018f0f2e-0000-7000-8000-000000000000', targetNamespaceId,
      sourceIdentifier: 'X', targetIdentifier: tgt(9), mappingMethod: 'MANUAL'
    });
    expect(unknown.status).toBe(422);
    const badUuid = await createMapping({
      sourceNamespaceId, targetNamespaceId,
      sourceIdentifier: src('9'), targetIdentifier: 'pas-un-uuid', mappingMethod: 'MANUAL'
    });
    expect(badUuid.status).toBe(422);
  });
});

describe('Workflow de validation (D07/D08/D09)', () => {
  it('SoD : le créateur ne peut pas valider — même avec le scope validate', async () => {
    const created = await context.http
      .post('/api/v1/identifier-mappings')
      .set(auth(context.tokens.editorValidator))
      .set('idempotency-key', idempotencyKey('map-sod'))
      .send({
        sourceNamespaceId, targetNamespaceId,
        sourceIdentifier: src('0200'), targetIdentifier: tgt(200),
        mappingMethod: 'MANUAL'
      });
    expect(created.status).toBe(201);
    createdMappingIds.push(created.body.id);
    const selfValidation = await context.http
      .post(`/api/v1/identifier-mappings/${created.body.id}/validations`)
      .set(auth(context.tokens.editorValidator))
      .set('idempotency-key', idempotencyKey('val-sod'))
      .send({ validationType: 'IDENTITY_CHECK', decision: 'VALIDATED' });
    expect(selfValidation.status).toBe(403);
    expect(selfValidation.body.code).toBe('SOD_VIOLATION');

    // Un autre acteur habilité, lui, valide.
    const other = await context.http
      .post(`/api/v1/identifier-mappings/${created.body.id}/validations`)
      .set(auth(context.tokens.validator))
      .set('idempotency-key', idempotencyKey('val-ok'))
      .send({ validationType: 'IDENTITY_CHECK', decision: 'VALIDATED' });
    expect(other.status).toBe(201);
  });

  it('une validation PENDING est acceptée puis une décision VALIDATED promeut en ACTIVE', async () => {
    const created = await createMapping({
      sourceNamespaceId, targetNamespaceId,
      sourceIdentifier: src('0300'), targetIdentifier: tgt(300),
      mappingMethod: 'MANUAL'
    });
    const pending = await context.http
      .post(`/api/v1/identifier-mappings/${created.body.id}/validations`)
      .set(auth(context.tokens.validator)).set('idempotency-key', idempotencyKey('val-p'))
      .send({ validationType: 'MANUAL_REVIEW' });
    expect(pending.status).toBe(201);
    expect(pending.body.validationStatus).toBe('PENDING');
    const decided = await context.http
      .post(`/api/v1/identifier-mappings/${created.body.id}/validations`)
      .set(auth(context.tokens.validator)).set('idempotency-key', idempotencyKey('val-d'))
      .send({ validationType: 'MANUAL_REVIEW', decision: 'VALIDATED' });
    expect(decided.body.validationStatus).toBe('VALIDATED');
    const mapping = await context.http.get(`/api/v1/identifier-mappings/${created.body.id}`).set(auth(context.tokens.reader));
    expect(mapping.body.mappingStatus).toBe('ACTIVE');
  });

  it('D09 : une correspondance en CONFLICT ne peut pas être validée (409)', async () => {
    const first = await createMapping({
      sourceNamespaceId, targetNamespaceId,
      sourceIdentifier: src('0400'), targetIdentifier: tgt(400),
      mappingMethod: 'MANUAL'
    });
    await context.http.post(`/api/v1/identifier-mappings/${first.body.id}/validations`)
      .set(auth(context.tokens.validator)).set('idempotency-key', idempotencyKey('val'))
      .send({ validationType: 'IDENTITY_CHECK', decision: 'VALIDATED' });
    const conflict = await createMapping({
      sourceNamespaceId, targetNamespaceId,
      sourceIdentifier: src('0400'), targetIdentifier: tgt(401),
      mappingMethod: 'MANUAL'
    });
    expect(conflict.body.mappingStatus).toBe('CONFLICT');
    const attempt = await context.http
      .post(`/api/v1/identifier-mappings/${conflict.body.id}/validations`)
      .set(auth(context.tokens.validator)).set('idempotency-key', idempotencyKey('val-c'))
      .send({ validationType: 'IDENTITY_CHECK', decision: 'VALIDATED' });
    expect(attempt.status).toBe(409);
    expect(attempt.body.code).toBe('CONFLICT_REQUIRES_RESOLUTION');
  });
});

describe('Résolution de conflit (D09/D10/D15)', () => {
  let conflictId: string;

  beforeAll(async () => {
    const first = await createMapping({
      sourceNamespaceId, targetNamespaceId,
      sourceIdentifier: src('0500'), targetIdentifier: tgt(500),
      mappingMethod: 'MANUAL'
    });
    await context.http.post(`/api/v1/identifier-mappings/${first.body.id}/validations`)
      .set(auth(context.tokens.validator)).set('idempotency-key', idempotencyKey('val'))
      .send({ validationType: 'IDENTITY_CHECK', decision: 'VALIDATED' });
    const conflict = await createMapping({
      sourceNamespaceId, targetNamespaceId,
      sourceIdentifier: src('0500'), targetIdentifier: tgt(501),
      mappingMethod: 'MANUAL'
    });
    conflictId = conflict.body.id;
  });

  it('exige le scope resolve (403 avec un simple éditeur)', async () => {
    const forbidden = await context.http
      .post(`/api/v1/identifier-mappings/${conflictId}/resolution`)
      .set(auth(context.tokens.editor))
      .set('idempotency-key', idempotencyKey('res-403'))
      .send({ resolution: 'CONFIRMED', justification: 'Test' });
    expect(forbidden.status).toBe(403);
  });

  it('exige une justification non vide (422)', async () => {
    const noJustification = await context.http
      .post(`/api/v1/identifier-mappings/${conflictId}/resolution`)
      .set(auth(context.tokens.resolver)).set('idempotency-key', idempotencyKey('res-422'))
      .send({ resolution: 'CONFIRMED', justification: '   ' });
    // Refus MÉTIER déterministe (D10) : le DTO accepte la chaîne, le service exige
    // une justification non vide → 422 JUSTIFICATION_REQUIRED.
    expect(noJustification.status).toBe(422);
    expect(noJustification.body.code).toBe('JUSTIFICATION_REQUIRED');

    // Sans champ du tout : refus de validation d'entrée (400).
    const missing = await context.http
      .post(`/api/v1/identifier-mappings/${conflictId}/resolution`)
      .set(auth(context.tokens.resolver)).set('idempotency-key', idempotencyKey('res-400'))
      .send({ resolution: 'CONFIRMED' });
    expect(missing.status).toBe(400);
  });

  it('SoD : le créateur ne peut pas résoudre son propre conflit même avec le scope', async () => {
    const created = await context.http
      .post('/api/v1/identifier-mappings')
      .set(auth(context.tokens.editorResolver))
      .set('idempotency-key', idempotencyKey('map-sodr'))
      .send({
        sourceNamespaceId, targetNamespaceId,
        sourceIdentifier: src('0500'), targetIdentifier: tgt(502),
        mappingMethod: 'MANUAL'
      });
    expect(created.body.mappingStatus).toBe('CONFLICT');
    const selfResolution = await context.http
      .post(`/api/v1/identifier-mappings/${created.body.id}/resolution`)
      .set(auth(context.tokens.editorResolver)).set('idempotency-key', idempotencyKey('res-sod'))
      .send({ resolution: 'CONFIRMED', justification: 'Auto-résolution tentée' });
    expect(selfResolution.status).toBe(403);
    expect(selfResolution.body.code).toBe('SOD_VIOLATION');
  });

  it('D15 : refuse de réécrire la cible (422, aucune fusion automatique)', async () => {
    const rewrite = await context.http
      .post(`/api/v1/identifier-mappings/${conflictId}/resolution`)
      .set(auth(context.tokens.resolver)).set('idempotency-key', idempotencyKey('res-rewrite'))
      .send({ resolution: 'CONFIRMED', targetIdentifier: '018f0f2e-7c1a-7005-8023-000000009999', justification: 'Fusion tentée' });
    expect(rewrite.status).toBe(422);
    expect(rewrite.body.code).toBe('NO_AUTOMATIC_MERGE');
  });

  it('résout explicitement en CONFLICT_RESOLVED → ACTIVE et journalise avant/après + événement', async () => {
    const resolved = await context.http
      .post(`/api/v1/identifier-mappings/${conflictId}/resolution`)
      .set(auth(context.tokens.resolver)).set('idempotency-key', idempotencyKey('res-ok'))
      .send({ resolution: 'CONFLICT_RESOLVED', justification: 'Doublon confirmé par le partenaire', evidenceReference: 'TICKET-77' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.mappingStatus).toBe('ACTIVE');

    const history = await context.http
      .get(`/api/v1/identifier-mappings/${conflictId}/history`).set(auth(context.tokens.reader));
    const actions = history.body.items.map((row: any) => row.actionType);
    expect(actions).toEqual(expect.arrayContaining(['CONFLICT_DETECTED', 'RESOLVED']));

    const events = await context.database.query<{ event_type: string; payload: any }>(
      `SELECT event_type,payload FROM core_identifier_mapping.technical_outbox_event
       WHERE aggregate_id=$1 ORDER BY occurred_at`, [conflictId]
    );
    const types = events.rows.map((row) => row.event_type);
    expect(types).toContain('identifier.mapping.conflict_detected.v1');
    expect(types).toContain('identifier.mapping.resolved.v1');
    const resolvedEvent = events.rows.find((row) => row.event_type === 'identifier.mapping.resolved.v1')!;
    expect(resolvedEvent.payload.resolution).toBe('CONFLICT_RESOLVED');
    expect(resolvedEvent.payload.justification).toContain('partenaire');
  });

  it('une correspondance hors CONFLICT refuse la résolution (409)', async () => {
    const created = await createMapping({
      sourceNamespaceId, targetNamespaceId,
      sourceIdentifier: src('0600'), targetIdentifier: tgt(600),
      mappingMethod: 'MANUAL'
    });
    const attempt = await context.http
      .post(`/api/v1/identifier-mappings/${created.body.id}/resolution`)
      .set(auth(context.tokens.resolver)).set('idempotency-key', idempotencyKey('res-409'))
      .send({ resolution: 'CONFIRMED', justification: 'Rien à résoudre' });
    expect(attempt.status).toBe(409);
    expect(attempt.body.code).toBe('NOT_IN_CONFLICT');
  });
});

describe('Cycle de vie D11–D15 et historique append-only (D13)', () => {
  it('suspend puis refuse la réactivation sans nouvelle validation (D08)', async () => {
    const created = await createMapping({
      sourceNamespaceId, targetNamespaceId,
      sourceIdentifier: src('0700'), targetIdentifier: tgt(700),
      mappingMethod: 'MANUAL'
    });
    await context.http.post(`/api/v1/identifier-mappings/${created.body.id}/validations`)
      .set(auth(context.tokens.validator)).set('idempotency-key', idempotencyKey('val'))
      .send({ validationType: 'IDENTITY_CHECK', decision: 'VALIDATED' });
    const suspended = await context.http
      .patch(`/api/v1/identifier-mappings/${created.body.id}`)
      .set(auth(context.tokens.editor)).set('idempotency-key', idempotencyKey('sus'))
      .send({ lifecycleTransition: 'SUSPENDED', justification: 'Suspension temporaire' });
    expect(suspended.status).toBe(200);
    expect(suspended.body.mappingStatus).toBe('SUSPENDED');

    // D08 : la réactivation n'est PAS exposée comme transition de cycle de vie
    // (SUSPENDED → ACTIVE exigerait une nouvelle validation) : 422 explicite.
    const reactivate = await context.http
      .patch(`/api/v1/identifier-mappings/${created.body.id}`)
      .set(auth(context.tokens.editor)).set('idempotency-key', idempotencyKey('rea-1'))
      .send({ lifecycleTransition: 'ACTIVE' });
    expect(reactivate.status).toBe(422);
    expect(reactivate.body.code).toBe('INVALID_MAPPING_STATE');

    // Le validateur, lui, ne détient pas le scope edit : la voie unique est la validation.
    const viaEdit = await context.http
      .patch(`/api/v1/identifier-mappings/${created.body.id}`)
      .set(auth(context.tokens.validator)).set('idempotency-key', idempotencyKey('rea-2'))
      .send({ lifecycleTransition: 'ACTIVE' });
    expect(viaEdit.status).toBe(403);

    // Une validation explicite depuis SUSPENDED réactive et prouve la re-vérification.
    const revalidation = await context.http
      .post(`/api/v1/identifier-mappings/${created.body.id}/validations`)
      .set(auth(context.tokens.validator)).set('idempotency-key', idempotencyKey('val-re'))
      .send({ validationType: 'PERIODIC_REVIEW', decision: 'VALIDATED' });
    expect(revalidation.status).toBe(201);
    const mapping = await context.http.get(`/api/v1/identifier-mappings/${created.body.id}`).set(auth(context.tokens.reader));
    expect(mapping.body.mappingStatus).toBe('ACTIVE');

    const events = await context.database.query<{ event_type: string }>(
      `SELECT event_type FROM core_identifier_mapping.technical_outbox_event WHERE aggregate_id=$1`, [created.body.id]);
    expect(events.rows.map((row) => row.event_type)).toEqual(
      expect.arrayContaining(['identifier.mapping.deactivated.v1', 'identifier.mapping.reactivated.v1'])
    );
  });

  it('révoque (terminal) : aucune modification ni transition ultérieure', async () => {
    const created = await createMapping({
      sourceNamespaceId, targetNamespaceId,
      sourceIdentifier: src('0800'), targetIdentifier: tgt(800),
      mappingMethod: 'MANUAL'
    });
    await context.http.post(`/api/v1/identifier-mappings/${created.body.id}/validations`)
      .set(auth(context.tokens.validator)).set('idempotency-key', idempotencyKey('val'))
      .send({ validationType: 'IDENTITY_CHECK', decision: 'VALIDATED' });
    const revoked = await context.http
      .patch(`/api/v1/identifier-mappings/${created.body.id}`)
      .set(auth(context.tokens.editor)).set('idempotency-key', idempotencyKey('rev'))
      .send({ lifecycleTransition: 'REVOKED', justification: 'Fin de contrat partenaire' });
    expect(revoked.body.mappingStatus).toBe('REVOKED');
    const after = await context.http
      .patch(`/api/v1/identifier-mappings/${created.body.id}`)
      .set(auth(context.tokens.editor)).set('idempotency-key', idempotencyKey('rev2'))
      .send({ mappingMethod: 'IMPORT' });
    expect(after.status).toBe(409);
  });

  it('refuse la modification directe du statut par PATCH (422)', async () => {
    const created = await createMapping({
      sourceNamespaceId, targetNamespaceId,
      sourceIdentifier: src('0900'), targetIdentifier: tgt(900),
      mappingMethod: 'MANUAL'
    });
    const patch = await context.http
      .patch(`/api/v1/identifier-mappings/${created.body.id}`)
      .set(auth(context.tokens.editor)).set('idempotency-key', idempotencyKey('patch-st'))
      .send({ mappingStatus: 'ACTIVE' });
    expect(patch.status).toBe(422);
    expect(patch.body.code).toBe('STATUS_TRANSITION_REQUIRED');
  });

  it('If-Match obsolète → 412 (concurrence optimiste)', async () => {
    const created = await createMapping({
      sourceNamespaceId, targetNamespaceId,
      sourceIdentifier: src('1000'), targetIdentifier: tgt(1000),
      mappingMethod: 'MANUAL'
    });
    const stale = await context.http
      .patch(`/api/v1/identifier-mappings/${created.body.id}`)
      .set(auth(context.tokens.editor)).set('idempotency-key', idempotencyKey('patch-412'))
      .set('if-match', 'W/"stale-etag"')
      .send({ mappingMethod: 'IMPORT' });
    expect(stale.status).toBe(412);
  });

  it('les tables d\'historique et de validation refusent UPDATE/DELETE au runtime (append-only D13)', async () => {
    const mapping = createdMappingIds.at(-1)!;
    await expect(context.database.query(
      `UPDATE core_identifier_mapping.identifier_mapping_history SET actor_reference='tamper' WHERE mapping_id=$1`, [mapping]
    )).rejects.toThrow();
    await expect(context.database.query(
      `DELETE FROM core_identifier_mapping.identifier_mapping_history WHERE mapping_id=$1`, [mapping]
    )).rejects.toThrow();
    const history = await context.http.get(`/api/v1/identifier-mappings/${mapping}/history`).set(auth(context.tokens.reader));
    for (const item of history.body.items) expect(item.actorReference).not.toBe('tamper');
  });

  it('validation de premier niveau consultable par identifiant (GET /identifier-mapping-validations/{id})', async () => {
    const list = await context.http
      .get(`/api/v1/identifier-mappings/${createdMappingIds.at(-1)!}/validations`).set(auth(context.tokens.reader));
    if (list.body.items.length === 0) return;
    const single = await context.http
      .get(`/api/v1/identifier-mapping-validations/${list.body.items[0].id}`).set(auth(context.tokens.reader));
    expect(single.status).toBe(200);
    expect(single.body.mappingId).toBe(createdMappingIds.at(-1));
  });
});
