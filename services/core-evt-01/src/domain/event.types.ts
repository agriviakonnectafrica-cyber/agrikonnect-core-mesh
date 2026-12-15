/**
 * CORE-EVT-01 — catalogue de valeurs fermées du registre d'événements.
 *
 * Les catalogues de statuts sont IMPOSÉS par les contraintes CHECK des
 * migrations Étape D (`ck_event_*_status`) : ils ne sont pas paramétrables.
 * Le format d'événement `domain.entity.action.v1` et le versionnement SemVer
 * sont les arbitrages RES-15 (JSON Schema 2020-12, SemVer, BACKWARD) approuvés
 * dans le verdict architecte du Lot 3.
 */

export const EVENT_STATUSES = ['DRAFT', 'VALIDATED', 'PUBLISHED', 'DEPRECATED', 'RETIRED'] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

/** Cycle de vie : DRAFT → VALIDATED → PUBLISHED → DEPRECATED → RETIRED. */
export const EVENT_TRANSITIONS: Readonly<Record<EventStatus, readonly EventStatus[]>> = Object.freeze({
  DRAFT: ['VALIDATED'],
  VALIDATED: ['PUBLISHED'],
  PUBLISHED: ['DEPRECATED'],
  DEPRECATED: ['RETIRED'],
  RETIRED: []
});

/** Statuts pour lesquels le contenu du schéma est IMMUABLE (trigger Étape D). */
export const IMMUTABLE_STATUSES: readonly EventStatus[] = Object.freeze(['PUBLISHED', 'DEPRECATED', 'RETIRED']);

export const REGISTRATION_STATUSES = ['ACTIVE', 'REVOKED'] as const;
export type RegistrationStatus = (typeof REGISTRATION_STATUSES)[number];

export const SUBSCRIPTION_MODES = ['PUSH', 'PULL', 'STREAM'] as const;
export type SubscriptionMode = (typeof SUBSCRIPTION_MODES)[number];

/** Modes de compatibilité RES-15 ; `BACKWARD` est celui appliqué par défaut. */
export const COMPATIBILITY_MODES = ['BACKWARD', 'FORWARD', 'FULL', 'NONE'] as const;
export type CompatibilityMode = (typeof COMPATIBILITY_MODES)[number];

/** Formats de schéma acceptés par le registre. */
export const SCHEMA_FORMATS = ['JSON_SCHEMA_2020_12'] as const;
export type SchemaFormat = (typeof SCHEMA_FORMATS)[number];

/** Services producteurs connus du maillage (catalogue Phase 4). */
export const KNOWN_SERVICES = [
  'CORE-EVT-01', 'CORE-EVT-02', 'CORE-INT-01', 'CORE-MDM-01', 'CORE-MDM-02',
  'CORE-OBS-01', 'CORE-PAY-01', 'CORE-PAY-02'
] as const;

// ------------------------------------------------------------------- lignes SQL

export interface EventDefinitionRow {
  id: string;
  event_code: string;
  event_name: string;
  description: string | null;
  owning_service: string;
  status: EventStatus;
  created_at: string;
  updated_at: string;
}

export interface EventSchemaVersionRow {
  id: string;
  event_definition_id: string;
  version: string;
  schema_format: string;
  schema_definition: Record<string, unknown>;
  is_active: boolean;
  version_status: EventStatus;
  published_at: string | null;
  created_at: string;
  /** Colonnes de paternité (ajout PROPOSED nécessaire à la SoD D06/D07). */
  created_by?: string | null;
  validated_by?: string | null;
  published_by?: string | null;
  compatibility_mode?: CompatibilityMode | null;
}

export interface EventProducerRegistrationRow {
  id: string;
  event_definition_id: string;
  producer_service: string;
  status: RegistrationStatus;
  registered_at: string;
  revoked_at: string | null;
}

export interface EventConsumerRegistrationRow {
  id: string;
  event_definition_id: string;
  consumer_service: string;
  subscription_mode: string;
  status: RegistrationStatus;
  registered_at: string;
  revoked_at: string | null;
}

// ------------------------------------------------------- projections OpenAPI

export interface EventDefinitionResponse {
  id: string;
  eventCode: string;
  eventName: string;
  description: string | null;
  owningService: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface EventSchemaVersionResponse {
  id: string;
  eventDefinitionId: string;
  version: string;
  schemaFormat: string;
  schemaDefinition: Record<string, unknown>;
  isActive: boolean;
  versionStatus: string;
  publishedAt: string | null;
  createdAt: string;
}

export interface EventProducerRegistrationResponse {
  id: string;
  eventDefinitionId: string;
  producerService: string;
  status: string;
  registeredAt: string;
  revokedAt?: string | null;
}

export interface EventConsumerRegistrationResponse {
  id: string;
  eventDefinitionId: string;
  consumerService: string;
  subscriptionMode: string;
  status: string;
  registeredAt: string;
  revokedAt?: string | null;
}

export function toEventDefinitionResponse(row: EventDefinitionRow): EventDefinitionResponse {
  return {
    id: row.id,
    eventCode: row.event_code,
    eventName: row.event_name,
    description: row.description,
    owningService: row.owning_service,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function toSchemaVersionResponse(row: EventSchemaVersionRow): EventSchemaVersionResponse {
  return {
    id: row.id,
    eventDefinitionId: row.event_definition_id,
    version: row.version,
    schemaFormat: row.schema_format,
    schemaDefinition: row.schema_definition,
    isActive: row.is_active,
    versionStatus: row.version_status,
    publishedAt: row.published_at,
    createdAt: row.created_at
  };
}

export function toProducerResponse(row: EventProducerRegistrationRow): EventProducerRegistrationResponse {
  return {
    id: row.id,
    eventDefinitionId: row.event_definition_id,
    producerService: row.producer_service,
    status: row.status,
    registeredAt: row.registered_at,
    revokedAt: row.revoked_at
  };
}

export function toConsumerResponse(row: EventConsumerRegistrationRow): EventConsumerRegistrationResponse {
  return {
    id: row.id,
    eventDefinitionId: row.event_definition_id,
    consumerService: row.consumer_service,
    subscriptionMode: row.subscription_mode,
    status: row.status,
    registeredAt: row.registered_at,
    revokedAt: row.revoked_at
  };
}
