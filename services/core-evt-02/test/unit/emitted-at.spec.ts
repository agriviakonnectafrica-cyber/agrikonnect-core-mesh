import { StreamPublisher } from '../../src/relay/stream-publisher';
import { RelayJobRow } from '../../src/domain/relay.types';

/**
 * Réserve `emittedAt` (Lots 2-4) — instant d'émission à source unique.
 *
 * Le contrat d'enveloppe (CORE-EVENT-CONTRACTS-001, ENVELOPE-AND-TRANSPORT §
 * champs obligatoires) exige `occurredAt` ET `emittedAt`. Le relais calcule
 * `emittedAt` UNE seule fois, le publie dans l'enveloppe et le renvoie : le
 * worker le persiste dans `event_relay_job.delivered_at`. Ces tests prouvent
 * que l'enveloppe et la valeur renvoyée sont le MÊME instant.
 */
function job(): RelayJobRow {
  return {
    id: '01a260b7-0000-7000-8000-0000000000a1',
    event_id: '01a260b7-0000-7000-8000-0000000000a2',
    event_code: 'event.definition.created',
    schema_version: '1.0.0',
    producer_service: 'CORE-EVT-01',
    destination_service: 'CORE-EVT-01',
    delivery_key: 'CORE-EVT-01:01a260b7-0000-7000-8000-0000000000a2',
    idempotency_key: 'idem-emitted-1',
    event_payload: { kind: 'PETIT' },
    payload_reference: null,
    routing_context: null,
    delivery_status: 'PROCESSING',
    correlation_id: '01a260b7-0000-7000-8000-0000000000a3',
    occurred_at: new Date('2026-12-10T10:00:00.000Z'),
    available_at: new Date('2026-12-10T10:00:00.000Z'),
    created_at: new Date('2026-12-10T10:00:00.000Z'),
    delivered_at: null,
    event_type: 'event.definition.created.v1',
    partition_key: '01a260b7-0000-7000-8000-0000000000a2',
    data_classification: 'INTERNE',
    causation_id: null,
    producer_instance: 'CORE-EVT-01-1'
  };
}

/** Publieur réel avec un flux Redis enregistreur (seul le transport est observé). */
function publieur(): { publisher: StreamPublisher; envois: Array<Record<string, string>> } {
  const envois: Array<Record<string, string>> = [];
  const streams = {
    xadd: async (_stream: string, fields: Record<string, string>) => {
      envois.push(fields);
      return '1-0';
    }
  };
  const config = {
    getInt: (cle: string) => (cle === 'core.event.inline_payload_max_bytes' ? 262_144 : 5_242_880)
  };
  return { publisher: new StreamPublisher(streams as never, config as never), envois };
}

describe('emittedAt — instant d’émission à source unique', () => {
  it('publie occurredAt ET emittedAt, tous deux obligatoires dans l’enveloppe', async () => {
    const { publisher, envois } = publieur();
    await publisher.publish(job());
    expect(envois[0]!.occurredAt).toBe('2026-12-10T10:00:00.000Z');
    expect(envois[0]!.emittedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('renvoie exactement l’instant publié (persisté ensuite en delivered_at)', async () => {
    const { publisher, envois } = publieur();
    const resultat = await publisher.publish(job());
    expect(resultat.emittedAt).toBeInstanceOf(Date);
    expect(resultat.emittedAt.toISOString()).toBe(envois[0]!.emittedAt);
  });

  it('émet après l’occurrence (emittedAt ≥ occurredAt)', async () => {
    const { publisher, envois } = publieur();
    await publisher.publish(job());
    expect(Date.parse(envois[0]!.emittedAt!)).toBeGreaterThanOrEqual(Date.parse(envois[0]!.occurredAt!));
  });
});
