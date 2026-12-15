import { Pool } from 'pg';
import { uuidV7 } from '@agrikonnect/core-common';
import { RelayRepository } from '../../src/relay/relay.repository';
import { dbPassword } from '../helpers/test-runtime';

/**
 * BAIL ATOMIQUE — deux workers concurrents ne peuvent jamais obtenir le même job.
 *
 * Ce test s'exécute contre le PostgreSQL RÉEL (schéma `core_event_relay`) :
 * aucun double. Il exerce directement `claimBatch`, la requête
 * `UPDATE ... FOR UPDATE SKIP LOCKED` qui porte la garantie anti-double
 * traitement.
 *
 * Le scénario reproduit exactement la condition critique du lot : deux
 * instances d'un relais relancent simultanément la réclamation sur un stock
 * commun ; sans sérialisation correcte, un même job serait publié deux fois.
 */
const JOB_COUNT = 40;

describe('Bail atomique — concurrence réelle sur PostgreSQL', () => {
  let pool: Pool;
  let repository: RelayRepository;
  let created: string[] = [];

  const fakeDatabase = (p: Pool) => {
    const service = {
      schema: 'core_event_relay',
      query: (text: string, values?: unknown[]) => p.query(text, values as never),
      transaction: async <T>(work: (client: never) => Promise<T>): Promise<T> => {
        const client = await p.connect();
        try {
          await client.query('BEGIN');
          const result = await work(client as never);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw error;
        } finally {
          client.release();
        }
      },
      transactionQuery: async (client: { query: (t: string, v?: unknown[]) => Promise<unknown> }, text: string, values?: unknown[]) =>
        client.query(text, values) as never
    };
    return service as never;
  };

  /** Suppression par le compte migrator — privilège volontairement refusé au runtime. */
  async function resetTables(): Promise<void> {
    const admin = new Pool({
      host: '127.0.0.1', port: 55433, database: 'AGRIKONNECT_DB_02',
      user: 'core_evt_02_migrator', password: dbPassword('migrator'), max: 2
    });
    try {
      // `event_delivery_attempt` est append-only (trigger V001) : la suppression
      // n'est possible qu'en désactivant le trigger, opération réservée au
      // propriétaire du schéma.
      await admin.query('SET ROLE core_evt_02_owner');
      await admin.query('ALTER TABLE core_event_relay.event_delivery_attempt DISABLE TRIGGER trg_event_delivery_attempt_append_only');
      await admin.query('DELETE FROM core_event_relay.event_delivery_attempt');
      await admin.query('DELETE FROM core_event_relay.event_relay_job');
      await admin.query('ALTER TABLE core_event_relay.event_delivery_attempt ENABLE TRIGGER trg_event_delivery_attempt_append_only');
      await admin.query('RESET ROLE');
    } finally {
      await admin.end();
    }
  }

  beforeAll(async () => {
    pool = new Pool({
      host: '127.0.0.1', port: 55433, database: 'AGRIKONNECT_DB_02',
      user: 'core_evt_02_runtime', password: dbPassword('runtime'), max: 8
    });
    const eventsFactices = {
      deliveryOutcome: async () => undefined,
      checkpointUpdated: async () => undefined
    } as never;
    repository = new RelayRepository(fakeDatabase(pool), eventsFactices);
  });

  beforeEach(async () => {
    await resetTables();
    created = [];
    for (let index = 0; index < JOB_COUNT; index += 1) {
      const id = uuidV7();
      created.push(id);
      await pool.query(
        `INSERT INTO core_event_relay.event_relay_job
           (id, event_id, event_code, schema_version, producer_service, destination_service, delivery_key,
            idempotency_key, event_payload, payload_reference, routing_context, delivery_status, correlation_id,
            occurred_at, available_at, created_at, delivered_at, event_type, partition_key, data_classification,
            causation_id, producer_instance)
         VALUES ($1,$2::uuid,'identifier.mapping.created','1.0.0','CORE-MDM-02','CORE-MDM-02',$3,$4,
                 '{"k":"v"}'::jsonb,NULL,NULL,'PENDING',$5::uuid,now(),now(),now(),NULL,
                 'identifier.mapping.created.v1',$6::text,'CONFIDENTIEL',NULL,'test')`,
        [id, uuidV7(), `CORE-MDM-02:${id}`, `idem-${index}`, uuidV7(), uuidV7()]
      );
    }
  });

  afterAll(async () => {
    await pool.end();
    await resetTables();
  });

  it('refuse au runtime toute suppression sur les tables du relais (isolation)', async () => {
    await expect(pool.query('DELETE FROM core_event_relay.event_relay_job'))
      .rejects.toThrow(/permission denied/);
    await expect(pool.query('DELETE FROM core_event_relay.event_delivery_attempt'))
      .rejects.toThrow(/permission denied/);
  });

  it('rend les tentatives append-only (trigger V001 actif)', async () => {
    const job = await repository.claimBatch({ workerId: 'worker-append', leaseMs: 60_000, limit: 1 });
    const jobId = job[0]!.id;
    await pool.query(
      `INSERT INTO core_event_relay.event_delivery_attempt
         (id, relay_job_id, attempt_number, attempt_status, started_at, completed_at)
       VALUES ($1,$2,1,'DELIVERED',now(),now())`,
      [uuidV7(), jobId]
    );
    // Double barrière, toutes deux constatées sur le service RÉEL :
    //   1. le runtime n'a même pas le privilège UPDATE sur cette table ;
    await expect(pool.query(
      `UPDATE core_event_relay.event_delivery_attempt SET attempt_status='CANCELLED' WHERE relay_job_id=$1`,
      [jobId]
    )).rejects.toThrow(/permission denied/);

    //   2. même le propriétaire du schéma est bloqué par le trigger append-only.
    const admin = new Pool({
      host: '127.0.0.1', port: 55433, database: 'AGRIKONNECT_DB_02',
      user: 'core_evt_02_migrator', password: dbPassword('migrator'), max: 2
    });
    try {
      await admin.query('SET ROLE core_evt_02_owner');
      await expect(admin.query(
        `UPDATE core_event_relay.event_delivery_attempt SET attempt_status='CANCELLED' WHERE relay_job_id=$1`,
        [jobId]
      )).rejects.toThrow(/append-only/);
    } finally {
      await admin.end();
    }
  });

  it('attribue des lots DISJOINTS à deux workers lancés simultanément', async () => {
    const [lotA, lotB] = await Promise.all([
      repository.claimBatch({ workerId: 'worker-A', leaseMs: 60_000, limit: 25 }),
      repository.claimBatch({ workerId: 'worker-B', leaseMs: 60_000, limit: 25 })
    ]);

    const idsA = lotA.map((job) => job.id);
    const idsB = lotB.map((job) => job.id);

    // Aucun job réclamé deux fois.
    expect(idsA.filter((id) => idsB.includes(id))).toHaveLength(0);
    // Aucun job ne reste en PENDING : l'union couvre les 40 (25 + 15).
    expect(new Set([...idsA, ...idsB]).size).toBe(JOB_COUNT);
    expect(lotA.length + lotB.length).toBe(JOB_COUNT);
  });

  it('passe les jobs réclamés en PROCESSING et repousse le bail', async () => {
    const lot = await repository.claimBatch({ workerId: 'worker-C', leaseMs: 60_000, limit: 10 });
    expect(lot).toHaveLength(10);
    const statuts = await pool.query<{ delivery_status: string; futur: boolean }>(
      `SELECT delivery_status, available_at > now() + interval '30 seconds' AS futur
         FROM core_event_relay.event_relay_job WHERE id = ANY($1::uuid[])`,
      [lot.map((job) => job.id)]
    );
    expect(statuts.rows.every((row) => row.delivery_status === 'PROCESSING')).toBe(true);
    expect(statuts.rows.every((row) => row.futur)).toBe(true);
  });

  it('ne redistribue pas un job dont le bail court encore', async () => {
    const premier = await repository.claimBatch({ workerId: 'worker-D', leaseMs: 60_000, limit: 5 });
    const second = await repository.claimBatch({ workerId: 'worker-E', leaseMs: 60_000, limit: 100 });
    const chevauchement = premier.filter((job) => second.some((autre) => autre.id === job.id));
    expect(chevauchement).toHaveLength(0);
    expect(second).toHaveLength(JOB_COUNT - 5);
  });

  it('rend un job éligible après expiration RÉELLE du bail (reprise sans opérateur)', async () => {
    // Univers clos : un seul job PENDING, pour observer le mécanisme exact sans
    // que d'autres jobs ne s'intercalent dans le tri `available_at`.
    await resetTables();
    const seul = uuidV7();
    await pool.query(
      `INSERT INTO core_event_relay.event_relay_job
         (id, event_id, event_code, schema_version, producer_service, destination_service, delivery_key,
          idempotency_key, event_payload, payload_reference, routing_context, delivery_status, correlation_id,
          occurred_at, available_at, created_at, delivered_at, event_type, partition_key, data_classification,
          causation_id, producer_instance)
       VALUES ($1,$2::uuid,'identifier.mapping.created','1.0.0','CORE-MDM-02','CORE-MDM-02',$3,'idem-lease',
               '{"k":"v"}'::jsonb,NULL,NULL,'PENDING',$4::uuid,now(),now(),now(),NULL,
               'identifier.mapping.created.v1',$5::text,'CONFIDENTIEL',NULL,'test')`,
      [seul, uuidV7(), `CORE-MDM-02:${seul}`, uuidV7(), uuidV7()]
    );

    // Bail d'une demi-seconde : on attend son expiration effective plutôt que
    // de réécrire la colonne, ce qui ne prouverait rien du mécanisme.
    const premier = await repository.claimBatch({ workerId: 'worker-F', leaseMs: 500, limit: 1 });
    expect(premier.map((job) => job.id)).toEqual([seul]);

    // Trop tôt : le bail court encore, le job n'est pas redistribué.
    const tropTot = await repository.claimBatch({ workerId: 'worker-G', leaseMs: 60_000, limit: 10 });
    expect(tropTot).toHaveLength(0);

    // Après expiration, le worker suivant récupère EXACTEMENT ce job :
    // c'est la reprise automatique après crash d'un worker. Le bail vaut 500 ms
    // et le worker avait déjà ~80 ms d'avance : on attend 1,5 s pour être
    // franchement au-delà de l'échéance (le mécanisme, lui, est exact).
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const apres = await repository.claimBatch({ workerId: 'worker-H', leaseMs: 60_000, limit: 10 });
    // Diagnostic : état réel du job au moment de la seconde réclamation.
    const etat = await pool.query<{ delivery_status: string; dans: number }>(
      `SELECT delivery_status, EXTRACT(EPOCH FROM (available_at - now()))::float8 AS dans
         FROM core_event_relay.event_relay_job WHERE id = $1`, [seul]);
    expect(apres.map((job) => job.id)).toEqual([seul]);
    expect(etat.rows[0]?.delivery_status).toBe('PROCESSING');
    expect(Number(etat.rows[0]?.dans)).toBeGreaterThan(30);
  });

  it('ne réclame jamais un job terminal', async () => {
    await pool.query(
      `UPDATE core_event_relay.event_relay_job SET delivery_status = 'DELIVERED', delivered_at = now()
        WHERE id = ANY($1::uuid[])`,
      [created.slice(0, 10)]
    );
    const lot = await repository.claimBatch({ workerId: 'worker-H', leaseMs: 60_000, limit: 100 });
    expect(lot).toHaveLength(JOB_COUNT - 10);
    expect(lot.some((job) => created.slice(0, 10).includes(job.id))).toBe(false);
  });

  it('sérialise huit workers concurrents sans aucun doublon', async () => {
    const lots = await Promise.all(
      Array.from({ length: 8 }, (_valeur, index) =>
        repository.claimBatch({ workerId: `worker-${index}`, leaseMs: 60_000, limit: 10 }))
    );
    const tous = lots.flat().map((job) => job.id);
    expect(tous.length).toBe(JOB_COUNT);
    expect(new Set(tous).size).toBe(JOB_COUNT);
  });
});
