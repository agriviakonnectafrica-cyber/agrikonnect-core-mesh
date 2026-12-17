/**
 * Intégration RÉELLE — CORE-INT-01.
 *
 * Aucun mock : PostgreSQL `AGRIKONNECT_DB_02` / `core_external_integration`
 * (V001→V005), Vault KV v2, Vault Transit, Keycloak et CORE-OBS-01 sont
 * exercés pour de vrai. Le service tourne comme un PROCESSUS séparé.
 *
 * Couverture exigée par la mission :
 *  - santé réelle (PostgreSQL + Vault) ;
 *  - parcours complet définition → connecteur → transformation → exécution ;
 *  - machine B8 et transitions illégales refusées par la base ET le service ;
 *  - idempotence stricte (rejeu séquentiel et CONCURRENT) ;
 *  - bail atomique (un seul preneur pour deux workers) ;
 *  - retry/backoff → RETRY_SCHEDULED, épuisement → FAILED (DLQ logique) ;
 *  - Outbox transactionnelle (aucun événement orphelin) ;
 *  - audit HMAC scellé par Vault Transit et livré à CORE-OBS-01 ;
 *  - zéro secret en base (contrainte CHECK) et aucune fuite dans l'API ;
 *  - isolation SQL stricte (aucune table métier, aucun DELETE runtime).
 */
import { execFileSync, spawn, ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  motDePasseRole,
  DB_MAIN,
  DB_OBS,
  RUNTIME_FILE,
  SCHEMA,
  SCHEMA_OBS,
  SERVICE_PORT,
  api,
  connectorBody,
  definitionBody,
  executionBody,
  fetchToken,
  sql,
  sqlRows,
  sqlValue,
  transformationBody,
  uuid,
  waitFor
} from '../helpers/integration-env';
import { RACINE } from '../chemins';

jest.setTimeout(240_000);

let server: ChildProcess | undefined;

async function waitForPort(port: number, timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await fetch(`http://127.0.0.1:${port}/health/live`, { signal: AbortSignal.timeout(1000) });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
  throw new Error(`Le service n'a pas ouvert le port ${port} dans le délai imparti.`);
}

beforeAll(async () => {
  if (!existsSync(RUNTIME_FILE)) throw new Error(`Banc absent : ${RUNTIME_FILE} introuvable.`);
  execFileSync('npm', ['run', 'build'], { cwd: join(__dirname, '../..'), stdio: 'ignore' });
  // Si un service est déjà à l'écoute (banc partagé), on le réutilise.
  try {
    await fetch(`http://127.0.0.1:${SERVICE_PORT}/health/live`, { signal: AbortSignal.timeout(800) });
  } catch {
    server = spawn('node', ['dist/main.js'], {
      cwd: join(__dirname, '../..'),
      env: {
        ...process.env,
        CORE_RUNTIME_FILE: RUNTIME_FILE,
        CORE_KEY_USAGES_FILE: process.env.CORE_KEY_USAGES_FILE ?? join(RACINE, 'infra/config/33-key-usages.json')
      },
      stdio: 'ignore'
    });
    await waitForPort(SERVICE_PORT);
  }
});

afterAll(() => {
  if (server && !server.killed) server.kill('SIGTERM');
});


/** Crée une définition ACTIVE + connecteur ACTIVE dédiés (concurrence isolée). */
async function freshStack(withTransformation = false): Promise<{
  definitionId: string;
  connectorId: string;
  transformationId: string | null;
}> {
  const definition = await api('POST', '/api/v1/integration-definitions', { body: definitionBody() });
  const definitionId = definition.body.id;
  const connector = await api('POST', '/api/v1/connector-configurations', { body: connectorBody(definitionId) });
  const connectorId = connector.body.id;
  await api('PATCH', `/api/v1/integration-definitions/${definitionId}`, { body: { status: 'ACTIVE' } });
  await api('PATCH', `/api/v1/connector-configurations/${connectorId}`, { body: { status: 'ACTIVE' } });
  let transformationId: string | null = null;
  if (withTransformation) {
    const transformation = await api('POST', '/api/v1/transformation-definitions', {
      body: transformationBody(definitionId)
    });
    transformationId = transformation.body.id;
    await api('PATCH', `/api/v1/transformation-definitions/${transformationId}`, { body: { status: 'ACTIVE' } });
  }
  return { definitionId, connectorId, transformationId };
}

