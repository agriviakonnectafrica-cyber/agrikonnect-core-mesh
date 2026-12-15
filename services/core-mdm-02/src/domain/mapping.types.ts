/**
 * Types métier CORE-MDM-02 — Identifier Mapping Service.
 *
 * Sources de vérité :
 *  - OpenAPI `core-mdm-02.openapi.yaml` (schémas Identifier*), statut PROPOSED ;
 *  - Décisions MDM-02-D01 … D15 approuvées (upload ARBITRAGES) ;
 *  - DDL physique Étape D (`infra/sql/mdm-02/V001–V004`, SHA vérifiés).
 *
 * Aucune valeur métier n'est codée en dur : les bornes et politiques sont
 * dérivées des 81 paramètres externes via `MappingPolicy`.
 */

export const NAMESPACE_STATUSES = ['ACTIVE', 'SUSPENDED', 'RETIRED'] as const;
export type NamespaceStatus = (typeof NAMESPACE_STATUSES)[number];

/**
 * Catalogue COMPLET des statuts de correspondance (MDM-02-D03…D09).
 * Sa présence ici (types) évite tout cycle d'import : la machine d'états
 * (`lifecycle/mapping-state.ts`) n'importe que des types + ces constantes.
 */
export const MAPPING_STATUSES = ['PENDING_VALIDATION', 'ACTIVE', 'SUSPENDED', 'REVOKED', 'MERGED', 'CONFLICT', 'REJECTED'] as const;
export type MappingStatus = (typeof MAPPING_STATUSES)[number];


export const MAPPING_METHODS = ['MANUAL', 'IMPORT', 'EXTERNAL_SYSTEM', 'MIGRATION'] as const;
export type MappingMethod = (typeof MAPPING_METHODS)[number];

export const IDENTIFIER_TYPES = ['UUID', 'LOCAL_TEMP_ID', 'EXTERNAL_CODE', 'PHONE', 'EMAIL', 'NATIONAL_ID', 'CUSTOM'] as const;
export type IdentifierType = (typeof IDENTIFIER_TYPES)[number];

export const VALIDATION_TYPES = ['IDENTITY_CHECK', 'SOURCE_VERIFICATION', 'TARGET_VERIFICATION', 'MANUAL_REVIEW', 'PERIODIC_REVIEW'] as const;
export type ValidationType = (typeof VALIDATION_TYPES)[number];

export const VALIDATION_STATUSES = ['PENDING', 'VALIDATED', 'REJECTED', 'EXPIRED'] as const;
export type ValidationStatus = (typeof VALIDATION_STATUSES)[number];

export const RESOLUTIONS = ['CONFIRMED', 'REJECTED', 'CONFLICT_RESOLVED'] as const;
export type Resolution = (typeof RESOLUTIONS)[number];

/** Types d'action d'historique append-only (MDM-02-D13). */
export const HISTORY_ACTIONS = [
  'CREATED', 'UPDATED', 'VALIDATED', 'REJECTED', 'CONFLICT_DETECTED', 'RESOLVED',
  'SUSPENDED', 'REACTIVATED', 'REVOKED', 'MERGED'
] as const;
export type HistoryAction = (typeof HISTORY_ACTIONS)[number];

export interface IdentifierNamespaceRow {
  id: string;
  namespace_code: string;
  namespace_name: string;
  system_owner: string;
  identifier_type: string;
  status: string;
  created_at: string;
}

export interface IdentifierMappingRow {
  id: string;
  source_namespace_id: string;
  target_namespace_id: string;
  source_identifier: string;
  target_identifier: string;
  mapping_status: string;
  mapping_method: string;
  confidence_score: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface IdentifierMappingHistoryRow {
  id: string;
  mapping_id: string;
  action_type: string;
  previous_state: Record<string, unknown> | null;
  new_state: Record<string, unknown> | null;
  actor_reference: string;
  changed_at: string;
  /** Motif / justification joint à la trace (D10/D13). */
  justification?: string | null;
}

export interface IdentifierMappingValidationRow {
  id: string;
  mapping_id: string;
  validation_type: string;
  validation_status: string;
  validation_result: Record<string, unknown> | null;
  validated_by: string | null;
  validated_at: string | null;
}

export interface Page<T> {
  items: T[];
  page: { hasMore: boolean; nextCursor: string | null };
}

/** Représentations REST (camelCase strict, `additionalProperties: false`). */
export interface IdentifierNamespaceResponse {
  id: string;
  namespaceCode: string;
  namespaceName: string;
  systemOwner: string;
  identifierType: string;
  status: string;
  createdAt: string;
}

export interface IdentifierMappingResponse {
  id: string;
  sourceNamespaceId: string;
  targetNamespaceId: string;
  sourceIdentifier: string;
  targetIdentifier: string;
  mappingStatus: string;
  mappingMethod: string;
  confidenceScore: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface IdentifierMappingHistoryResponse {
  id: string;
  mappingId: string;
  actionType: string;
  actorReference: string;
  changedAt: string;
}

export interface IdentifierMappingValidationResponse {
  id: string;
  mappingId: string;
  validationType: string;
  validationStatus: string;
  validationResult: Record<string, unknown> | null;
  validatedBy: string | null;
  validatedAt: string | null;
}

export function toNamespaceResponse(row: IdentifierNamespaceRow): IdentifierNamespaceResponse {
  return {
    id: row.id.toLowerCase(),
    namespaceCode: row.namespace_code,
    namespaceName: row.namespace_name,
    systemOwner: row.system_owner,
    identifierType: row.identifier_type,
    status: row.status,
    createdAt: row.created_at
  };
}

/**
 * `previousState`/`newState` sont EXCLUS du contrat (`x-excluded-sensitive-fields`).
 * La sérialisation ci-dessous ne les expose jamais : la preuve avant/après reste
 * en base append-only et n'est consultée que par les procédures d'audit.
 */
export function toHistoryResponse(row: IdentifierMappingHistoryRow): IdentifierMappingHistoryResponse {
  return {
    id: row.id.toLowerCase(),
    mappingId: row.mapping_id.toLowerCase(),
    actionType: row.action_type,
    actorReference: row.actor_reference,
    changedAt: row.changed_at
  };
}

export function toMappingResponse(row: IdentifierMappingRow): IdentifierMappingResponse {
  return {
    id: row.id.toLowerCase(),
    sourceNamespaceId: row.source_namespace_id.toLowerCase(),
    targetNamespaceId: row.target_namespace_id.toLowerCase(),
    sourceIdentifier: row.source_identifier,
    targetIdentifier: row.target_identifier,
    mappingStatus: row.mapping_status,
    mappingMethod: row.mapping_method,
    confidenceScore: row.confidence_score,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function toValidationResponse(row: IdentifierMappingValidationRow): IdentifierMappingValidationResponse {
  return {
    id: row.id.toLowerCase(),
    mappingId: row.mapping_id.toLowerCase(),
    validationType: row.validation_type,
    validationStatus: row.validation_status,
    validationResult: row.validation_result,
    validatedBy: row.validated_by,
    validatedAt: row.validated_at
  };
}
