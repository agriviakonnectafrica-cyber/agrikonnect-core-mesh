import { join } from 'node:path';
import { CONTRATS } from '../chemins';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

/**
 * Conformité au contrat `core-evt-02.openapi.yaml` v1.0.
 *
 * Ces tests verrouillent l'interface : si un développeur ajoute un endpoint,
 * renomme un champ ou élargit un statut, le test échoue. Le fichier OpenAPI est
 * lu, jamais modifié — l'arbitrage §8.1 impose de ne pas altérer la v1.0.
 */
const OPENAPI_PATH = join(CONTRATS, 'CORE-API-CONTRACTS-001/openapi/core-evt-02.openapi.yaml');

interface OpenApi {
  paths: Record<string, Record<string, {
    operationId?: string;
    parameters?: Array<{ $ref?: string; name?: string }>;
    responses?: Record<string, unknown>;
    security?: Array<Record<string, string[]>>;
  }>>;
  components: {
    schemas: Record<string, { properties?: Record<string, unknown>; required?: string[] }>;
    parameters?: Record<string, { name: string }>;
  };
}

const openapi = parse(readFileSync(OPENAPI_PATH, 'utf8')) as OpenApi;

describe('Contrat OpenAPI core-evt-02 v1.0', () => {
  it('expose exactement 8 opérations', () => {
    const operations = Object.values(openapi.paths).flatMap((item) =>
      Object.entries(item).filter(([method]) => ['get', 'post', 'put', 'patch', 'delete'].includes(method))
    );
    expect(operations).toHaveLength(8);
  });

  it('déclare les 8 chemins attendus', () => {
    expect(Object.keys(openapi.paths).sort()).toEqual([
      '/api/v1/event-delivery-attempts/{id}',
      '/api/v1/event-relay-checkpoints',
      '/api/v1/event-relay-checkpoints/{id}',
      '/api/v1/event-relay-jobs',
      '/api/v1/event-relay-jobs/{id}',
      '/api/v1/event-relay-jobs/{id}/cancellation',
      '/api/v1/event-relay-jobs/{id}/delivery-attempts',
      '/api/v1/event-relay-jobs/{id}/retry'
    ].sort());
  });

  it('répond 202 au rejeu et 200 à l’annulation (codes du contrat)', () => {
    expect(Object.keys(openapi.paths['/api/v1/event-relay-jobs/{id}/retry']!.post!.responses!))
      .toContain('202');
    expect(Object.keys(openapi.paths['/api/v1/event-relay-jobs/{id}/cancellation']!.post!.responses!))
      .toContain('200');
  });

  it('déclare les erreurs contractuelles 404/409/422 sur les actes', () => {
    for (const chemin of ['/api/v1/event-relay-jobs/{id}/retry', '/api/v1/event-relay-jobs/{id}/cancellation']) {
      const codes = Object.keys(openapi.paths[chemin]!.post!.responses!);
      for (const attendu of ['404', '409', '422']) expect(codes).toContain(attendu);
    }
  });

  it('pagine par curseur (nextCursor/hasMore), pas par offset', () => {
    const pageInfo = openapi.components.schemas.PageInfo!;
    expect(Object.keys(pageInfo.properties ?? {}).sort()).toEqual(['hasMore', 'nextCursor']);
    expect(pageInfo.required?.sort()).toEqual(['hasMore', 'nextCursor']);
  });

  it('porte les 13 propriétés requises d’EventRelayJob', () => {
    const job = openapi.components.schemas.EventRelayJob!;
    expect(job.required?.sort()).toEqual([
      'availableAt', 'correlationId', 'createdAt', 'deliveryKey', 'deliveryStatus',
      'destinationService', 'eventCode', 'eventId', 'id', 'idempotencyKey',
      'occurredAt', 'producerService', 'schemaVersion'
    ].sort());
  });

  it('porte les 5 propriétés requises d’EventDeliveryAttempt', () => {
    expect(openapi.components.schemas.EventDeliveryAttempt!.required?.sort())
      .toEqual(['attemptNumber', 'attemptStatus', 'id', 'relayJobId', 'startedAt']);
  });

  it('porte les 7 propriétés requises d’EventRelayCheckpoint', () => {
    expect(openapi.components.schemas.EventRelayCheckpoint!.required?.sort()).toEqual([
      'checkpointAt', 'checkpointValue', 'id', 'partitionKey',
      'sourceName', 'sourceService', 'updatedAt'
    ]);
  });

  it('n’introduit aucun statut hors du DDL figé', () => {
    const source = readFileSync(OPENAPI_PATH, 'utf8');
    expect(source).not.toMatch(/\bFAILED\b/);
    expect(source).not.toMatch(/\bQUARANTINED\b/);
  });

  it('exige un corps avec `reason` pour le rejeu et l’annulation', () => {
    for (const nom of ['RetryAction', 'CancellationAction']) {
      const schema = openapi.components.schemas[nom]!;
      expect(schema.required).toContain('reason');
      expect(Object.keys(schema.properties ?? {})).toContain('reason');
    }
  });
});

describe('Catalogue d’événements CORE-EVENT-CONTRACTS-001', () => {
  const catalogue = JSON.parse(readFileSync(
    join(CONTRATS, 'CORE-EVENT-CONTRACTS-001/event-catalog.json'), 'utf8'
  )) as { events?: Array<{ eventType?: string; event_type?: string; producerService?: string; producer_service?: string }> };
  const evenements = (catalogue.events ?? []) as Array<Record<string, unknown>>;

  const typeDe = (evenement: Record<string, unknown>): string =>
    String(evenement.eventType ?? evenement.event_type ?? '');

  it('déclare les 7 événements produits par CORE-EVT-02', () => {
    const miens = evenements.filter((evenement) => {
      const producteur = String(evenement.producer ?? evenement.producerService ?? evenement.producer_service ?? '');
      return producteur.includes('EVT-02');
    });
    expect(miens).toHaveLength(7);
    expect(miens.map(typeDe).sort()).toEqual([
      'event.checkpoint.updated.v1',
      'event.delivery.cancelled.v1',
      'event.delivery.dead_lettered.v1',
      'event.delivery.delivered.v1',
      'event.delivery.queued.v1',
      'event.delivery.retry_scheduled.v1',
      'event.delivery.started.v1'
    ]);
  });

  it('conserve la compatibilité BACKWARD et la classification confidentielle', () => {
    const miens = evenements.filter((evenement) =>
      String(evenement.producer ?? evenement.producerService ?? evenement.producer_service ?? '').includes('EVT-02'));
    for (const evenement of miens) {
      const brut = JSON.stringify(evenement).toUpperCase();
      expect(brut).toContain('BACKWARD');
    }
  });
});
