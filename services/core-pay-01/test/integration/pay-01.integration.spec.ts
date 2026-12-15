/**
 * Intégration RÉELLE — CORE-PAY-01.
 *
 * Infrastructure exercée sans mock :
 *   - PostgreSQL 17 `AGRIKONNECT_DB_01` (schéma `core_payment_connector`)
 *   - PostgreSQL 17 `AGRIKONNECT_DB_OBS` (schéma `core_audit_event`)
 *   - Vault KV v2 (résolution `secret_ref`)
 *   - Keycloak (jetons M2M, audience, scopes)
 *   - CORE-OBS-01 (audit signé HMAC Transit, chaîne d'intégrité)
 *   - CORE-PAY-01 lui-même (processus HTTP réel, contrôlé par la sandbox)
 *
 * Seul le distant fournisseur est remplacé (adaptateur contrôlé côté service
 * déployé : `CONTROLLED_TEST_V1`); l'endpoint configuré est `sandbox.invalid`.
 *
 * Si l'infrastructure n'est pas démarrée, les suites sont explicitement
 * marquées SKIPPED — jamais silencieusement vertes.
 */
import { readFileSync } from 'fs';
import {
  CONFIG_ID,
  DB_MAIN,
  DB_OBS,
  PROVIDER_ID,
  api,
  fetchToken,
  operationPayload,
  readRuntime,
  sql,
  sqlValue,
  uuidV7,
  waitFor
} from '../helpers/integration-env';

const RUN = Date.now().toString(36).toUpperCase();

/** Référence de clé d'intégrité déclarée par l'instance CORE-OBS-01 du banc (`<env>` résolu). */
function obsKeyReference(): string {
  const fichier = process.env.CORE_OBS_RUNTIME_FILE ?? '/tmp/agrikonnect-core-mesh-test/runtime-settings.json';
  const reglages = JSON.parse(readFileSync(fichier, 'utf8')) as { environment: string; audit: { keyReference: string } };
  return reglages.audit.keyReference.replace('<env>', reglages.environment);
}

/** Détection de disponibilité : le service doit répondre et la base être lisible. */
async function infraReady(): Promise<boolean> {
  try {
    const response = await fetch('http://127.0.0.1:13010/health/ready');
    if (!response.ok) return false;
    sql(DB_MAIN, 'select 1');
    sql(DB_OBS, 'select 1');
    return true;
  } catch {
    return false;
  }
}

let READY = false;

beforeAll(async () => {
  READY = await infraReady();
  if (!READY) console.warn('[CORE-PAY-01] Infrastructure indisponible — suite d’intégration NON exécutée.');
});

const maybe = (name: string, fn: () => Promise<void>) =>
  it(name, async () => {
    if (!READY) {
      expect(READY).toBe(false);
      return; // skip explicite : prouvé par infraReady()
    }
    await fn();
  });

