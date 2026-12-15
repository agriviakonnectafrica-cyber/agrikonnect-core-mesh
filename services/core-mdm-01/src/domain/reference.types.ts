/**
 * CORE-MDM-01 — types de référence partagés (projection de l'OpenAPI et du modèle
 * physique `core_reference_data`). Aucune valeur métier n'est codée en dur ici :
 * les seuils (profondeur, pagination, TTL de cache) proviennent de la
 * configuration externe validée (`core.mdm.*`).
 */

export const VERSION_STATUSES = ['DRAFT', 'VALIDATED', 'PUBLISHED', 'DEPRECATED', 'RETIRED'] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

export const DOMAIN_STATUSES = ['ACTIVE', 'INACTIVE', 'DEPRECATED'] as const;
export type DomainStatus = (typeof DOMAIN_STATUSES)[number];

export const ITEM_STATUSES = ['ACTIVE', 'INACTIVE', 'RETIRED'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const CHANGE_TYPES = [
  'DOMAIN_CREATED', 'DOMAIN_UPDATED',
  'VERSION_CREATED', 'VERSION_VALIDATED', 'VERSION_PUBLISHED', 'VERSION_DEPRECATED', 'VERSION_RETIRED',
  'VERSION_TEMPORAL_OVERRIDE',
  'ITEM_CREATED', 'ITEM_UPDATED', 'ITEM_RETIRED'
] as const;
export type ChangeType = (typeof CHANGE_TYPES)[number];

export interface ReferenceDomainRow {
  id: string;
  domain_code: string;
  domain_name: string;
  description: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface ReferenceVersionRow {
  id: string;
  domain_id: string;
  version_number: number;
  version_status: string;
  effective_from: string | null;
  effective_until: string | null;
  published_at: string | null;
  created_at: string;
}

export interface ReferenceItemRow {
  id: string;
  domain_id: string;
  reference_version_id: string;
  parent_item_id: string | null;
  item_lineage_id: string | null;
  item_code: string;
  item_label: string;
  description: string | null;
  attributes: Record<string, unknown>;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface ReferenceChangeHistoryRow {
  id: string;
  domain_id: string;
  reference_item_id: string | null;
  reference_version_id: string | null;
  change_type: string;
  previous_value: unknown;
  new_value: unknown;
  changed_by: string;
  changed_at: string;
}

export interface ReferenceDomainResponse {
  id: string;
  domainCode: string;
  domainName: string;
  description: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReferenceVersionResponse {
  id: string;
  domainId: string;
  versionNumber: number;
  versionStatus: string;
  effectiveFrom: string | null;
  effectiveUntil: string | null;
  publishedAt: string | null;
  createdAt: string;
}

export interface ReferenceItemResponse {
  id: string;
  domainId: string;
  referenceVersionId: string;
  parentItemId: string | null;
  itemCode: string;
  itemLabel: string;
  description: string | null;
  attributes: Record<string, unknown>;
  status: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * `ReferenceChangeHistory` est exposé en consultation immutable : `previousValue`
 * et `newValue` sont explicitement exclus du contrat (x-excluded-sensitive-fields
 * de l'OpenAPI). Le contenu détaillé reste en base, jamais renvoyé par l'API.
 */
export interface ReferenceChangeHistoryResponse {
  id: string;
  domainId: string;
  referenceItemId: string | null;
  referenceVersionId: string | null;
  changeType: string;
  changedBy: string;
  changedAt: string;
}

export interface Page<T> {
  items: T[];
  page: { nextCursor: string | null; hasMore: boolean };
}

export function toDomainResponse(row: ReferenceDomainRow): ReferenceDomainResponse {
  return {
    id: row.id,
    domainCode: row.domain_code,
    domainName: row.domain_name,
    description: row.description,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function toVersionResponse(row: ReferenceVersionRow): ReferenceVersionResponse {
  return {
    id: row.id,
    domainId: row.domain_id,
    versionNumber: Number(row.version_number),
    versionStatus: row.version_status,
    effectiveFrom: row.effective_from,
    effectiveUntil: row.effective_until,
    publishedAt: row.published_at,
    createdAt: row.created_at
  };
}

export function toItemResponse(row: ReferenceItemRow): ReferenceItemResponse {
  return {
    id: row.id,
    domainId: row.domain_id,
    referenceVersionId: row.reference_version_id,
    parentItemId: row.parent_item_id,
    itemCode: row.item_code,
    itemLabel: row.item_label,
    description: row.description,
    attributes: row.attributes,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function toChangeHistoryResponse(row: ReferenceChangeHistoryRow): ReferenceChangeHistoryResponse {
  return {
    id: row.id,
    domainId: row.domain_id,
    referenceItemId: row.reference_item_id,
    referenceVersionId: row.reference_version_id,
    changeType: row.change_type,
    changedBy: row.changed_by,
    changedAt: row.changed_at
  };
}