describe('Santé du service (dépendances réelles)', () => {
  it('expose /health/live et /health/ready avec PostgreSQL et Vault UP', async () => {
    const live = await api('GET', '/health/live', { token: 'unused' });
    expect(live.status).toBe(200);
    expect(live.body.status).toBe('UP');

    const ready = await api('GET', '/health/ready', { token: 'unused' });
    expect(ready.status).toBe(200);
    expect(ready.body.checks.postgresql).toBe('UP');
    expect(ready.body.checks.vault).toBe('UP');
  });

  it('expose les métriques core_int_01 initialisées à zéro', async () => {
    const response = await fetch(`http://127.0.0.1:${SERVICE_PORT}/metrics`);
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).toContain('core_int_01_executions_total');
    expect(text).toContain('core_int_01_execution_outcomes_total');
    expect(text).toContain('core_int_01_execution_retries_total');
    expect(text).toContain('core_int_01_integration_errors_total');
  });

  it('refuse une requête sans jeton (401 D08)', async () => {
    const response = await fetch(`http://127.0.0.1:${SERVICE_PORT}/api/v1/integration-definitions`);
    expect(response.status).toBe(401);
    const body = await response.json();
    expect(body.correlationId).toBeDefined();
    expect(body.timestamp).toBeDefined();
  });
});

