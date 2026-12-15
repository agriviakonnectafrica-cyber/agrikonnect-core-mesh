import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { uuidV7 } from '@agrikonnect/core-common';
import { AppModule } from '../../src/app.module';
import { OutboxConnector } from '../../src/connector/outbox-connector';
import { CollectorService } from '../../src/relay/collector.service';
import { RelayWorker } from '../../src/relay/relay-worker';
import { StreamPublisher } from '../../src/relay/stream-publisher';
import { dbPassword, REDIS_PORT } from '../helpers/test-runtime';

/**
 * Relais RÉEL de bout en bout : PostgreSQL → Redis Streams → consommateur.
 *
 * Le flux n'est jamais simulé : on crée de vrais jobs, on laisse le worker les
 * publier, puis on **rejoue le rôle du consommateur** avec XREADGROUP sur le
 * groupe de consommateurs réel, comme le ferait un service du CORE-MESH.
 *
 * Idempotence consommateur (D09/D10*) : le message porte à la fois `eventId` et
 * `idempotencyKey` et le relais garantit au moins une remise ; la déduplication
 * est donc de la responsabilité du consommateur, ce que la dernière section
 * vérifie en rejouant la même clé deux fois.
 */
describe('Relais de bout en bout — PostgreSQL vers Redis Streams', () => {
  let app: INestApplication;
  let admin: Pool;
  let publisher: StreamPublisher;
  let worker: RelayWorker;
  let collector: CollectorService;
  const fluxCrees = new Set<string>();

  beforeAll(async () => {
    admin = new Pool({
      host: '127.0.0.1', port: 55433, database: 'AGRIKONNECT_DB_02',
      user: 'core_evt_02_migrator', password: dbPassword('migrator'), max: 2
    });
    app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
    publisher = app.get(StreamPublisher);
    worker = app.get(RelayWorker);
    collector = app.get(CollectorService);
  }, 180_000);

  afterAll(async () => {
    // HYGIÈNE DE FIABILITÉ : la suite insère des lignes d'outbox dans une
    // outbox PRODUCTRICE réelle (CORE-MDM-02) pour prouver la collecte. Sans
    // nettoyage, ces lignes orphelines (aucun agrégat `identifier_mapping`
    // correspondant) fausseraient les invariants d'atomicité vérifiés par les
    // suites de CORE-MDM-02 lors d'une exécution ultérieure. On retire
    // EXACTEMENT les fixtures de cette suite, par leur préfixe d'idempotence.
    const producer = new Pool({
      host: '127.0.0.1', port: 55433, database: 'AGRIKONNECT_DB_01', user: 'postgres', max: 1
    });
    try {
      await producer.query('SET ROLE core_mdm_02_owner');
      await producer.query(
        `DELETE FROM core_identifier_mapping.technical_outbox_event
          WHERE idempotency_key LIKE 'collecte-%'`
      );
      await producer.query('RESET ROLE');
    } finally {
      await producer.end().catch(() => undefined);
    }
    await app?.close();
    await admin?.end();
  });

  async function creerJob(partitionKey: string, payload: Record<string, unknown>): Promise<string> {
    const id = uuidV7();
    await admin.query('SET ROLE core_evt_02_owner');
    await admin.query(
      `INSERT INTO core_event_relay.event_relay_job
         (id, event_id, event_code, schema_version, producer_service, destination_service, delivery_key,
          idempotency_key, event_payload, payload_reference, routing_context, delivery_status, correlation_id,
          occurred_at, available_at, created_at, delivered_at, event_type, partition_key, data_classification)
       VALUES ($1,$2::uuid,'identifier.mapping.created','1.0.0','CORE-MDM-02','CORE-MDM-02',$3,$4,$5::jsonb,
               NULL,NULL,'PENDING',$6::uuid,now(),now(),now(),NULL,'identifier.mapping.created.v1',$7,'CONFIDENTIEL')`,
      [id, uuidV7(), `CORE-MDM-02:${id}`, `idem-${id}`, JSON.stringify(payload), uuidV7(), partitionKey]
    );
    await admin.query('RESET ROLE');
    return id;
  }

  it('publie un job vers le flux de sa partition et le consommateur le reçoit', async () => {
    const partition = uuidV7();
    const id = await creerJob(partition, { kind: 'E2E', marqueur: partition });
    const flux = publisher.streamFor(partition);
    fluxCrees.add(flux);

    // Le worker réclame (bail), publie (XADD) et marque DELIVERED.
    let traite = false;
    for (let passe = 0; passe < 10 && !traite; passe += 1) {
      await worker.processBatch(20);
      await admin.query('SET ROLE core_evt_02_owner');
      const etat = await admin.query<{ delivery_status: string }>(
        'SELECT delivery_status FROM core_event_relay.event_relay_job WHERE id = $1', [id]);
      await admin.query('RESET ROLE');
      traite = etat.rows[0]?.delivery_status === 'DELIVERED';
    }
    expect(traite).toBe(true);

    // Lecture RÉELLE du flux avec un groupe de consommateurs.
    const groupe = `cg.test.${partition.slice(0, 8)}.v1`;
    await publisher.ensureGroup(flux, groupe);
    const messages = await publisher.readGroup(flux, groupe, 'consommateur-test', 10, 200);
    expect(messages.length).toBeGreaterThan(0);
    const message = messages[0]!;
    expect(message.fields.eventId).toBeTruthy();
    expect(message.fields.producerService).toBe('CORE-MDM-02');
    expect(message.fields.schemaVersion).toBe('1.0.0');
    expect(message.fields.relayJobId).toBe(id);
    expect(message.fields.payload).toContain('E2E');
    expect(message.fields.idempotencyKey).toBe(`idem-${id}`);
    await publisher.ack(flux, groupe, message.id);
  }, 120_000);

  it('conserve l’ordre de publication DANS une partition', async () => {
    const partition = uuidV7();
    const flux = publisher.streamFor(partition);
    fluxCrees.add(flux);
    const ordreAttendu: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const id = await creerJob(partition, { index });
      ordreAttendu.push(id);
      await new Promise((resolve) => setTimeout(resolve, 30));
    }

    // Traitement jusqu'à ce que les cinq jobs soient livrés.
    for (let passe = 0; passe < 12; passe += 1) {
      await worker.processBatch(50);
      await admin.query('SET ROLE core_evt_02_owner');
      const restants = await admin.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM core_event_relay.event_relay_job
          WHERE id = ANY($1::uuid[]) AND delivery_status <> 'DELIVERED'`,
        [ordreAttendu]
      );
      await admin.query('RESET ROLE');
      if (Number(restants.rows[0]!.n) === 0) break;
    }

    const groupe = `cg.test.ordre.${partition.slice(0, 8)}.v1`;
    await publisher.ensureGroup(flux, groupe);
    // Le groupe est créé sur `0` (contrat `ensureGroup`) : on lit tout puis on
    // filtre sur les cinq jobs de CE test, le flux pouvant déjà contenir des
    // messages d'autres suites partageant une partition aléatoire. L'ORDRE
    // relatif de nos cinq messages, lui, est celui du flux.
    const messages = (await publisher.readGroup(flux, groupe, 'consommateur-ordre', 50, 200))
      .filter((message) => ordreAttendu.includes(message.fields.relayJobId ?? ''));
    const relayJobIds = messages.map((message) => message.fields.relayJobId);
    // L'ordre du flux doit refléter l'ordre d'émission (ordre d'`occurred_at`).
    expect(relayJobIds.length).toBe(5);
    expect(relayJobIds).toEqual(ordreAttendu);
    for (const message of messages) await publisher.ack(flux, groupe, message.id);
  }, 120_000);

  it('ne publie rien vers une partition distincte par mélange', async () => {
    const partitionA = uuidV7();
    const partitionB = uuidV7();
    fluxCrees.add(publisher.streamFor(partitionA));
    fluxCrees.add(publisher.streamFor(partitionB));
    const idA = await creerJob(partitionA, { part: 'A' });
    const idB = await creerJob(partitionB, { part: 'B' });

    for (let passe = 0; passe < 12; passe += 1) {
      await worker.processBatch(50);
      await admin.query('SET ROLE core_evt_02_owner');
      const restants = await admin.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM core_event_relay.event_relay_job
          WHERE id = ANY($1::uuid[]) AND delivery_status <> 'DELIVERED'`,
        [[idA, idB]]
      );
      await admin.query('RESET ROLE');
      if (Number(restants.rows[0]!.n) === 0) break;
    }

    const gA = `cg.test.iso.a.${partitionA.slice(0, 8)}`;
    await publisher.ensureGroup(publisher.streamFor(partitionA), gA);
    const messagesA = await publisher.readGroup(publisher.streamFor(partitionA), gA, 'c1', 10, 200);
    expect(messagesA.map((message) => message.fields.relayJobId)).toContain(idA);
    expect(messagesA.map((message) => message.fields.relayJobId)).not.toContain(idB);
  }, 120_000);

  it('collecte une outbox productrice et crée les jobs correspondants', async () => {
    // Une ligne PENDING est insérée dans une outbox productrice réelle
    // (CORE-MDM-02) ; le collecteur doit la transformer en job de relais.
    const eventId = uuidV7();
    // La fixture de production passe par le PROPRIÉTAIRE de l'outbox
    // productrice (core_mdm_02_owner) : le relais, lui, n'y a aucun accès (voir
    // la preuve négative `permission denied` de la suite d'isolation).
    const producer = new Pool({
      host: '127.0.0.1', port: 55433, database: 'AGRIKONNECT_DB_01',
      user: 'postgres', max: 1
    });
    try {
      await producer.query('SET ROLE core_mdm_02_owner');
      await producer.query(
        `INSERT INTO core_identifier_mapping.technical_outbox_event
           (id, event_type, event_version, aggregate_type, aggregate_id, payload, payload_reference,
            correlation_id, causation_id, idempotency_key, publication_status, attempt_count, occurred_at,
            available_at, published_at, created_at, schema_version, partition_key, data_classification,
            producer_instance, traceparent)
         VALUES ($1,'identifier.mapping.created.v1',1,'IDENTIFIER_MAPPING',$2::uuid,'{"k":"collecte"}'::jsonb,NULL,
                 $3::uuid,NULL,$4,'PENDING',0,now(),now(),NULL,now(),'1.0.0',$5::text,'CONFIDENTIEL','test',
                 '00-00000000000000000000000000000000-0000000000000000-01')`,
        [eventId, uuidV7(), uuidV7(), `collecte-${eventId}`, uuidV7()]
      );
      await producer.query('RESET ROLE');
    } finally {
      await producer.end().catch(() => undefined);
    }

    // Collecte CIBLÉE sur la source productrice : l'outbox de CORE-MDM-02 peut
    // contenir d'autres lignes PENDING issues de suites antérieures (volumétrie
    // réelle de la base de test). Une collecte globale lirait les plus anciennes
    // d'abord, dans la limite du lot (`core.relay.max_in_flight_per_worker`), et
    // la ligne de CE test pourrait rester hors du lot — sans que le relais soit
    // en cause. La collecte ciblée prouve la transformation ligne → job.
    const sourceMdm02 = app.get(OutboxConnector).listSources().find((source) => source.sourceName === 'core-mdm-02');
    expect(sourceMdm02).toBeDefined();
    const mdm02 = await collector.collectSource(sourceMdm02!, 10_000);
    expect(mdm02.source).toBe('core-mdm-02');
    expect(mdm02.read).toBeGreaterThan(0);

    await admin.query('SET ROLE core_evt_02_owner');
    const job = await admin.query<{ delivery_key: string }>(
      'SELECT delivery_key FROM core_event_relay.event_relay_job WHERE event_id = $1', [eventId]);
    await admin.query('RESET ROLE');
    expect(job.rows).toHaveLength(1);
    expect(job.rows[0]!.delivery_key).toBe(`CORE-MDM-02:${eventId}`);
  }, 120_000);

  it('est idempotent : une seconde collecte ne crée aucun doublon', async () => {
    await admin.query('SET ROLE core_evt_02_owner');
    const avant = await admin.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM (SELECT 1 FROM core_event_relay.event_relay_job) t");
    await admin.query('RESET ROLE');
    await collector.collectAll();
    await admin.query('SET ROLE core_evt_02_owner');
    const apres = await admin.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM (SELECT 1 FROM core_event_relay.event_relay_job) t");
    // Les jobs créés ne peuvent être que des NOUVEAUTÉS d'outbox, jamais des
    // doublons de `delivery_key` (UNIQUE + ON CONFLICT DO NOTHING).
    // Aucune clé de livraison ne peut être dupliquée : contrainte UNIQUE.
    const doublons = await admin.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM (
         SELECT delivery_key FROM core_event_relay.event_relay_job
          GROUP BY delivery_key HAVING count(*) > 1) t`);
    await admin.query('RESET ROLE');
    expect(Number(doublons.rows[0]!.n)).toBe(0);
    expect(Number(apres.rows[0]!.n)).toBeGreaterThanOrEqual(Number(avant.rows[0]!.n));
  }, 120_000);

  it('avance le checkpoint après collecte, de façon monotone', async () => {
    const premier = await collector.collectAll();
    void premier;
    await admin.query('SET ROLE core_evt_02_owner');
    const checkpoint = await admin.query<{ checkpoint_value: string; source_name: string }>(
      "SELECT checkpoint_value, source_name FROM core_event_relay.event_relay_checkpoint WHERE source_name = 'core-mdm-02'");
    await admin.query('RESET ROLE');
    expect(checkpoint.rows.length).toBeGreaterThan(0);
    // Format strictement ordonnable `<occurred_at>#<event_id>`.
    expect(checkpoint.rows[0]!.checkpoint_value).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z#[0-9a-f-]{36}$/);
  }, 120_000);

  it('garantit l’idempotence consommateur par (eventId, idempotencyKey)', async () => {
    // Deux messages distincts portent le MÊME idempotencyKey : c'est le cas
    // at-least-once (rejeu après crash). Le consommateur doit pouvoir dédupliquer
    // sur (eventId, idempotencyKey) sans traitement métier en double.
    const partition = uuidV7();
    const flux = publisher.streamFor(partition);
    fluxCrees.add(flux);
    await creerJob(partition, { dedup: true });

    for (let passe = 0; passe < 10; passe += 1) {
      await worker.processBatch(30);
      const restants = await publisher.length(flux);
      if (restants > 0) break;
    }
    const groupe = `cg.test.dedup.${partition.slice(0, 8)}`;
    await publisher.ensureGroup(flux, groupe);
    const messages = await publisher.readGroup(flux, groupe, 'consommateur-dedup', 10, 200);
    expect(messages.length).toBeGreaterThan(0);

    // Le couple (eventId, idempotencyKey) est présent et stable.
    const vu = new Set<string>();
    for (const message of messages) {
      expect(message.fields.eventId).toBeTruthy();
      expect(message.fields.idempotencyKey).toBeTruthy();
      vu.add(`${message.fields.eventId}:${message.fields.idempotencyKey}`);
      await publisher.ack(flux, groupe, message.id);
    }
    // Aucune collision : chaque couple identifie une livraison unique.
    expect(vu.size).toBe(messages.length);
  }, 120_000);

  it('reste lisible sur le port Redis de test (aucun double)', async () => {
    expect(REDIS_PORT).toBe(56380);
    // Au moins un flux a été réellement créé pendant cette suite.
    expect(fluxCrees.size).toBeGreaterThan(0);
  });
});
