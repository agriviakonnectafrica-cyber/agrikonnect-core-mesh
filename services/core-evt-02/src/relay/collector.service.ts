import { Inject, Injectable } from '@nestjs/common';
import { ExternalConfigService, uuidV7 } from '@agrikonnect/core-common';
import { OutboxConnector } from '../connector/outbox-connector';
import { OutboxSourceDefinition, ProducerOutboxRow } from '../domain/relay.types';
import { RelayRepository } from './relay.repository';

/**
 * Collecteur d'Outbox — transforme les PENDING producteurs en jobs de relais.
 *
 * PÉRIMÈTRE
 * ---------
 * Les sources sont déclarées dans `infra/config/outbox-sources.json` (trois
 * producteurs : CORE-MDM-01, CORE-MDM-02, CORE-EVT-01). Le connecteur dédié
 * n'a que `USAGE` + `SELECT` sur chacune.
 *
 * ATOMICITÉ ET REPRISE
 * --------------------
 * 1. Lecture du lot (`readPending`) ;
 * 2. `INSERT ... ON CONFLICT (delivery_key) DO NOTHING` pour chaque ligne ;
 * 3. avancement du checkpoint **après** ingestion réussie.
 *
 * Un crash entre 2 et 3 ne provoque aucun doublon : le `delivery_key`
 * (`sourceService:eventId`) est unique et l'insertion est idempotente. Rejouer
 * la collecte est donc sans effet de bord — c'est ce qui rend le checkpoint un
 * simple repère de progression et non un mécanisme de correction.
 *
 * Le checkpoint suit `(source_service, source_name, partition_key)` : il est
 * monotone (garde `checkpoint_value < EXCLUDED.checkpoint_value`) et n'utilise
 * que des valeurs `<occurred_at>#<event_id>` strictement ordonnables.
 */
@Injectable()
export class CollectorService {
  constructor(
    private readonly connector: OutboxConnector,
    private readonly repository: RelayRepository,
    private readonly config: ExternalConfigService
  ) {}

  /**
   * Cadence de collecte.
   *
   * `core.relay.collect_interval` est un paramètre **additif** du secret Vault,
   * hors des 81 clés du catalogue (qui n'en prévoit aucune pour la cadence).
   * Il est donc lu via `ExternalConfigService.getExternal` et non via `get`,
   * afin de ne pas altérer la validation stricte des 81 paramètres.
   */
  collectIntervalMs(): number {
    const raw = this.config.getExternal('core.relay.collect_interval');
    const match = /^PT(\d+)S$/i.exec(raw.trim());
    if (!match) throw new Error(`Cadence de collecte externe non interprétable : ${raw}`);
    return Number(match[1]) * 1000;
  }

  batchSize(): number {
    return this.config.getInt('core.relay.max_in_flight_per_worker');
  }

  /** Destination contractuelle d'un événement : son propre producteur par défaut. */
  private destinationFor(source: OutboxSourceDefinition, row: ProducerOutboxRow): string {
    // Le catalogue ne porte pas de destination explicite : le routage retenu est
    // « vers le domaine du producteur ». La destination reste surchargeable par
    // source (champ destinationService du contrat d'accès).
    void row;
    return source.destinationService;
  }

  private eventCodeOf(row: ProducerOutboxRow): string {
    // `event_code` = type d'événement sans suffixe de version (`identifier.mapping.created`).
    return row.event_type.replace(/\.v\d+$/, '');
  }

  private deliveryKeyOf(source: OutboxSourceDefinition, row: ProducerOutboxRow): string {
    return `${source.sourceService}:${row.id}`;
  }

  private checkpointValueOf(row: ProducerOutboxRow): string {
    return `${new Date(row.occurrence_time).toISOString()}#${row.id}`;
  }

  /** Collecte une source. Retourne le nombre de jobs créés et de lignes examinées. */
  async collectSource(source: OutboxSourceDefinition, limit?: number): Promise<{
    source: string;
    read: number;
    ingested: number;
    duplicates: number;
  }> {
    const batch = limit ?? this.batchSize();
    const rows = await this.connector.readPending(source, batch);
    if (rows.length === 0) return { source: source.sourceName, read: 0, ingested: 0, duplicates: 0 };

    let ingested = 0;
    let duplicates = 0;
    let lastRow: ProducerOutboxRow | null = null;
    const alreadyRelayed: string[] = [];

    for (const row of rows) {
      const deliveryKey = this.deliveryKeyOf(source, row);
      const created = await this.repository.ingestJob({
        id: uuidV7(),
        eventId: row.id,
        eventCode: this.eventCodeOf(row),
        schemaVersion: row.schema_version ?? '1.0.0',
        producerService: source.sourceService,
        destinationService: this.destinationFor(source, row),
        deliveryKey,
        idempotencyKey: row.idempotency_key,
        payload: row.payload,
        payloadReference: row.payload_reference,
        routingContext: {
          aggregateType: row.aggregate_type,
          aggregateId: row.aggregate_id,
          eventVersion: row.event_version
        },
        correlationId: row.correlation_id,
        occurredAt: new Date(row.occurrence_time),
        availableAt: new Date(row.available_at),
        eventType: row.event_type,
        partitionKey: row.partition_key ?? row.aggregate_id,
        dataClassification: row.data_classification ?? 'INTERNE',
        causationId: row.causation_id,
        producerInstance: row.producer_instance
      });
      if (created) ingested += 1;
      else {
        duplicates += 1;
        // Ligne déjà transformée en job : sa publication est acquise côté
        // relais. Elle doit donc être marquée en source pour sortir de la
        // boucle de relecture (et non rester PENDING ad vitam).
        if (await this.repository.existsByDeliveryKey(deliveryKey)) alreadyRelayed.push(row.id);
      }
      lastRow = row;
    }

    if (alreadyRelayed.length > 0) {
      await this.connector.markPublished(source, alreadyRelayed);
    }

    if (lastRow) {
      await this.repository.upsertCheckpoint({
        id: uuidV7(),
        sourceService: source.sourceService,
        sourceName: source.sourceName,
        partitionKey: '',
        checkpointValue: this.checkpointValueOf(lastRow),
        checkpointAt: new Date(lastRow.occurrence_time),
        advanceOnly: true
      });
    }

    return { source: source.sourceName, read: rows.length, ingested, duplicates };
  }

  /** Collecte toutes les sources déclarées. */
  async collectAll(limit?: number): Promise<Array<{ source: string; read: number; ingested: number; duplicates: number }>> {
    const results = [];
    for (const source of this.connector.listSources()) {
      results.push(await this.collectSource(source, limit));
    }
    return results;
  }

  /** Volumétrie en attente par source — supervision. */
  async pendingBySource(): Promise<Array<{ source: string; pending: number }>> {
    const results: Array<{ source: string; pending: number }> = [];
    for (const source of this.connector.listSources()) {
      results.push({ source: source.sourceName, pending: await this.connector.countPending(source) });
    }
    return results;
  }
}