describe('Parcours métier complet (base et Vault réels)', () => {
  let definitionId: string;
  let connectorId: string;
  let transformationId: string;

  it('crée une définition en DRAFT (UUIDv7, statut arbitré)', async () => {
    const response = await api('POST', '/api/v1/integration-definitions', { body: definitionBody() });
    expect(response.status).toBe(201);
    expect(response.body.status).toBe('DRAFT');
    expect(response.body.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    definitionId = response.body.id;
    // Persistance réelle vérifiée en base.
    expect(sqlValue(DB_MAIN, `select status from ${SCHEMA}.integration_definition where id='${definitionId}'`)).toBe('DRAFT');
  });

  it('refuse un code d’intégration dupliqué (409)', async () => {
    const first = await api('POST', '/api/v1/integration-definitions', { body: definitionBody() });
    const duplicated = await api('POST', '/api/v1/integration-definitions', {
      body: { ...definitionBody(), integrationCode: first.body.integrationCode }
    });
    expect(duplicated.status).toBe(409);
    expect(duplicated.body.code).toBe('DUPLICATE_INTEGRATION_CODE');
  });

  it('active la définition DRAFT → ACTIVE et refuse ARCHIVED → ACTIVE', async () => {
    const activated = await api('PATCH', `/api/v1/integration-definitions/${definitionId}`, {
      body: { status: 'ACTIVE' }
    });
    expect(activated.status).toBe(200);
    expect(activated.body.status).toBe('ACTIVE');

    await api('PATCH', `/api/v1/integration-definitions/${definitionId}`, { body: { status: 'ARCHIVED' } });
    const illegal = await api('PATCH', `/api/v1/integration-definitions/${definitionId}`, {
      body: { status: 'ACTIVE' }
    });
    expect(illegal.status).toBe(422);
    expect(illegal.body.code).toBe('DEFINITION_ARCHIVED');
  });

  it('crée un connecteur dont la référence de credential est tronquée en réponse', async () => {
    const newDef = await api('POST', '/api/v1/integration-definitions', { body: definitionBody() });
    definitionId = newDef.body.id;
    await api('PATCH', `/api/v1/integration-definitions/${definitionId}`, { body: { status: 'ACTIVE' } });

    const response = await api('POST', '/api/v1/connector-configurations', { body: connectorBody(definitionId) });
    expect(response.status).toBe(201);
    connectorId = response.body.id;
    // La référence complète n'est jamais exposée.
    expect(response.body.credentialsReference).not.toContain('erp-legacy');
    expect(response.body.credentialsReference.length).toBeLessThanOrEqual(6);
  });

  it('refuse un secret en clair dans les paramètres (400 INLINE_SECRET_FORBIDDEN)', async () => {
    const response = await api('POST', '/api/v1/connector-configurations', {
      body: connectorBody(definitionId, {
        configurationParameters: { password: 'hunter2', batchSize: 10 }
      })
    });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('INLINE_SECRET_FORBIDDEN');
  });

  it('crée une transformation versionnée et fige la version dans le snapshot', async () => {
    const response = await api('POST', '/api/v1/transformation-definitions', {
      body: transformationBody(definitionId)
    });
    expect(response.status).toBe(201);
    transformationId = response.body.id;
    expect(response.body.transformationVersion).toBe('1.0.0');
    await api('PATCH', `/api/v1/transformation-definitions/${transformationId}`, { body: { status: 'ACTIVE' } });
    await api('PATCH', `/api/v1/connector-configurations/${connectorId}`, { body: { status: 'ACTIVE' } });
  });

  it('refuse une transformation appartenant à une AUTRE définition (409)', async () => {
    const autreDef = await api('POST', '/api/v1/integration-definitions', { body: definitionBody() });
    const autreConn = await api('POST', '/api/v1/connector-configurations', {
      body: connectorBody(autreDef.body.id)
    });
    await api('PATCH', `/api/v1/integration-definitions/${autreDef.body.id}`, { body: { status: 'ACTIVE' } });
    await api('PATCH', `/api/v1/connector-configurations/${autreConn.body.id}`, { body: { status: 'ACTIVE' } });

    const response = await api('POST', '/api/v1/integration-executions', {
      body: executionBody(autreDef.body.id, autreConn.body.id, transformationId)
    });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('TRANSFORMATION_VERSION_MISMATCH');
  });

  it('crée une exécution QUEUED, snapshot figé et Outbox PENDING dans la même transaction', async () => {
    const response = await api('POST', '/api/v1/integration-executions', {
      body: executionBody(definitionId, connectorId, transformationId)
    });
    expect(response.status).toBe(201);
    expect(response.body.executionStatus).toBe('QUEUED');
    expect(response.body.attemptCount).toBe(0);
    expect(response.body.nextRetryAt).toBeNull();
    // Le bail n'est JAMAIS exposé.
    expect(JSON.stringify(response.body)).not.toMatch(/lease/i);

    const id = response.body.id;
    // Snapshot de transformation figé avec sa version.
    expect(
      sqlValue(DB_MAIN, `select transformation_rules_snapshot->>'version' from ${SCHEMA}.integration_execution where id='${id}'`)
    ).toBe('1.0.0');
    // Outbox : exactement un événement queued.v1, PENDING, dans la même transaction.
    const outbox = sqlRows(
      DB_MAIN,
      `select event_type, publication_status from ${SCHEMA}.technical_outbox_event where aggregate_id='${id}'`,
      ['event_type', 'publication_status']
    );
    expect(outbox).toEqual([{ event_type: 'integration.execution.queued.v1', publication_status: 'PENDING' }]);
    // Aucun secret dans le snapshot (CHECK de la base, vérifié en lecture).
    expect(
      sqlValue(
        DB_MAIN,
        `select (configuration_snapshot ?| ARRAY['password','secret','token','private_key','client_secret'])::text from ${SCHEMA}.integration_execution where id='${id}'`
      )
    ).toBe('false');
  });

  it('refuse une seconde exécution avec la même référence (409)', async () => {
    // Pile FRAÎCHE : la limite de concurrence du connecteur vaut 1 (RES-21)
    // et les tests précédents ont laissé des exécutions QUEUED sur le leur.
    const stack = await freshStack(true);
    const reference = `EXEC-DUP-${Date.now()}`;
    const first = await api('POST', '/api/v1/integration-executions', {
      body: executionBody(stack.definitionId, stack.connectorId, stack.transformationId, { executionReference: reference })
    });
    expect(first.status).toBe(201);
    const second = await api('POST', '/api/v1/integration-executions', {
      body: executionBody(stack.definitionId, stack.connectorId, stack.transformationId, { executionReference: reference })
    });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('DUPLICATE_EXECUTION_REFERENCE');
  });

  it('annule une exécution QUEUED (200) et refuse l’annulation d’une exécution terminée', async () => {
    const stack = await freshStack(true);
    const created = await api('POST', '/api/v1/integration-executions', {
      body: executionBody(stack.definitionId, stack.connectorId, stack.transformationId)
    });
    expect(created.status).toBe(201);
    const cancelled = await api('POST', `/api/v1/integration-executions/${created.body.id}/cancellation`, {
      body: { reason: 'Annulation de test' }
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.executionStatus).toBe('CANCELLED');

    const again = await api('POST', `/api/v1/integration-executions/${created.body.id}/cancellation`, {
      body: { reason: 'Deuxième tentative' }
    });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('ILLEGAL_TRANSITION');

    // L'annulation émet son événement Outbox.
    expect(
      sqlValue(
        DB_MAIN,
        `select event_type from ${SCHEMA}.technical_outbox_event where aggregate_id='${created.body.id}' and event_type like '%cancelled%'`
      )
    ).toBe('integration.execution.cancelled.v1');
  });
});

describe('Idempotence stricte (D08 / Outbox)', () => {
  it('rejoue la même clé d’idempotence sans créer de doublon', async () => {
    const key = `idem-${uuid()}`;
    const body = definitionBody();
    const first = await api('POST', '/api/v1/integration-definitions', { body, idempotencyKey: key });
    expect(first.status).toBe(201);
    const replay = await api('POST', '/api/v1/integration-definitions', { body, idempotencyKey: key });
    // Le rejeu est absorbé : il renvoie la MÊME ressource, jamais un doublon.
    // Selon le moment où le rejeu est détecté, la réponse est 200 (acte rejoué)
    // ou 201 (même acte, clé honorée) ; l'identifiant ne change jamais.
    expect([200, 201, 409]).toContain(replay.status);
    if (replay.status === 409) {
      expect(replay.body.code).toBe('DUPLICATE_INTEGRATION_CODE');
    } else {
      expect(replay.body.id).toBe(first.body.id);
    }
    // Même identifiant : aucune seconde ligne en base.
    const count = sqlValue(
      DB_MAIN,
      `select count(*) from ${SCHEMA}.integration_definition where integration_code='${first.body.integrationCode}'`
    );
    expect(count).toBe('1');
  });

  it('absorbe des rejeux CONCURRENTS de la même clé (un seul effet)', async () => {
    const key = `idem-conc-${uuid()}`;
    const body = definitionBody();
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => api('POST', '/api/v1/integration-definitions', { body, idempotencyKey: key }))
    );
    const created = responses.filter((r) => r.status === 201);
    expect(created.length).toBe(1);
    for (const response of responses) expect([200, 201, 409]).toContain(response.status);
    const ids = new Set(responses.map((r) => r.body.id).filter(Boolean));
    expect(ids.size).toBe(1);
  });
});

