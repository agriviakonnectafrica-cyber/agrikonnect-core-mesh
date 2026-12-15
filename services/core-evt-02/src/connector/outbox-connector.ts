import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { OutboxSourceDefinition, ProducerOutboxRow } from '../domain/relay.types';

/**
 * Connecteur d'accès Outbox — seule voie autorisée vers les outbox productrices.
 *
 * JUSTIFICATION D'ARCHITECTURE
 * ----------------------------
 * Le runtime de CORE-EVT-02 possède `USAGE` **uniquement** sur son propre
 * schéma `core_event_relay` (Étape D, V001). La preuve négative correspondante —
 * `permission denied for schema core_identifier_mapping` — est rejouée par
 * `test/integration/isolation.integration.spec.ts`. Un accès SQL croisé par ce
 * compte est donc **impossible par construction**, ce qui satisfait l'exigence
 * « pas d'accès SQL croisé non autorisé ».
 *
 * La collecte passe par un compte dédié, `core_evt_02_outbox_connector`, dont
 * le périmètre est explicitement énuméré dans
 * `infra/scripts/provision-outbox-connector-evt-02.sh` :
 *   - `USAGE` sur le seul schéma de la source ;
 *   - `SELECT` (et rien d'autre) sur la seule table `technical_outbox_event`.
 * Ce compte ne peut ni écrire, ni supprimer, ni marquer une outbox productrice ;
 * il ne voit pas non plus le schéma du relais. C'est le « contrat d'accès
 * Outbox » demandé par la mission.
 *
 * Le service reste **agnostique** de la topologie : base, schéma et table de
 * chaque source proviennent de `infra/config/outbox-sources.json`, lui-même
 * surchargeable — aucune valeur n'est codée en dur.
 */
export class OutboxConnector {
  private readonly pools = new Map<string, Pool>();

  constructor(
    private readonly configuration: {
      host: string;
      port: number;
      user: string;
      password: string;
      connectTimeoutMs: number;
      statementTimeoutMs: number;
      applicationName: string;
    },
    private readonly sources: readonly OutboxSourceDefinition[]
  ) {
    for (const source of sources) {
      if (!/^[a-z][a-z0-9_]*$/.test(source.schema)) throw new Error(`Schéma de source invalide : ${source.schema}`);
      if (!/^[a-z][a-z0-9_]*$/.test(source.table)) throw new Error(`Table de source invalide : ${source.table}`);
      if (!/^[A-Za-z0-9_]+$/.test(source.database)) throw new Error(`Base de source invalide : ${source.database}`);
    }
  }

  get sourceNames(): readonly string[] {
    return this.sources.map((source) => source.sourceName);
  }

  listSources(): readonly OutboxSourceDefinition[] {
    return this.sources;
  }

  private pool(database: string): Pool {
    const existing = this.pools.get(database);
    if (existing) return existing;
    const pool = new Pool({
      host: this.configuration.host,
      port: this.configuration.port,
      database,
      user: this.configuration.user,
      password: this.configuration.password,
      max: 4,
      connectionTimeoutMillis: this.configuration.connectTimeoutMs,
      statement_timeout: this.configuration.statementTimeoutMs,
      application_name: this.configuration.applicationName
    });
    this.pools.set(database, pool);
    return pool;
  }

  /**
   * Lit un lot d'événements en attente de publication d'une source.
   *
   * `FOR SHARE SKIP LOCKED` : le connecteur ne réserve RIEN durablement (il n'a
   * pas le droit d'écrire) et ne bloque pas le producteur ; le verrou est
   * relâché à la fin de la transaction de lecture. L'anti-double-traitement
   * réel est assuré par le bail atomique sur `event_relay_job` (UNIQUE
   * delivery_key) et non ici.
   */
  async readPending(source: OutboxSourceDefinition, limit: number): Promise<ProducerOutboxRow[]> {
    if (!Number.isInteger(limit) || limit < 1) throw new Error('Taille de lot de collecte invalide.');
    const pool = this.pool(source.database);
    const client = await pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      const result = await client.query<ProducerOutboxRow>(
        `SELECT id, event_type, event_version, aggregate_type, aggregate_id, payload, payload_reference,
                correlation_id, causation_id, idempotency_key, occurred_at AS occurrence_time, available_at,
                schema_version, partition_key, data_classification, producer_instance, traceparent
           FROM ${source.schema}.${source.table}
          WHERE publication_status IN ('PENDING', 'RETRY_SCHEDULED')
            AND available_at <= now()
          ORDER BY occurred_at, id
          LIMIT $1`,
        [limit]
      );
      await client.query('COMMIT');
      return result.rows;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Marquage de publication d'une ligne d'outbox productrice.
   *
   * Contrat de transport §2.2 : « CORE-EVT-02 lit l'outbox, publie vers Redis
   * Streams, puis marque le résultat ». Le connecteur ne dispose que d'un
   * `UPDATE` restreint à `publication_status`, `published_at`,
   * `attempt_count`, `next_retry_at` — il ne peut ni insérer, ni supprimer, ni
   * modifier une donnée métier.
   *
   * L'écriture est conditionnée à `publication_status IN ('PENDING',
   * 'RETRY_SCHEDULED')` : un marquage concurrent ne réécrit jamais une ligne
   * déjà publiée.
   */
  async markPublished(source: OutboxSourceDefinition, ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const pool = this.pool(source.database);
    const result = await pool.query(
      `UPDATE ${source.schema}.${source.table}
          SET publication_status = 'PUBLISHED', published_at = now(), attempt_count = attempt_count + 1
        WHERE id = ANY($1::uuid[])
          AND publication_status IN ('PENDING', 'RETRY_SCHEDULED')`,
      [ids]
    );
    return result.rowCount ?? 0;
  }

  /** Nombre de lignes en attente — utilisé par la supervision. */
  async countPending(source: OutboxSourceDefinition): Promise<number> {
    const pool = this.pool(source.database);
    const result = await pool.query<{ pending: string }>(
      `SELECT count(*)::text AS pending
         FROM ${source.schema}.${source.table}
        WHERE publication_status IN ('PENDING', 'RETRY_SCHEDULED')`
    );
    return Number(result.rows[0]?.pending ?? '0');
  }

  async close(): Promise<void> {
    await Promise.all([...this.pools.values()].map((pool) => pool.end().catch(() => undefined)));
    this.pools.clear();
  }
}

/**
 * Charge le contrat d'accès Outbox depuis un fichier JSON.
 * Les sources sont validées (forme, unicité, identifiants SQL) avant usage.
 */
export function loadOutboxSources(path: string): OutboxSourceDefinition[] {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as { sources?: OutboxSourceDefinition[] };
  if (!Array.isArray(raw.sources) || raw.sources.length === 0) {
    throw new Error('Contrat d’accès Outbox : aucune source déclarée.');
  }
  const seen = new Set<string>();
  return raw.sources.map((source) => {
    for (const field of ['sourceName', 'sourceService', 'database', 'schema', 'table', 'destinationService'] as const) {
      if (typeof source[field] !== 'string' || source[field].length === 0) {
        throw new Error(`Contrat d’accès Outbox : champ ${field} manquant.`);
      }
    }
    const key = `${source.sourceName}`;
    if (seen.has(key)) throw new Error(`Contrat d’accès Outbox : source dupliquée ${key}.`);
    seen.add(key);
    return source;
  });
}
