import { PayloadModeError, PayloadTooLargeError, StreamPublisher } from '../../src/relay/stream-publisher';
import { RelayJobRow } from '../../src/domain/relay.types';

/**
 * Mode hybride RES-16 — inline JSONB vs `payload_reference`.
 *
 * Le seuil `core.event.inline_payload_max_bytes` (262 144 o) et le plafond
 * `core.event.object_payload_max_bytes` (5 242 880 o) sont lus depuis la
 * configuration externe à CHAQUE publication : aucune constante locale.
 */
const INLINE = 262_144;
const OBJECT = 5_242_880;

function job(overrides: Partial<RelayJobRow> = {}): RelayJobRow {
  return {
    id: '01a260b7-0000-7000-8000-000000000001',
    event_id: '01a260b7-0000-7000-8000-000000000002',
    event_code: 'identifier.mapping.created',
    schema_version: '1.0.0',
    producer_service: 'CORE-MDM-02',
    destination_service: 'CORE-MDM-02',
    delivery_key: 'CORE-MDM-02:01a260b7-0000-7000-8000-000000000002',
    idempotency_key: 'idem-1',
    event_payload: { kind: 'PETIT' },
    payload_reference: null,
    routing_context: null,
    delivery_status: 'PROCESSING',
    correlation_id: '01a260b7-0000-7000-8000-000000000003',
    occurred_at: new Date('2026-12-10T10:00:00.000Z'),
    available_at: new Date('2026-12-10T10:00:00.000Z'),
    created_at: new Date('2026-12-10T10:00:00.000Z'),
    delivered_at: null,
    event_type: 'identifier.mapping.created.v1',
    partition_key: '01a260b7-0000-7000-8000-000000000002',
    data_classification: 'CONFIDENTIEL',
    causation_id: null,
    producer_instance: 'CORE-MDM-02-1',
    ...overrides
  };
}

function makePublisher(inlineLimit = INLINE, objectLimit = OBJECT): {
  publisher: StreamPublisher; appels: Array<Record<string, string>>;
} {
  const appels: Array<Record<string, string>> = [];
  const streams = {
    xadd: async (_stream: string, fields: Record<string, string>) => {
      appels.push(fields);
      return `${Date.now()}-0`;
    },
    ensureGroup: async () => undefined,
    xreadgroup: async () => [],
    xack: async () => undefined,
    xlen: async () => appels.length
  };
  const config = {
    getInt: (key: string) => {
      if (key === 'core.event.inline_payload_max_bytes') return inlineLimit;
      if (key === 'core.event.object_payload_max_bytes') return objectLimit;
      throw new Error(`paramètre inattendu ${key}`);
    }
  };
  const publisher = new StreamPublisher(streams as never, config as never);
  return { publisher, appels };
}