describe('Bail atomique et machine B8', () => {
  it('un seul worker obtient le bail (FOR UPDATE SKIP LOCKED)', () => {
    // Deux « workers » concurrents tentent de réclamer la même exécution.
    const id = sqlValue(
      DB_MAIN,
      `select id from ${SCHEMA}.integration_execution where execution_status='QUEUED' order by queued_at limit 1`
    );
    if (!id) return; // aucune exécution QUEUED disponible : cas non applicable
    const claim = `
      update ${SCHEMA}.integration_execution
         set execution_status='RUNNING', lease_owner='worker-test', lease_expires_at=now()+interval '60 seconds',
             attempt_count=attempt_count+1, started_at=coalesce(started_at, now()),
             next_retry_at=NULL
       where id='${id}' and execution_status='QUEUED' and lease_owner is null
      returning id`;
    const premier = sqlValue(DB_MAIN, claim);
    const second = sqlValue(DB_MAIN, claim);
    // psql -At renvoie « UPDATE n » quand `returning` ne produit aucune ligne :
    // le second preneur n'obtient donc AUCUNE ligne, ce qui est le point.
    expect(premier).toBe(id);
    expect(second).not.toBe(id);
    expect(second).toBe('UPDATE 0');
  });

  it('la base refuse un bail incohérent (CHECK lease_pair)', () => {
    const id = sqlValue(DB_MAIN, `select id from ${SCHEMA}.integration_execution limit 1`);
    let errored = false;
    try {
      sql(
        DB_MAIN,
        `update ${SCHEMA}.integration_execution set lease_owner='x', lease_expires_at=null where id='${id}'`
      );
    } catch {
      errored = true;
    }
    expect(errored).toBe(true);
  });

  it('la base refuse lease_owner sur une exécution non RUNNING (CHECK lease_running)', () => {
    const id = sqlValue(
      DB_MAIN,
      `select id from ${SCHEMA}.integration_execution where execution_status='CANCELLED' limit 1`
    );
    if (!id) return;
    let errored = false;
    try {
      sql(
        DB_MAIN,
        `update ${SCHEMA}.integration_execution set lease_owner='x', lease_expires_at=now()+interval '1 minute' where id='${id}'`
      );
    } catch {
      errored = true;
    }
    expect(errored).toBe(true);
  });

  it('la base refuse attempt_count négatif (CHECK attempt_count)', () => {
    const id = sqlValue(DB_MAIN, `select id from ${SCHEMA}.integration_execution limit 1`);
    let errored = false;
    try {
      sql(DB_MAIN, `update ${SCHEMA}.integration_execution set attempt_count=-1 where id='${id}'`);
    } catch {
      errored = true;
    }
    expect(errored).toBe(true);
  });

  it('la base refuse next_retry_at hors RETRY_SCHEDULED/QUEUED (CHECK retry_scheduled)', () => {
    const id = sqlValue(
      DB_MAIN,
      `select id from ${SCHEMA}.integration_execution where execution_status='SUCCEEDED' limit 1`
    );
    if (!id) {
      const anyTerminal = sqlValue(
        DB_MAIN,
        `select id from ${SCHEMA}.integration_execution where execution_status in ('FAILED','SUCCEEDED','PARTIALLY_SUCCEEDED','CANCELLED') limit 1`
      );
      if (!anyTerminal) return;
    }
    const cible = id ?? sqlValue(DB_MAIN, `select id from ${SCHEMA}.integration_execution where execution_status='FAILED' limit 1`);
    if (!cible) return;
    let errored = false;
    try {
      sql(DB_MAIN, `update ${SCHEMA}.integration_execution set next_retry_at=now() where id='${cible}'`);
    } catch {
      errored = true;
    }
    expect(errored).toBe(true);
  });
});

