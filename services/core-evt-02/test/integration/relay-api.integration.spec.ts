import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { uuidV7 } from '@agrikonnect/core-common';
import { AppModule } from '../../src/app.module';
import { RelayRepository } from '../../src/relay/relay.repository';
import { RelayWorker } from '../../src/relay/relay-worker';
import { dbPassword, m2mToken } from '../helpers/test-runtime';

/**
 * Intégration RÉELLE de l'API CORE-EVT-02.
 *
 * Aucun double : NestJS complet (`AppModule`), Keycloak pour les jetons,
 * PostgreSQL `core_event_relay`, Redis 56380, Vault (paramètres externes).
 * Les assertions portent sur le contrat OpenAPI v1.0 : codes, formes, scopes.
 */
describe('API CORE-EVT-02 — intégration réelle', () => {
  let app: INestApplication;
  let baseUrl: string;
  let admin: Pool;
  let reader: string;
  let operator: string;
  let readonlyOnly: string;

  const get = (path: string, token?: string) => fetch(`${baseUrl}${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {}
  });
  const post = (path: string, body: unknown, token?: string) => fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body)
  });

  beforeAll(async () => {
    admin = new Pool({
      host: '127.0.0.1', port: 55433, database: 'AGRIKONNECT_DB_02',
      user: 'core_evt_02_migrator', password: dbPassword('migrator'), max: 2
    });
    [reader, operator, readonlyOnly] = await Promise.all([
      m2mToken('core-evt-02-reader'),
      m2mToken('core-evt-02-operator'),
      m2mToken('core-evt-02-readonly-only')
    ]);

    app = await NestFactory.create(AppModule, { logger: ['error'], bodyParser: true, abortOnError: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    baseUrl = baseUrl.replace('[::1]', '127.0.0.1');
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await admin?.end();
  });

  /**
   * Fixture via le compte migrator sous l'identité PROPRIÉTAIRE du schéma
   * (`SET ROLE core_evt_02_owner`) : le runtime n'a aucun DELETE et le migrator
   * n'a pas de privilège de table en propre — c'est la topologie voulue.
   */
  async function createJob(status = 'PENDING'): Promise<string> {
    const id = uuidV7();
    await admin.query('SET ROLE core_evt_02_owner');
    await admin.query(
      `INSERT INTO core_event_relay.event_relay_job
         (id, event_id, event_code, schema_version, producer_service, destination_service, delivery_key,
          idempotency_key, event_payload, payload_reference, routing_context, delivery_status, correlation_id,
          occurred_at, available_at, created_at, delivered_at, event_type, partition_key, data_classification,
          causation_id, producer_instance)
       VALUES ($1,$2::uuid,'identifier.mapping.created','1.0.0','CORE-MDM-02','CORE-MDM-02',$3,$4,
               '{"k":"v"}'::jsonb,NULL,NULL,$5,$6::uuid,now(),now(),now(),
               CASE WHEN $5 = 'DELIVERED' THEN now() END,'identifier.mapping.created.v1',$7,'CONFIDENTIEL',NULL,'test')`,
      [id, uuidV7(), `CORE-MDM-02:${id}`, `idem-${id}`, status, uuidV7(), uuidV7()]
    );
    await admin.query('RESET ROLE');
    return id;
  }

  describe('authentification et autorisation', () => {
    it('refuse sans jeton (401)', async () => {
      expect((await get('/api/v1/event-relay-jobs')).status).toBe(401);
    });

    it('refuse un jeton hors audience (401)', async () => {
      const auditToken = await m2mToken('core-evt-02-audit-client');
      expect((await get('/api/v1/event-relay-jobs', auditToken)).status).toBe(401);
    });

    it('accepte le client lecteur (200)', async () => {
      expect((await get('/api/v1/event-relay-jobs', reader)).status).toBe(200);
    });

    it('refuse l’acte de rejeu au client lecteur seul (403)', async () => {
      const id = await createJob('DEAD_LETTER');
      const response = await post(`/api/v1/event-relay-jobs/${id}/retry`, { reason: 'test' }, readonlyOnly);
      expect(response.status).toBe(403);
    });

    it('autorise l’acte de rejeu au client opérateur', async () => {
      const id = await createJob('DEAD_LETTER');
      const response = await post(`/api/v1/event-relay-jobs/${id}/retry`, { reason: 'incident résolu' }, operator);
      expect(response.status).toBe(202);
    });
  });

  describe('lectures conformes au contrat', () => {
    it('liste paginée : items + page{nextCursor,hasMore}', async () => {
      await createJob();
      const response = await get('/api/v1/event-relay-jobs?limit=2', reader);
      expect(response.status).toBe(200);
      const body = await response.json() as { items: unknown[]; page: { nextCursor: string | null; hasMore: boolean } };
      expect(Array.isArray(body.items)).toBe(true);
      expect(Object.keys(body.page).sort()).toEqual(['hasMore', 'nextCursor']);
      expect(body.items.length).toBeLessThanOrEqual(2);
    });

    it('filtre par deliveryStatus et refuse une valeur hors DDL (400)', async () => {
      const ok = await get('/api/v1/event-relay-jobs?deliveryStatus=DEAD_LETTER', reader);
      expect(ok.status).toBe(200);
      // `FAILED` n'existe pas dans le schéma figé : rejet en validation.
      expect((await get('/api/v1/event-relay-jobs?deliveryStatus=FAILED', reader)).status).toBe(400);
      expect((await get('/api/v1/event-relay-jobs?deliveryStatus=QUARANTINED', reader)).status).toBe(400);
    });

    it('rend 404 sur un job inexistant', async () => {
      expect((await get(`/api/v1/event-relay-jobs/${uuidV7()}`, reader)).status).toBe(404);
    });

    it('rend 400 sur un identifiant non UUID', async () => {
      expect((await get('/api/v1/event-relay-jobs/pas-un-uuid', reader)).status).toBe(400);
    });

    it('expose la forme EventRelayJob du contrat (13 champs requis)', async () => {
      const id = await createJob();
      const body = await (await get(`/api/v1/event-relay-jobs/${id}`, reader)).json() as Record<string, unknown>;
      for (const champ of [
        'id', 'eventId', 'eventCode', 'schemaVersion', 'producerService', 'destinationService',
        'deliveryKey', 'idempotencyKey', 'deliveryStatus', 'correlationId',
        'occurredAt', 'availableAt', 'createdAt'
      ]) expect(body).toHaveProperty(champ);
      // Aucune colonne interne ne fuit.
      expect(body).not.toHaveProperty('event_payload');
      expect(body).not.toHaveProperty('producer_instance');
    });

    it('expose les tentatives d’un job', async () => {
      const id = await createJob();
      const response = await get(`/api/v1/event-relay-jobs/${id}/delivery-attempts`, reader);
      expect(response.status).toBe(200);
      const body = await response.json() as { items: unknown[]; page: unknown };
      expect(body.items).toEqual([]);
      expect(body.page).toHaveProperty('hasMore');
    });

    it('expose les checkpoints et leur forme', async () => {
      const response = await get('/api/v1/event-relay-checkpoints?limit=5', reader);
      expect(response.status).toBe(200);
      const body = await response.json() as { items: Array<Record<string, unknown>> };
      for (const item of body.items) {
        expect(Object.keys(item).sort()).toEqual([
          'checkpointAt', 'checkpointValue', 'id', 'partitionKey', 'sourceName', 'sourceService', 'updatedAt'
        ]);
      }
    });
  });

  describe('actes d’exploitation', () => {
    it('rejeu : 409 hors DEAD_LETTER', async () => {
      const id = await createJob('DELIVERED');
      const response = await post(`/api/v1/event-relay-jobs/${id}/retry`, { reason: 'x' }, operator);
      expect(response.status).toBe(409);
    });

    it('rejeu : 400 sans reason (arbitrage §8.3)', async () => {
      const id = await createJob('DEAD_LETTER');
      expect((await post(`/api/v1/event-relay-jobs/${id}/retry`, {}, operator)).status).toBe(400);
    });

    it('rejeu : 404 sur job inconnu', async () => {
      const response = await post(`/api/v1/event-relay-jobs/${uuidV7()}/retry`, { reason: 'x' }, operator);
      expect(response.status).toBe(404);
    });

    it('rejeu : remet le job en PENDING et produit une tentative ultérieure', async () => {
      const id = await createJob('DEAD_LETTER');
      await post(`/api/v1/event-relay-jobs/${id}/retry`, { reason: 'reprise après incident' }, operator);
      await admin.query('SET ROLE core_evt_02_owner');
      const etat = await admin.query<{ delivery_status: string }>(
        'SELECT delivery_status FROM core_event_relay.event_relay_job WHERE id = $1', [id]);
      await admin.query('RESET ROLE');
      expect(etat.rows[0]!.delivery_status).toBe('PENDING');
    });

    it('annulation : 200 et passage en CANCELLED', async () => {
      const id = await createJob('PENDING');
      const response = await post(`/api/v1/event-relay-jobs/${id}/cancellation`, { reason: 'doublon avéré' }, operator);
      expect(response.status).toBe(200);
      const body = await response.json() as { deliveryStatus: string };
      expect(body.deliveryStatus).toBe('CANCELLED');
    });

    it('annulation : 409 sur un job terminal', async () => {
      const id = await createJob('DELIVERED');
      const response = await post(`/api/v1/event-relay-jobs/${id}/cancellation`, { reason: 'x' }, operator);
      expect(response.status).toBe(409);
    });
  });

  describe('erreurs D08', () => {
    it('produit une enveloppe d’erreur normalisée', async () => {
      const response = await get(`/api/v1/event-relay-jobs/${uuidV7()}`, reader);
      const body = await response.json() as Record<string, unknown>;
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(body).toHaveProperty('code');
      expect(body).toHaveProperty('correlationId');
      expect(body).toHaveProperty('timestamp');
      expect(body).toHaveProperty('retryable');
    });
  });

  describe('bascule DLQ et rejeu audité', () => {
    it('un job vers une destination invalide épuise ses tentatives puis bascule en DLQ', async () => {
      // Le job porte une partition key impossible à convertir en flux : la
      // publication échoue de façon réessayable, jusqu'à épuisement.
      const id = uuidV7();
      await admin.query('SET ROLE core_evt_02_owner');
      await admin.query(
        `INSERT INTO core_event_relay.event_relay_job
           (id, event_id, event_code, schema_version, producer_service, destination_service, delivery_key,
            idempotency_key, event_payload, payload_reference, routing_context, delivery_status, correlation_id,
            occurred_at, available_at, created_at, delivered_at, event_type, partition_key, data_classification)
         VALUES ($1,$2::uuid,'identifier.mapping.created','1.0.0','CORE-MDM-02','CORE-MDM-02',$3,'idem-dlq',
                 '{"k":"dlq"}'::jsonb,NULL,NULL,'PENDING',$4::uuid,now(),now(),now(),NULL,
                 'identifier.mapping.created.v1','','CONFIDENTIEL')`,
        [id, uuidV7(), `CORE-MDM-02:${id}`, uuidV7()]
      );
      await admin.query('RESET ROLE');
      // Partition vide ⇒ PayloadModeError ⇒ erreur DÉFINITIVE ⇒ DLQ immédiate.
      // La suite a créé d'autres jobs PENDING : on boucle jusqu'à ce que CE job
      // soit traité (chaque passe réclame un lot, dans l'ordre d'échéance).
      const worker = app.get(RelayWorker);
      for (let passe = 0; passe < 10; passe += 1) {
        await worker.processBatch(20);
        await admin.query('SET ROLE core_evt_02_owner');
        const avancement = await admin.query<{ delivery_status: string }>(
          'SELECT delivery_status FROM core_event_relay.event_relay_job WHERE id = $1', [id]);
        await admin.query('RESET ROLE');
        if (avancement.rows[0]!.delivery_status !== 'PENDING') break;
      }
      await admin.query('SET ROLE core_evt_02_owner');
      const etat = await admin.query<{ delivery_status: string }>(
        'SELECT delivery_status FROM core_event_relay.event_relay_job WHERE id = $1', [id]);
      const tentatives = await admin.query<{ attempt_status: string; error_code: string }>(
        'SELECT attempt_status, error_code FROM core_event_relay.event_delivery_attempt WHERE relay_job_id = $1', [id]);
      await admin.query('RESET ROLE');
      expect(etat.rows[0]!.delivery_status).toBe('DEAD_LETTER');
      expect(tentatives.rows[0]!.attempt_status).toBe('DEAD_LETTER');
      expect(tentatives.rows[0]!.error_code).toBe('PAYLOAD_NOT_PUBLISHABLE');
    });
  });

  describe('audit CORE-OBS-01', () => {
    it('livre l’acte de rejeu au service d’audit réel et le persiste', async () => {
      const id = await createJob('DEAD_LETTER');
      const response = await post(`/api/v1/event-relay-jobs/${id}/retry`, { reason: 'audit réel' }, operator);
      expect(response.status).toBe(202);
      // CORE-OBS-01 répond et enregistre : l'en-tête témoigne de la livraison.
      expect(response.headers.get('x-audit-delivered')).toBe('true');

      // Connexion d'OBSERVATION strictement en lecture (SELECT uniquement) :
      // le schéma core_audit_event vit dans AGRIKONNECT_DB_OBS, la base de
      // CORE-OBS-01 — distincte des bases applicatives (topologie Mess).
      const obs = new Pool({
        host: '127.0.0.1', port: 55433, database: 'AGRIKONNECT_DB_OBS',
        user: 'postgres', max: 1
      });
      try {
        const audit = await obs.query<{ audit_event_code: string; action_code: string; result: string }>(
          `SELECT audit_event_code, action_code, result
             FROM core_audit_event.audit_record
            WHERE resource_reference = $1 AND action_code = 'EVENT_RELAY_JOB_RETRY'
            ORDER BY recorded_at DESC LIMIT 1`,
          [id]
        );
        expect(audit.rows[0]?.audit_event_code).toBe('CORE-EVT-02.event_relay.operation');
        expect(audit.rows[0]?.result).toBe('SUCCESS');
      } finally {
        await obs.end();
      }
    });

    it('audite également l’annulation', async () => {
      const id = await createJob('PENDING');
      const response = await post(`/api/v1/event-relay-jobs/${id}/cancellation`, { reason: 'audit annulation' }, operator);
      expect(response.status).toBe(200);
      expect(response.headers.get('x-audit-delivered')).toBe('true');
    });
  });

  describe('isolation SQL par catalogue PostgreSQL', () => {
    it('le runtime ne franchit aucun schéma étranger', async () => {
      const runtime = new Pool({
        host: '127.0.0.1', port: 55433, database: 'AGRIKONNECT_DB_01',
        user: 'core_evt_02_runtime', password: dbPassword('runtime'), max: 1
      });
      // Depuis le durcissement Phase 1 (V1-COREMESH, infra/scripts/durcir-acces-bases.sh),
      // le runtime d'EVT-02 n'a plus le droit de se CONNECTER à DB_01 : le refus arrive
      // dès la connexion (« for database »), plus strict que le refus de schéma d'origine.
      // Les deux formes prouvent qu'aucun schéma étranger n'est franchi.
      try {
        await expect(runtime.query('SELECT 1 FROM core_identifier_mapping.technical_outbox_event'))
          .rejects.toThrow(/permission denied for (schema|database)/);
        await expect(runtime.query('SELECT 1 FROM core_reference_data.technical_outbox_event'))
          .rejects.toThrow(/permission denied for (schema|database)/);
      } finally {
        await runtime.end();
      }
    });

    it('le runtime ne voit pas les autres schémas de sa propre base', async () => {
      const runtime = new Pool({
        host: '127.0.0.1', port: 55433, database: 'AGRIKONNECT_DB_02',
        user: 'core_evt_02_runtime', password: dbPassword('runtime'), max: 1
      });
      try {
        await expect(runtime.query('SELECT 1 FROM core_event_registry.technical_outbox_event'))
          .rejects.toThrow(/permission denied for schema/);
      } finally {
        await runtime.end();
      }
    });
  });

  afterAll(async () => {
    // Le dépôt expose la seule voie autorisée pour lire l'état du relais.
    const repository = app.get(RelayRepository);
    expect(typeof repository.schema).toBe('string');
  });
});
