/**
 * Types du domaine CORE-EVT-02 — Event Relay Service.
 *
 * Les énumérations reprennent **strictement** les CHECK du schéma figé
 * `core_event_relay` (Étape D, V001) : il n'existe PAS de statut `FAILED` ou
 * `QUARANTINED`. Toute valeur hors de ces ensembles est rejetée par PostgreSQL
 * (23514) et doit l'être en amont par le domaine.
 */

/** `event_relay_job.delivery_status` — CHECK ck_event_relay_job_delivery_status. */
export const DELIVERY_STATUSES = [
  'PENDING',
  'PROCESSING',
  'RETRY_SCHEDULED',
  'DELIVERED',
  'DEAD_LETTER',
  'CANCELLED'
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/** `event_delivery_attempt.attempt_status` — valeurs du catalogue d'événements. */
export const ATTEMPT_STATUSES = [
  'STARTED',
  'DELIVERED',
  'RETRY_SCHEDULED',
  'DEAD_LETTER',
  'CANCELLED'
] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

/** `technical_outbox_event.publication_status` — CHECK ck_technical_outbox_event_status. */
export const PUBLICATION_STATUSES = [
  'PENDING',
  'PROCESSING',
  'RETRY_SCHEDULED',
  'PUBLISHED',
  'DEAD_LETTER'
] as const;
export type PublicationStatus = (typeof PUBLICATION_STATUSES)[number];

export type DataClassification = 'PUBLIC' | 'INTERNE' | 'CONFIDENTIEL' | 'SECRET';

/** Ligne `core_event_relay.event_relay_job` telle que lue par le service. */
export interface RelayJobRow {
  id: string;
  event_id: string;
  event_code: string;
  schema_version: string;
  producer_service: string;
  destination_service: string;
  delivery_key: string;
  idempotency_key: string;
  event_payload: Record<string, unknown> | null;
  payload_reference: string | null;
  routing_context: Record<string, unknown> | null;
  delivery_status: DeliveryStatus;
  correlation_id: string;
  occurred_at: Date;
  available_at: Date;
  created_at: Date;
  delivered_at: Date | null;
  event_type: string | null;
  partition_key: string | null;
  data_classification: DataClassification | null;
  causation_id: string | null;
  producer_instance: string | null;
}

/** Ligne `core_event_relay.event_delivery_attempt`. */
export interface DeliveryAttemptRow {
  id: string;
  relay_job_id: string;
  attempt_number: number;
  attempt_status: AttemptStatus;
  response_code: string | null;
  error_code: string | null;
  error_message: string | null;
  started_at: Date;
  completed_at: Date | null;
  next_retry_at: Date | null;
}

/** Ligne `core_event_relay.event_relay_checkpoint`. */
export interface RelayCheckpointRow {
  id: string;
  source_service: string;
  source_name: string;
  partition_key: string;
  checkpoint_value: string;
  checkpoint_at: Date;
  updated_at: Date;
}

/**
 * Ligne d'outbox d'un producteur, telle que le connecteur la restitue.
 * Le connecteur ne transmet **que** les colonnes du contrat d'accès Outbox :
 * aucune donnée hors enveloppe ne franchit la frontière de schéma.
 */
export interface ProducerOutboxRow {
  id: string;
  event_type: string;
  event_version: number;
  aggregate_type: string;
  aggregate_id: string;
  payload: Record<string, unknown> | null;
  payload_reference: string | null;
  correlation_id: string;
  causation_id: string | null;
  idempotency_key: string;
  occurrence_time: Date;
  available_at: Date;
  schema_version: string | null;
  partition_key: string | null;
  data_classification: string | null;
  producer_instance: string | null;
  traceparent: string | null;
}

/**
 * Description d'une source d'Outbox autorisée. La liste est **entièrement
 * paramétrable** (base, schéma, table, source_service, source_name) : le
 * service ne connaît aucune valeur par défaut codée en dur.
 */
export interface OutboxSourceDefinition {
  /** Alias logique utilisé par les checkpoints (`source_name`). */
  sourceName: string;
  /** Code du service producteur (`source_service`). */
  sourceService: string;
  /** Base physique contenant l'outbox du producteur. */
  database: string;
  /** Schéma PostgreSQL hébergeant `technical_outbox_event`. */
  schema: string;
  /** Table d'outbox effective (nom paramétrable, pas d'accès croisé implicite). */
  table: string;
  /** DDL de destination attendu, pour contrôle de forme. */
  destinationService: string;
}