describe('Mode hybride RES-16', () => {
  it('publie en INLINE une charge utile sous le seuil', async () => {
    const { publisher, appels } = makePublisher();
    const result = await publisher.publish(job());
    expect(result.mode).toBe('INLINE');
    expect(result.bytes).toBeLessThanOrEqual(INLINE);
    expect(appels[0]!.payload).toBeTruthy();
    expect(appels[0]!.payloadReference).toBeUndefined();
  });

  it('publie en REFERENCE un job déjà stocké en objet (mode décidé au stockage)', async () => {
    // Le mode est décidé par le producteur au moment du stockage : le DDL impose
    // l'exclusivité stricte (`ck_event_relay_job_payload_choice`). Le relais ne
    // déplace donc jamais une charge d'un mode à l'autre ; il publie le mode reçu.
    const { publisher, appels } = makePublisher();
    const result = await publisher.publish(job({
      event_payload: null,
      payload_reference: 'object://relay/2026/12/blob-1'
    }));
    expect(result.mode).toBe('REFERENCE');
    expect(appels[0]!.payloadReference).toBe('object://relay/2026/12/blob-1');
    expect(appels[0]!.payload).toBeUndefined();
  });

  it('respecte exactement la frontière du seuil pour une charge inline (≤ seuil accepté)', async () => {
    const { publisher } = makePublisher();
    const base = JSON.stringify({ blob: '' });
    const remplissage = INLINE - base.length;
    const pile = await publisher.publish(job({ event_payload: { blob: 'x'.repeat(remplissage) } }));
    expect(pile.bytes).toBe(INLINE);
    expect(pile.mode).toBe('INLINE');
  });

  it('refuse une charge inline même légèrement au-dessus du seuil (le producteur devait stocker en objet)', async () => {
    // Contrat CORE-EVENT-CATALOG-001 §4 : `payload` et `payloadReference` sont
    // mutuellement exclusifs. Une charge inline > seuil est donc une violation
    // de contrat imputable au producteur : elle part en DLQ, elle n'est pas
    // convertie silencieusement (ce qui exigerait un stockage objet côté relais,
    // hors de son périmètre).
    const { publisher } = makePublisher();
    const base = JSON.stringify({ blob: '' });
    const juste = { blob: 'x'.repeat(INLINE - base.length + 1) };
    await expect(publisher.publish(job({ event_payload: juste })))
      .rejects.toBeInstanceOf(PayloadModeError);
  });

  it('refuse une charge surfondue sans référence de stockage', async () => {
    const { publisher } = makePublisher();
    await expect(publisher.publish(job({
      event_payload: { blob: 'x'.repeat(300_000) },
      payload_reference: null
    }))).rejects.toBeInstanceOf(PayloadModeError);
  });

  it('refuse une référence au-delà du plafond objet (erreur définitive)', async () => {
    const { publisher } = makePublisher(INLINE, 100);
    await expect(publisher.publish(job({
      event_payload: null,
      payload_reference: `object://relay/${'y'.repeat(200)}`
    }))).rejects.toBeInstanceOf(PayloadTooLargeError);
  });

  it('refuse les deux modes simultanés ou aucun (exclusivité)', async () => {
    const { publisher } = makePublisher();
    await expect(publisher.publish(job({
      event_payload: { a: 1 }, payload_reference: 'object://relay/x'
    }))).rejects.toBeInstanceOf(PayloadModeError);
    await expect(publisher.publish(job({
      event_payload: null, payload_reference: null
    }))).rejects.toBeInstanceOf(PayloadModeError);
  });

  it('n’applique aucun seuil codé : un plafond externe plus bas fait refuser la charge', async () => {
    const { publisher } = makePublisher(10, OBJECT);
    await expect(publisher.publish(job({ event_payload: { blob: 'x'.repeat(50) } })))
      .rejects.toBeInstanceOf(PayloadModeError);
    // Le même job passe dès que le seuil externe le permet.
    const permissif = makePublisher(10_000, OBJECT).publisher;
    expect((await permissif.publish(job({ event_payload: { blob: 'x'.repeat(50) } }))).mode).toBe('INLINE');
  });

  it('dérive le flux de la partition (ordre local garanti par flux)', () => {
    const { publisher } = makePublisher();
    expect(publisher.streamFor('PART-1')).toBe('core-mesh.part-1.v1');
    expect(publisher.streamFor('01a260b7-0000-7000-8000-000000000002'))
      .toBe('core-mesh.01a260b7-0000-7000-8000-000000000002.v1');
    expect(() => publisher.streamFor('')).toThrow(PayloadModeError);
  });

  it('produit une enveloppe conforme au contrat de transport', async () => {
    const { publisher, appels } = makePublisher();
    await publisher.publish(job());
    const champs = Object.keys(appels[0]!);
    for (const requis of [
      'eventId', 'eventType', 'eventVersion', 'schemaVersion', 'occurredAt', 'emittedAt',
      'producerService', 'correlationId', 'idempotencyKey', 'partitionKey', 'dataClassification'
    ]) {
      expect(champs).toContain(requis);
    }
    // Exactement un des deux modes de charge utile.
    expect((appels[0]!.payload ? 1 : 0) + (appels[0]!.payloadReference ? 1 : 0)).toBe(1);
  });
});
