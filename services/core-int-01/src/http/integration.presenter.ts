/**
 * Projection API — CORE-INT-01.
 *
 * Le contrat expose des noms camelCase ; la base stocke snake_case. Cette
 * couche est le SEUL endroit où la conversion se fait, ce qui évite qu'une
 * colonne interne (lease_owner, attempt_count…) fuite dans la réponse.
 *
 * RÈGLE : on n'expose JAMAIS `credentials_reference` en entier — seulement
 * un préfixe. C'est une référence Vault, pas un secret, mais la réduire au
 * minimum divulgue moins et n'enlève rien à l'exploitation.
 */
import { encodeCursor, d08Error } from '@agrikonnect/core-common';
import { redactCredentialReference } from '../domain/redaction';
import {
  ConnectorConfigurationRow, IntegrationDefinitionRow, IntegrationErrorRow,
  IntegrationExecutionRow, TransformationDefinitionRow
} from '../persistence/integration.repository';

export function presentIntegrationDefinition(row: IntegrationDefinitionRow): Record<string, unknown> {
  return {
    id: row.id,
    integrationCode: row.integration_code,
    integrationName: row.integration_name,
    integrationType: row.integration_type,
    externalSystem: row.external_system,
    direction: row.direction,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  };
}

export function presentConnectorConfiguration(row: ConnectorConfigurationRow): Record<string, unknown> {
  return {
    id: row.id,
    integrationDefinitionId: row.integration_definition_id,
    configurationCode: row.configuration_code,
    configurationVersion: row.configuration_version,
    environment: row.environment,
    endpointReference: row.endpoint_reference,
    // Référence tronquée : le nom du chemin Vault n'est pas un secret, mais
    // l'exposer intégralement n'apporte rien à l'API.
    credentialsReference: redactCredentialReference(row.credentials_reference),
    configurationParameters: row.configuration_parameters,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  };
}

export function presentTransformationDefinition(row: TransformationDefinitionRow): Record<string, unknown> {
  return {
    id: row.id,
    integrationDefinitionId: row.integration_definition_id,
    transformationCode: row.transformation_code,
    transformationVersion: row.transformation_version,
    sourceFormat: row.source_format,
    targetFormat: row.target_format,
    transformationRules: row.transformation_rules,
    status: row.status,
    createdAt: row.created_at.toISOString()
  };
}

/**
 * Exécution : les champs de BAIL (`leaseOwner`, `leaseExpiresAt`,
 * `attemptCount`) sont internes. Le contrat n'expose que `attemptCount` sous
 * forme d'indicateur d'exploitation — jamais le propriétaire du bail.
 */
export function presentExecution(row: IntegrationExecutionRow): Record<string, unknown> {
  return {
    id: row.id,
    integrationDefinitionId: row.integration_definition_id,
    connectorConfigurationId: row.connector_configuration_id,
    transformationDefinitionId: row.transformation_definition_id,
    executionReference: row.execution_reference,
    executionStatus: row.execution_status,
    correlationId: row.correlation_id,
    requestingService: row.requesting_service,
    resultSummary: row.result_summary,
    queuedAt: row.queued_at.toISOString(),
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
    // Ajouts d'exploitation (hors contrat strict, mais nécessaires au suivi) :
    attemptCount: row.attempt_count,
    nextRetryAt: row.next_retry_at ? row.next_retry_at.toISOString() : null,
    lastErrorCode: row.last_error_code
  };
}

export function presentError(row: IntegrationErrorRow): Record<string, unknown> {
  return {
    id: row.id,
    integrationExecutionId: row.integration_execution_id,
    errorCode: row.error_code,
    errorCategory: row.error_category,
    errorMessage: row.error_message,
    retryable: row.retryable,
    occurredAt: row.occurred_at.toISOString()
  };
}

/** Enveloppe de liste avec curseur opaque (jamais l'index brut). */
export function presentList<T>(
  items: readonly T[],
  nextCursor: string | null,
  hasMore: boolean
): Record<string, unknown> {
  return {
    items,
    page: {
      nextCursor: nextCursor === null ? null : encodeCursor({ k: nextCursor }),
      hasMore
    }
  };
}

/**
 * Reconstruit le curseur applicatif à partir du curseur opaque reçu.
 *
 * Le service produit un curseur applicatif sérialisé en JSON (clé de tri +
 * identifiant), que `encodeCursor` enveloppe dans une enveloppe base64url
 * versionnée `{v:1, k:"<json>"}`. Le décodage doit donc faire les DEUX pas :
 * déballer l'enveloppe, puis analyser la clé. Toute anomalie est un 400 —
 * jamais un 500 ni un `String(undefined)`.
 */
export function decodeListCursor(cursor: string | undefined): Record<string, unknown> | undefined {
  if (!cursor) return undefined;
  const { decodeCursor } = require('@agrikonnect/core-common') as {
    decodeCursor: (value: string) => Record<string, unknown>;
  };
  const enveloppe = decodeCursor(cursor);
  const brut = enveloppe.k;
  if (typeof brut !== 'string' || brut.length === 0) {
    throw d08Error(400, 'VALIDATION_FAILED', 'Curseur de pagination invalide.');
  }
  let cle: unknown;
  try {
    cle = JSON.parse(brut);
  } catch {
    throw d08Error(400, 'VALIDATION_FAILED', 'Curseur de pagination invalide.');
  }
  if (!cle || typeof cle !== 'object' || Array.isArray(cle)) {
    throw d08Error(400, 'VALIDATION_FAILED', 'Curseur de pagination invalide.');
  }
  return cle as Record<string, unknown>;
}
