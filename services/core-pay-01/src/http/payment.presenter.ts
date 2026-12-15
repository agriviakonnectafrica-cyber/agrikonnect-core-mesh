/**
 * Présentation des ressources PAY-01.
 *
 * RÈGLE : la réponse expose EXACTEMENT les propriétés déclarées par l'OpenAPI
 * `core-pay-01` v1.0. Tout champ interne (colonnes techniques, secrets,
 * `configuration_snapshot`) est exclu — `x-excluded-sensitive-fields` du
 * contrat liste nommément `configurationSnapshot`.
 */
import { OperationRow } from '../persistence/operation.repository';
import { InteractionRow } from '../persistence/interaction.repository';

export interface PaymentProviderView {
  id: string;
  providerCode: string;
  providerName: string;
  providerType: string;
  countryCode: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConfigurationView {
  id: string;
  providerId: string;
  configurationCode: string;
  configurationVersion: number;
  environment: string;
  endpointReference: string;
  /**
   * La référence de secret est exposée TELLE QUELLE (chemin), jamais résolue.
   * Exposer la valeur serait une fuite de credential.
   */
  credentialsReference: string;
  configurationParameters: Record<string, unknown>;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface OperationView {
  id: string;
  providerId: string;
  connectorConfigurationId: string;
  operationReference: string;
  externalReference: string | null;
  operationType: string;
  operationStatus: string;
  amount: string | null;
  currency: string | null;
  idempotencyKey: string;
  requestingService: string;
  correlationId: string;
  requestedAt: string;
  completedAt: string | null;
}

export interface InteractionView {
  id: string;
  providerOperationId: string;
  interactionNumber: number;
  interactionType: string;
  requestReference: string | null;
  responseReference: string | null;
  responseCode: string | null;
  interactionStatus: string;
  errorCode: string | null;
  startedAt: string;
  completedAt: string | null;
}

export interface PageInfoView {
  nextCursor: string | null;
  hasMore: boolean;
}

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function presentProvider(row: Record<string, unknown>): PaymentProviderView {
  return {
    id: String(row.id),
    providerCode: String(row.provider_code),
    providerName: String(row.provider_name),
    providerType: String(row.provider_type),
    countryCode: (row.country_code as string | null) ?? null,
    status: String(row.status),
    createdAt: iso(row.created_at as Date)!,
    updatedAt: iso(row.updated_at as Date)!
  };
}

export function presentConfiguration(row: Record<string, unknown>): ConfigurationView {
  return {
    id: String(row.id),
    providerId: String(row.provider_id),
    configurationCode: String(row.configuration_code),
    configurationVersion: Number(row.configuration_version),
    environment: String(row.environment),
    endpointReference: String(row.endpoint_reference),
    // Chemin Vault uniquement — la valeur secrète n'est jamais chargée ici.
    credentialsReference: String(row.credentials_reference),
    configurationParameters: (row.configuration_parameters as Record<string, unknown>) ?? {},
    status: String(row.status),
    createdAt: iso(row.created_at as Date)!,
    updatedAt: iso(row.updated_at as Date)!
  };
}

export function presentOperation(row: OperationRow): OperationView {
  return {
    id: row.id,
    providerId: row.provider_id,
    connectorConfigurationId: row.connector_configuration_id,
    operationReference: row.operation_reference,
    externalReference: row.external_reference,
    operationType: row.operation_type,
    operationStatus: row.operation_status,
    // Numérique du DDL restitué en chaîne : aucun flottant binaire côté API.
    amount: row.amount === null ? null : String(row.amount),
    currency: row.currency,
    idempotencyKey: row.idempotency_key,
    requestingService: row.requesting_service,
    correlationId: row.correlation_id,
    requestedAt: iso(row.requested_at)!,
    completedAt: iso(row.completed_at)
    // configurationSnapshot : exclu (x-excluded-sensitive-fields).
  };
}

export function presentInteraction(row: InteractionRow): InteractionView {
  return {
    id: row.id,
    providerOperationId: row.provider_operation_id,
    interactionNumber: row.interaction_number,
    interactionType: row.interaction_type,
    requestReference: row.request_reference,
    responseReference: row.response_reference,
    responseCode: row.response_code,
    interactionStatus: row.interaction_status,
    errorCode: row.error_code,
    startedAt: iso(row.started_at)!,
    completedAt: iso(row.completed_at)
  };
}