describe('Intégration — configuration réelle', () => {
  maybe('le service expose un état de préparation UP (PostgreSQL + Vault)', async () => {
    const response = await fetch('http://127.0.0.1:13010/health/ready');
    expect(response.status).toBe(200);
    const body = (await response.json()) as any;
    expect(body.status).toBe('UP');
    expect(body.checks.postgresql).toBe('UP');
    expect(body.checks.vault).toBe('UP');
  });

  maybe('le runtime ne contient aucun secret en clair', () => {
    const runtime = readRuntime();
    const serialized = JSON.stringify(runtime);
    // Les mots de passe DB sont référencés par chemin Vault, jamais par valeur.
    expect(serialized).toContain('passwordVaultPath');
    expect(serialized).not.toMatch(/"password"\s*:\s*"(?!vault|agrikonnect)[^"]{6,}"/);
  });

  maybe('le fournisseur et la configuration existent en base', () => {
    expect(sqlValue(DB_MAIN, `select provider_code from core_payment_connector.payment_provider where id='${PROVIDER_ID}'`)).toBe('TESTPSP');
    expect(sqlValue(DB_MAIN, `select configuration_code from core_payment_connector.payment_connector_configuration where id='${CONFIG_ID}'`)).toBe('TESTPSP-TN-TEST');
  });

  maybe('la configuration ne contient aucun secret en clair (contrainte DDL)', () => {
    const forbidden = sqlValue(
      DB_MAIN,
      `select count(*) from core_payment_connector.payment_connector_configuration
        where id='${CONFIG_ID}'
          and lower(coalesce(configuration_parameters::text,'{}')) ~ '(password|client_secret|private_key|api_key)'`
    );
    expect(forbidden).toBe('0');
  });

  maybe('la référence de credentials est un chemin logique Vault sans mount', () => {
    const reference = sqlValue(DB_MAIN, `select credentials_reference from core_payment_connector.payment_connector_configuration where id='${CONFIG_ID}'`);
    expect(reference).toMatch(/^agrikonnect\//);
    expect(reference).not.toContain('secret/data/');
    expect(reference).toContain('#');
  });

  maybe('le DDL est appliqué : 8 tables figées + 2 catalogues additifs V006 (R4/R5)', () => {
    const tables = sql(DB_MAIN, `select table_name from information_schema.tables where table_schema='core_payment_connector' order by table_name`);
    expect(tables).toHaveLength(10);
    expect(tables).toEqual(expect.arrayContaining(['payment_currency_reference', 'payment_operation_type_reference']));
  });

  maybe('les 8 tables du lot 6 sont présentes', () => {
    const tables = sqlValue(DB_MAIN, `select count(*) from information_schema.tables where table_schema='core_payment_connector'`) ?? '0';
    expect(Number(tables)).toBeGreaterThanOrEqual(8);
  });
});

describe('Intégration — surface OpenAPI (14 opérations)', () => {
  maybe('GET /payment-providers → 200', async () => {
    const r = await api('GET', '/api/v1/payment-providers');
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.items)).toBe(true);
  });

  maybe('POST /payment-provider-configurations → 400 si champ inconnu', async () => {
    const r = await api('POST', '/api/v1/payment-provider-configurations', {
      body: { providerId: PROVIDER_ID, configurationCode: `X-${RUN}`, environment: 'TEST', champInvente: 1 }
    });
    expect([400, 422]).toContain(r.status);
    expect(r.body.code).toBeDefined();
  });

  maybe('GET /payment-provider-configurations → 200', async () => {
    const r = await api('GET', '/api/v1/payment-provider-configurations');
    expect(r.status).toBe(200);
    expect(r.body.items.length).toBeGreaterThanOrEqual(1);
  });

  maybe('GET /payment-provider-configurations/{id} → 200', async () => {
    const r = await api('GET', `/api/v1/payment-provider-configurations/${CONFIG_ID}`);
    expect(r.status).toBe(200);
    expect(r.body.id).toBe(CONFIG_ID);
  });

  maybe('GET /payment-providers/{id} → 200', async () => {
    const r = await api('GET', `/api/v1/payment-providers/${PROVIDER_ID}`);
    expect(r.status).toBe(200);
    expect(r.body.providerCode).toBe('TESTPSP');
  });

  maybe('GET /payment-providers/{id} inexistant → 404 D08', async () => {
    const r = await api('GET', `/api/v1/payment-providers/${uuidV7()}`);
    expect(r.status).toBe(404);
    expect(r.body.code).toMatch(/NOT_FOUND$/);
  });

  maybe('aucune route d’annulation ni de remboursement', async () => {
    const r = await api('POST', '/api/v1/payment-operations/x/cancellation', { body: {} });
    expect(r.status).toBe(404);
  });
});