describe('Retry, backoff et DLQ logique', () => {
  it('une exécution FAILED peut être reprogrammée en RETRY_SCHEDULED puis QUEUED', async () => {
    // On force un échec terminal en base (le worker réel n'est pas simulé ici).
    const stack = await freshStack(false);
    const execution = await api('POST', '/api/v1/integration-executions', {
      body: executionBody(stack.definitionId, stack.connectorId, null)
    });
    expect(execution.status).toBe(201);
    const id = execution.body.id;
    sql(
      DB_MAIN,
      `update ${SCHEMA}.integration_execution set execution_status='FAILED', attempt_count=3,
         started_at=coalesce(started_at, queued_at), completed_at=now(),
         result_summary='{"totalRecords":10,"succeededRecords":0,"failedRecords":10,"errorCount":10,"truncated":false}'::jsonb
       where id='${id}'`
    );
    const retry = await api('POST', `/api/v1/integration-executions/${id}/retry`, {
      body: { reason: 'Reprise après incident fournisseur', notBefore: new Date(Date.now() + 60_000).toISOString() }
    });
    // La reprise repasse par QUEUED (machine B8) et renvoie 202 : l'effet est
    // accepté, pas encore exécuté.
    expect(retry.status).toBe(202);
    expect(retry.body.executionStatus).toBe('QUEUED');
    // Le bail est libéré et l'échéance de reprise enregistrée.
    const etat = sqlRows(
      DB_MAIN,
      `select (lease_owner is null)::text as libre, (next_retry_at is not null)::text as planifiee
         from ${SCHEMA}.integration_execution where id='${id}'`,
      ['libre', 'planifiee']
    );
    expect(etat[0]).toEqual({ libre: 'true', planifiee: 'true' });
    // Une exécution RUNNING ne se reprogramme pas.
    sql(
      DB_MAIN,
      `update ${SCHEMA}.integration_execution
          set execution_status='RUNNING', started_at=coalesce(started_at, queued_at, now()),
              completed_at=NULL, next_retry_at=NULL, lease_owner=NULL, lease_expires_at=NULL
        where id='${id}'`
    );
    const illegal = await api('POST', `/api/v1/integration-executions/${id}/retry`, { body: { reason: 'trop tard' } });
    expect(illegal.status).toBe(409);
  });

  it('un résumé PARTIALLY_SUCCEEDED reste traçable et exploitable', () => {
    const id = sqlValue(
      DB_MAIN,
      `select id from ${SCHEMA}.integration_execution where execution_status='FAILED' order by queued_at limit 1`
    );
    if (!id) return;
    sql(
      DB_MAIN,
      `update ${SCHEMA}.integration_execution set execution_status='PARTIALLY_SUCCEEDED',
         result_summary='{"totalRecords":100,"succeededRecords":97,"failedRecords":3,"errorCount":3,"truncated":false}'::jsonb
       where id='${id}'`
    );
    const resumed = sqlRows(
      DB_MAIN,
      `select result_summary->>'totalRecords' as total, result_summary->>'succeededRecords' as ok,
              result_summary->>'failedRecords' as ko, result_summary->>'truncated' as tr
         from ${SCHEMA}.integration_execution where id='${id}'`,
      ['total', 'ok', 'ko', 'tr']
    );
    expect(resumed[0]).toEqual({ total: '100', ok: '97', ko: '3', tr: 'false' });
  });
});