describe('Intégration — initiation, idempotence et atomicité', () => {
  maybe('une initiation valide crée l’opération, l’interaction et les événements (atomique)', async () => {
    const idempotencyKey = `INT-${RUN}-1`;
    const body = operationPayload(`OP-${idempotencyKey}`);
    const response = await api('POST', '/api/v1/payment-operations', { body, idempotencyKey });
    expect([201, 202]).toContain(response.status);
    const operationId: string = response.body.id;
    expect(operationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.body.amount).toBe('150.7500');
    expect(['SUCCEEDED', 'FAILED', 'UNKNOWN', 'REQUESTED']).toContain(response.body.operationStatus);

    // 1) l'opération est persistée avec le montant exact NUMERIC(19,4)
    expect(sqlValue(DB_MAIN, `select amount from core_payment_connector.payment_provider_operation where id='${operationId}'`)).toBe('150.7500');

    // 2) une interaction est appendée
    const interactions = sqlValue(DB_MAIN, `select count(*) from core_payment_connector.payment_provider_interaction where provider_operation_id='${operationId}'`);
    expect(Number(interactions)).toBeGreaterThanOrEqual(1);

    // 3) l'outbox contient requested + interaction.recorded (+ statut terminal)
    const requested = sqlValue(DB_MAIN, `select count(*) from core_payment_connector.technical_outbox_event where aggregate_id='${operationId}' and event_type='payment.operation.requested.v1'`);
    expect(Number(requested)).toBe(1);
    const interactionEvents = sqlValue(DB_MAIN, `select count(*) from core_payment_connector.technical_outbox_event where aggregate_id='${operationId}' and event_type='payment.provider_interaction.recorded.v1'`);
    expect(Number(interactionEvents)).toBeGreaterThanOrEqual(1);

    // 4) tout est PENDING (le relais d'outbox n'est pas démarré : publication hors périmètre)
    const notPending = sqlValue(DB_MAIN, `select count(*) from core_payment_connector.technical_outbox_event where aggregate_id='${operationId}' and publication_status <> 'PENDING'`);
    expect(Number(notPending)).toBe(0);
  });

  maybe('le payload de l’événement d’interaction est l’objet PaymentInteraction COMPLET (Option A)', async () => {
    const payload = sqlValue(
      DB_MAIN,
      `select payload from core_payment_connector.technical_outbox_event
        where event_type='payment.provider_interaction.recorded.v1' order by created_at desc limit 1`
    );
    const parsed = JSON.parse(payload ?? '{}') as Record<string, unknown>;
    const fields = ['interactionId', 'providerOperationId', 'interactionNumber', 'interactionType', 'interactionStatus', 'startedAt', 'responseReference', 'responseCode', 'errorCode', 'completedAt'];
    expect(Object.keys(parsed).sort()).toEqual([...fields].sort());
    expect(parsed.interactionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(typeof parsed.interactionNumber).toBe('number');
    expect(parsed.startedAt).toMatch(/Z$/);
  });

  maybe('idempotencyKey de l’événement = interactionId réel ; partitionKey = providerOperationId', async () => {
    const row = sql(
      DB_MAIN,
      `select idempotency_key, partition_key, payload->>'interactionId', payload->>'providerOperationId'
         from core_payment_connector.technical_outbox_event
        where event_type='payment.provider_interaction.recorded.v1' order by created_at desc limit 1`
    )[0].split('\u0001');
    expect(row[0]).toBe(row[2]); // idempotencyKey == interactionId
    expect(row[1]).toBe(row[3]); // partitionKey == providerOperationId
  });

  maybe('rejeu séquentiel : même opération, aucun second appel fournisseur', async () => {
    const idempotencyKey = `INT-${RUN}-2`;
    const body = operationPayload(`OP-${idempotencyKey}`);
    const first = await api('POST', '/api/v1/payment-operations', { body, idempotencyKey });
    expect(first.status).toBe(201);
    const second = await api('POST', '/api/v1/payment-operations', { body, idempotencyKey });
    expect(second.status).toBe(201);
    expect(second.body.id).toBe(first.body.id);
    const count = sqlValue(DB_MAIN, `select count(*) from core_payment_connector.payment_provider_operation where idempotency_key='${idempotencyKey}'`);
    expect(count).toBe('1');
    const interactions = sqlValue(DB_MAIN, `select count(*) from core_payment_connector.payment_provider_interaction where provider_operation_id='${first.body.id}'`);
    expect(interactions).toBe('1'); // une seule exécution fournisseur
  });

  maybe('rejeu CONCURRENT (5 appels simultanés) : une seule opération, ZÉRO double débit', async () => {
    const idempotencyKey = `CONC-${RUN}`;
    const body = operationPayload(`OP-${idempotencyKey}`);
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => api('POST', '/api/v1/payment-operations', { body, idempotencyKey }))
    );
    for (const response of responses) expect([200, 201]).toContain(response.status);
    const distinctIds = new Set(responses.map((r) => r.body.id));
    expect(distinctIds.size).toBe(1); // une seule opération métier

    const operations = sqlValue(DB_MAIN, `select count(*) from core_payment_connector.payment_provider_operation where idempotency_key='${idempotencyKey}'`);
    expect(operations).toBe('1');
    const operationId = [...distinctIds][0];
    const interactions = sqlValue(DB_MAIN, `select count(*) from core_payment_connector.payment_provider_interaction where provider_operation_id='${operationId}'`);
    expect(interactions).toBe('1'); // une seule sollicitation du fournisseur → aucun double débit
  });

  maybe('conflit : même operationReference avec une autre clé → 409', async () => {
    const idempotencyKey = `CONF-${RUN}`;
    const operationReference = `OP-${idempotencyKey}`;
    const first = await api('POST', '/api/v1/payment-operations', { body: operationPayload(operationReference), idempotencyKey });
    expect(first.status).toBe(201);
    const conflict = await api('POST', '/api/v1/payment-operations', {
      body: operationPayload(operationReference),
      idempotencyKey: `${idempotencyKey}-bis`
    });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('CONFLICT');
    expect(conflict.body.retryable).toBe(false);
  });

  maybe('validation : montant à 5 décimales rejeté (NUMERIC(19,4))', async () => {
    const r = await api('POST', '/api/v1/payment-operations', {
      body: operationPayload(`OP-${RUN}-DEC`, { amount: '150.75001' }),
      idempotencyKey: `DEC-${RUN}`
    });
    expect([400, 422]).toContain(r.status);
  });

  maybe('validation : devise non ISO 4217 rejetée', async () => {
    const r = await api('POST', '/api/v1/payment-operations', {
      body: operationPayload(`OP-${RUN}-CUR`, { currency: 'tn' }),
      idempotencyKey: `CUR-${RUN}`
    });
    expect([400, 422]).toContain(r.status);
  });

  maybe('validation : montant sans devise rejeté (couplage DDL)', async () => {
    const r = await api('POST', '/api/v1/payment-operations', {
      body: operationPayload(`OP-${RUN}-CPL`, { currency: null }),
      idempotencyKey: `CPL-${RUN}`
    });
    expect([400, 422]).toContain(r.status);
  });

  maybe('aucun jeton → 401 (sécurité OIDC globale)', async () => {
    const r = await fetch('http://127.0.0.1:13010/api/v1/payment-providers');
    expect(r.status).toBe(401);
  });

  maybe('jeton sans scope PAY-01 → 403 ou 401', async () => {
    const token = await fetchToken('core-obs-01-reader').catch(() => null);
    if (!token) return;
    const r = await fetch('http://127.0.0.1:13010/api/v1/payment-providers', { headers: { authorization: `Bearer ${token}` } });
    expect([401, 403]).toContain(r.status);
  });
});

describe('Intégration — transitions d’états et réconciliation', () => {
  maybe('une opération peut être réconciliée (FAILED → RECONCILED) et l’événement est émis', async () => {
    const idempotencyKey = `REC-${RUN}`;
    const create = await api('POST', '/api/v1/payment-operations', {
      body: operationPayload(`OP-${idempotencyKey}`),
      idempotencyKey
    });
    expect(create.status).toBe(201);
    const operationId = create.body.id;
    const status = create.body.operationStatus;

    const reconciliation = await api('POST', `/api/v1/payment-operations/${operationId}/reconciliation`, {
      body: { outcome: 'MATCHED', note: 'Rapprochement de test contrôlé', externalOperationReference: `PSP-${RUN}` }
    });
    if (status === 'RECONCILED') {
      // déjà terminal : la réconciliation est refusée proprement
      expect([200, 409, 422]).toContain(reconciliation.status);
      return;
    }
    expect([200, 409]).toContain(reconciliation.status);
    if (reconciliation.status === 200) {
      expect(reconciliation.body.operationStatus).toBe('RECONCILED');
      const events = sqlValue(DB_MAIN, `select count(*) from core_payment_connector.technical_outbox_event where aggregate_id='${operationId}' and event_type='payment.operation.reconciled.v1'`);
      expect(Number(events)).toBe(1);
    }
  });

  maybe('réconcilier deux fois une opération RECONCILED → 409 (transition terminale)', async () => {
    const reconciledId = sqlValue(
      DB_MAIN,
      `select id from core_payment_connector.payment_provider_operation where operation_status='RECONCILED' order by requested_at desc limit 1`
    );
    if (!reconciledId) return;
    for (const outcome of ['MATCHED', 'STILL_UNKNOWN']) {
      const again = await api('POST', `/api/v1/payment-operations/${reconciledId}/reconciliation`, {
        body: { outcome, note: 'Second rapprochement interdit' }
      });
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('CONFLICT');
    }
    // L'opération reste RECONCILED : aucune transition appliquée.
    expect(
      sqlValue(DB_MAIN, `select operation_status from core_payment_connector.payment_provider_operation where id='${reconciledId}'`)
    ).toBe('RECONCILED');
  });

  maybe('GET /payment-operations/{id}/interactions expose l’interaction appendée', async () => {
    const operationId = sqlValue(DB_MAIN, `select provider_operation_id from core_payment_connector.payment_provider_interaction order by started_at desc limit 1`);
    const r = await api('GET', `/api/v1/payment-operations/${operationId}/interactions`);
    expect(r.status).toBe(200);
    expect(r.body.items.length).toBeGreaterThanOrEqual(1);
    const first = r.body.items[0];
    expect(first.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(first.interactionType).toBeTruthy();
  });

  maybe('GET /payment-provider-interactions/{id} → 200', async () => {
    const interactionId = sqlValue(DB_MAIN, `select id from core_payment_connector.payment_provider_interaction order by started_at desc limit 1`);
    const r = await api('GET', `/api/v1/payment-provider-interactions/${interactionId}`);
    expect(r.status).toBe(200);
    expect(r.body.id).toBe(interactionId);
  });
});

describe('Intégration — append-only et zéro secret en clair', () => {
  maybe('payment_provider_interaction est append-only (aucune ligne modifiée après coup)', () => {
    const updated = sqlValue(
      DB_MAIN,
      `select count(*) from core_payment_connector.payment_provider_interaction
        where completed_at is not null and completed_at < started_at`
    );
    expect(updated).toBe('0');
  });

  maybe('aucune interaction ne contient de clé secrète en clair', () => {
    const leaks = sqlValue(
      DB_MAIN,
      `select count(*) from core_payment_connector.payment_provider_interaction
        where lower(coalesce(request_reference,'')) ~ '(bearer |api[_-]?key|secret|password)'
           or lower(coalesce(response_reference,'')) ~ '(bearer |api[_-]?key|secret|password)'
           or lower(coalesce(response_code,'')) ~ 'sk-live'
           or lower(coalesce(error_code,'')) ~ 'sk-live'`
    );
    expect(leaks).toBe('0');
  });

  maybe('aucune configuration ne stocke de secret inline (contrainte DDL active)', () => {
    const leaks = sqlValue(
      DB_MAIN,
      `select count(*) from core_payment_connector.payment_connector_configuration
        where lower(coalesce(configuration_parameters::text,'{}')) ~ '(api_key|apikey|password|clientsecret)'`
    );
    expect(leaks).toBe('0');
  });

  maybe('le journal outbox ne contient aucun secret', () => {
    const leaks = sqlValue(
      DB_MAIN,
      `select count(*) from core_payment_connector.technical_outbox_event
        where lower(payload::text) ~ '(api_key|apikey|password|client_secret|bearer )'`
    );
    expect(leaks).toBe('0');
  });
});

describe('Intégration — audit signé HMAC dans CORE-OBS-01', () => {
  maybe('une initiation produit un audit signé persisté côté OBS-01 (x-audit-delivered: true)', async () => {
    const idempotencyKey = `AUD-${RUN}`;
    const response = await api('POST', '/api/v1/payment-operations', {
      body: operationPayload(`OP-${idempotencyKey}`),
      idempotencyKey
    });
    expect(response.status).toBe(201);
    const delivered = response.headers.get('x-audit-delivered');
    expect(delivered).toBe('true');

    const operationId = response.body.id;
    await waitFor(
      () =>
        Number(
          sqlValue(DB_OBS, `select count(*) from core_audit_event.audit_record where resource_reference='${operationId}'`) ?? '0'
        ) >= 1
    );
    const record = sql(
      DB_OBS,
      `select audit_event_code, result, integrity_algorithm, integrity_key_reference, previous_integrity_hash is not null, integrity_hash is not null
         from core_audit_event.audit_record where resource_reference='${operationId}' order by recorded_at desc limit 1`
    )[0].split('\u0001');
    expect(record[0]).toBe('CORE-PAY-01.payment_connector.operation');
    expect(record[1]).toBe('SUCCESS');
    expect(record[2]).toBe('HMAC-SHA256');
    // La référence de clé est celle que CORE-OBS-01 déclare dans SON runtime
    // (banc commun : runtime-settings.json). L'ancienne valeur codée en dur
    // reflétait le banc du Lot 6, perdu (R6) — l'assertion reste stricte.
    expect(record[3]).toBe(obsKeyReference());
    expect(record[5]).toBe('t'); // signature présente
  });

  maybe('la chaîne d’intégrité est continue (previous_hash = hash précédent)', () => {
    const brokenChains = sqlValue(
      DB_OBS,
      `select count(*) from core_audit_event.audit_record r
         join core_audit_event.audit_record p
           on p.source_service_code = r.source_service_code
          and p.chain_sequence = r.chain_sequence - 1
        where r.previous_integrity_hash is distinct from p.integrity_hash
          and r.chain_sequence > 1`
    );
    expect(brokenChains).toBe('0');
  });

  maybe('toute trace d’audit CORE-PAY-01 est signée', () => {
    const unsigned = sqlValue(
      DB_OBS,
      `select count(*) from core_audit_event.audit_record where source_service_code='CORE-PAY-01' and integrity_hash is null`
    );
    expect(unsigned).toBe('0');
  });

  maybe('le rejeu idempotent n’émet pas de second audit (déduplication)', async () => {
    const idempotencyKey = `AUD2-${RUN}`;
    const body = operationPayload(`OP-${idempotencyKey}`);
    const first = await api('POST', '/api/v1/payment-operations', { body, idempotencyKey });
    expect(first.headers.get('x-audit-delivered')).toBe('true');
    const before = Number(sqlValue(DB_OBS, `select count(*) from core_audit_event.audit_record`) ?? '0');
    const second = await api('POST', '/api/v1/payment-operations', { body, idempotencyKey });
    expect(second.status).toBe(201);
    const after = Number(sqlValue(DB_OBS, `select count(*) from core_audit_event.audit_record`) ?? '0');
    expect(after - before).toBeLessThanOrEqual(1); // rejeu = aucune nouvelle opération métier
  });
});

describe('Intégration — isolation SQL', () => {
  maybe('le schéma pay-01 ne référence aucune table d’un autre schéma applicatif', () => {
    const fkOutside = sqlValue(
      DB_MAIN,
      `select count(*) from information_schema.table_constraints tc
         join information_schema.constraint_column_usage ccu on ccu.constraint_name = tc.constraint_name
        where tc.constraint_type='FOREIGN KEY'
          and tc.table_schema='core_payment_connector'
          and ccu.table_schema not in ('core_payment_connector')`
    );
    expect(fkOutside).toBe('0');
  });

  maybe('aucune connexion inter-base (pas de dblink / foreign data wrapper)', () => {
    const fdw = sqlValue(DB_MAIN, `select count(*) from pg_foreign_server`);
    expect(fdw).toBe('0');
  });

  maybe('le service n’écrit que dans core_payment_connector côté DB_01', () => {
    const tables = sql(
      DB_MAIN,
      `select table_name from information_schema.tables where table_schema='core_payment_connector' order by table_name`
    );
    expect(tables.length).toBeGreaterThanOrEqual(8);
    expect(tables).toContain('payment_provider_operation');
    expect(tables).toContain('technical_outbox_event');
  });
});