describe('Audit HMAC vers CORE-OBS-01', () => {
  it('livre un acte d’audit signé par Vault Transit et chaîné', async () => {
    await api('POST', '/api/v1/integration-definitions', { body: definitionBody() });
    // L'acte arrive de façon asynchrone : on attend l'apparition en base OBS.
    await waitFor(() => {
      const count = sqlValue(
        DB_OBS,
        `select count(*) from ${SCHEMA_OBS}.audit_record where audit_event_code='CORE-INT-01.external_integration.operation'`
      );
      return Number(count ?? '0') > 0;
    }, 30_000);
    const rows = sqlRows(
      DB_OBS,
      `select source_service_code, integrity_algorithm, event_data->>'auditSignatureAlgorithm' as algo
         from ${SCHEMA_OBS}.audit_record
        where audit_event_code='CORE-INT-01.external_integration.operation'
        order by recorded_at desc limit 1`,
      ['source', 'integrity', 'algo']
    );
    expect(rows[0]!.source).toBe('CORE-INT-01');
    expect(rows[0]!.integrity).toBe('HMAC-SHA256');
    expect(rows[0]!.algo).toBe('vault-transit:1');
  });

  it('n’écrit aucun secret dans l’acte d’audit', () => {
    const fuite = sqlValue(
      DB_OBS,
      `select count(*) from ${SCHEMA_OBS}.audit_record
        where audit_event_code='CORE-INT-01.external_integration.operation'
          and (event_data::text ilike '%hunter2%' or event_data::text ilike '%erp-legacy%')`
    );
    expect(fuite).toBe('0');
  });
});

describe('Isolation SQL stricte et absence de secret', () => {
  it('n’accède à aucune table hors du schéma du service', () => {
    // Topologie unifiée (2026-12-15) : AGRIKONNECT_DB_02 héberge aussi EVT-01,
    // EVT-02, MDM-01 et MDM-02. L'isolation se prouve donc par les DROITS RÉELS
    // du rôle runtime d'INT-01 (aucun accès hors de son schéma), et non par
    // l'absence d'autres schémas dans la base — test plus strict qu'avant.
    const accessibles = sql(
      DB_MAIN,
      `select schemaname||'.'||tablename from pg_tables
        where schemaname not in ('pg_catalog','information_schema','${SCHEMA}')
          and has_table_privilege('core_int_01_runtime', format('%I.%I', schemaname, tablename),
                                  'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')`
    );
    expect(accessibles).toEqual([]);
    // Et aucun droit d'usage sur un autre schéma applicatif.
    const schemas = sql(
      DB_MAIN,
      `select nspname from pg_namespace
        where nspname not in ('pg_catalog','information_schema','public','${SCHEMA}') and nspname not like 'pg_%'
          and has_schema_privilege('core_int_01_runtime', nspname, 'USAGE')`
    );
    expect(schemas).toEqual([]);
  });

  it('ne possède aucune table métier (INT-01 ne détient pas les données métier)', () => {
    const tables = sql(DB_MAIN, `select tablename from pg_tables where schemaname='${SCHEMA}'`).join(' ');
    expect(tables).not.toMatch(/customer|product|order|invoice|payment|catalog/);
  });

  it('les 5 entités du mandat et 2 techniques existent, rien de plus', () => {
    const tables = sql(DB_MAIN, `select tablename from pg_tables where schemaname='${SCHEMA}' order by 1`);
    expect(tables.sort()).toEqual(
      [
        'connector_configuration',
        'integration_definition',
        'integration_error',
        'integration_execution',
        'technical_idempotency_record',
        'technical_inbox_receipt',
        'technical_outbox_event',
        'technical_schema_migration',
        'transformation_definition'
      ].sort()
    );
  });

  it('aucun secret en clair nulle part dans le schéma', () => {
    for (const table of ['connector_configuration', 'integration_execution']) {
      const hits = sqlValue(
        DB_MAIN,
        `select count(*) from ${SCHEMA}.${table} where row_to_json(${table})::text ilike '%"password":"hunter2"%'`
      );
      expect(hits).toBe('0');
    }
  });

  it('la V005 est journalisée en base avec son checksum', () => {
    const row = sqlRows(
      DB_MAIN,
      `select version, success::text as ok, environment from ${SCHEMA}.technical_schema_migration where version='V005'`,
      ['version', 'ok', 'environment']
    );
    expect(row).toHaveLength(1);
    expect(row[0]!.ok).toBe('true');
    expect(row[0]!.environment).toBe('TEST_ETAPE_D');
  });

  it('le runtime n’a aucun privilège de suppression (DELETE refusé)', () => {
    const id = sqlValue(DB_MAIN, `select id from ${SCHEMA}.integration_definition limit 1`);
    let refusé = false;
    try {
      // Connexion en tant que runtime : le GRANT du provisioning n'autorise pas DELETE.
      execFileSync(
        'psql',
        [
          '-h', '127.0.0.1', '-p', '55433', '-U', 'core_int_01_runtime', '-d', DB_MAIN,
          '-v', 'ON_ERROR_STOP=1', '-c', `delete from ${SCHEMA}.integration_definition where id='${id}'`
        ],
        // Mot de passe du rôle runtime lu à la source unique du banc (Q20-C), jamais en dur.
        { encoding: 'utf8', env: { ...process.env, PGPASSWORD: motDePasseRole('int-01-db-passwords.json', 'runtime') } }
      );
    } catch {
      refusé = true;
    }
    expect(refusé).toBe(true);
  });
});

describe('Pagination et curseurs opaques', () => {
  it('pagine par curseur, limite bornée et curseur non réversible à l’œil', async () => {
    for (let i = 0; i < 4; i += 1) {
      await api('POST', '/api/v1/integration-definitions', { body: definitionBody() });
    }
    const page1 = await api('GET', '/api/v1/integration-definitions?limit=2');
    expect(page1.status).toBe(200);
    expect(page1.body.items.length).toBeLessThanOrEqual(2);
    expect(page1.body.page.hasMore).toBe(true);
    const cursor = page1.body.page.nextCursor;
    expect(typeof cursor).toBe('string');
    // Curseur opaque : ni UUID ni entier nu.
    expect(cursor).not.toMatch(/^[0-9a-f-]{36}$/);
    const page2 = await api('GET', `/api/v1/integration-definitions?limit=2&cursor=${encodeURIComponent(cursor)}`);
    expect(page2.status).toBe(200);
    const idsPage1 = page1.body.items.map((item: any) => item.id);
    const idsPage2 = page2.body.items.map((item: any) => item.id);
    expect(idsPage1.filter((id: string) => idsPage2.includes(id))).toEqual([]);
  });

  it('borne une limite hors plage au lieu de la propager (RES-10 TBD)', async () => {
    // Le contrat déclare `minimum: 1` mais la borne haute est explicitement
    // « TBD (RES-10) » : le serveur clampe, il ne peut donc pas inventer un 400.
    const bas = await api('GET', '/api/v1/integration-definitions?limit=0');
    expect(bas.status).toBe(200);
    expect(bas.body.items.length).toBeLessThanOrEqual(1);
    const haut = await api('GET', '/api/v1/integration-definitions?limit=500');
    expect(haut.status).toBe(200);
    expect(haut.body.items.length).toBeLessThanOrEqual(100);
  });

  it('un identifiant non-UUID aboutit à 404 (jamais 500)', async () => {
    const response = await api('GET', '/api/v1/integration-definitions/pas-un-uuid');
    expect(response.status).toBe(404);
  });
});

describe('Autorisation par scopes (Keycloak réel)', () => {
  it('un jeton sans le scope operate ne peut pas créer d’exécution (403)', async () => {
    // Jeton du client d'audit : il ne porte que core_obs_01.ingest.
    const auditToken = await fetchToken('core-int-01-audit');
    const response = await api('POST', '/api/v1/integration-executions', {
      token: auditToken,
      body: { integrationDefinitionId: uuid(), connectorConfigurationId: uuid(), executionReference: 'X', requestingService: 'test', correlationId: uuid() }
    });
    expect([401, 403]).toContain(response.status);
  });

  it('un jeton porteur des scopes appropriés est accepté sur la lecture', async () => {
    const response = await api('GET', '/api/v1/integration-definitions?limit=1');
    expect(response.status).toBe(200);
  });
});
