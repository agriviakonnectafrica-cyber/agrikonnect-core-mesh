/**
 * DTO de l'API CORE-PAY-01.
 *
 * Les formes sont STRICTEMENT celles de l'OpenAPI `core-pay-01` v1.0
 * (`additionalProperties: false`, champs `readOnly` exclus des entrées).
 * Aucun champ n'est ajouté ni renommé : le contrat est intouchable.
 */
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf
} from 'class-validator';

const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const COUNTRY_PATTERN = /^[A-Z]{2}$/;

// ─────────────────────────── PaymentProvider ───────────────────────────

/** `PaymentProviderCreate` — conformité OpenAPI, aucun champ requis inventé. */
export class PaymentProviderCreateDto {
  @IsString() @IsNotEmpty() @MaxLength(64)
  providerCode!: string;

  @IsString() @IsNotEmpty() @MaxLength(200)
  providerName!: string;

  @IsString() @IsNotEmpty() @MaxLength(64)
  providerType!: string;

  @ValidateIf((o: PaymentProviderCreateDto) => o.countryCode !== null && o.countryCode !== undefined)
  @IsString() @Matches(COUNTRY_PATTERN)
  countryCode?: string | null;

  @IsString() @IsNotEmpty() @MaxLength(32)
  status!: string;
}

export class PaymentProviderUpdateDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(200)
  providerName?: string;

  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(64)
  providerType?: string;

  @IsOptional() @ValidateIf((o: PaymentProviderUpdateDto) => o.countryCode !== null)
  @IsString() @Matches(COUNTRY_PATTERN)
  countryCode?: string | null;

  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(32)
  status?: string;
}

// ───────────────── PaymentConnectorConfiguration ─────────────────

export class PaymentConnectorConfigurationCreateDto {
  @IsString() @Matches(UUID_PATTERN)
  providerId!: string;

  @IsString() @IsNotEmpty() @MaxLength(64)
  configurationCode!: string;

  @IsOptional() @Type(() => Number) @IsIn([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20])
  configurationVersion?: number;

  @IsString() @IsNotEmpty() @MaxLength(32)
  environment!: string;

  @IsString() @IsNotEmpty() @MaxLength(512)
  endpointReference!: string;

  /** IMPORTANT : chemin Vault (`secret_ref`), jamais une valeur secrète. */
  @IsString() @IsNotEmpty() @MaxLength(512)
  credentialsReference!: string;

  @IsOptional() @IsObject()
  configurationParameters?: Record<string, unknown>;

  @IsString() @IsNotEmpty() @MaxLength(32)
  status!: string;
}

export class PaymentConnectorConfigurationUpdateDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(512)
  endpointReference?: string;

  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(512)
  credentialsReference?: string;

  @IsOptional() @IsObject()
  configurationParameters?: Record<string, unknown>;

  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(32)
  status?: string;
}

// ─────────────────── PaymentProviderOperation ───────────────────

export class PaymentProviderOperationCreateDto {
  @IsString() @Matches(UUID_PATTERN)
  providerId!: string;

  @IsString() @Matches(UUID_PATTERN)
  connectorConfigurationId!: string;

  @IsString() @IsNotEmpty() @MaxLength(128)
  operationReference!: string;

  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(256)
  externalReference?: string | null;

  @IsString() @IsNotEmpty() @MaxLength(64)
  operationType!: string;

  @IsOptional() @Matches(/^-?\d{1,19}(\.\d{1,4})?$/, { message: 'amount doit être une décimale exacte (max 4 décimales).' })
  amount?: string | null;

  @IsOptional() @Matches(CURRENCY_PATTERN, { message: 'currency doit être un code ISO 4217 à trois lettres majuscules.' })
  currency?: string | null;

  @IsString() @IsNotEmpty() @MaxLength(128)
  requestingService!: string;

  @IsString() @Matches(UUID_PATTERN)
  correlationId!: string;
}

export class ReconciliationActionDto {
  @IsString() @IsIn(['MATCHED', 'NOT_FOUND', 'STILL_UNKNOWN'])
  outcome!: 'MATCHED' | 'NOT_FOUND' | 'STILL_UNKNOWN';

  @IsOptional() @IsString() @MaxLength(256)
  externalOperationReference?: string | null;

  @IsOptional() @IsString() @MaxLength(256)
  evidenceReference?: string | null;

  @IsOptional() @IsString() @MaxLength(1000)
  note?: string | null;
}

// ─────────────────── Requêtes de liste ───────────────────

export class ListOperationsQueryDto {
  @IsOptional() @IsString() @MaxLength(512)
  cursor?: string;

  @IsOptional() @IsString() @Matches(/^\d{1,3}$/)
  limit?: string;

  @IsOptional() @IsString() @Matches(UUID_PATTERN)
  providerId?: string;

  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(32)
  operationStatus?: string;
}

export class ListInteractionsQueryDto {
  @IsOptional() @IsString() @MaxLength(512)
  cursor?: string;

  @IsOptional() @IsString() @Matches(/^\d{1,3}$/)
  limit?: string;
}

export class ListProvidersQueryDto {
  @IsOptional() @IsString() @MaxLength(512)
  cursor?: string;

  @IsOptional() @IsString() @Matches(/^\d{1,3}$/)
  limit?: string;
}

export class ListConfigurationsQueryDto {
  @IsOptional() @IsString() @MaxLength(512)
  cursor?: string;

  @IsOptional() @IsString() @Matches(/^\d{1,3}$/)
  limit?: string;

  @IsOptional() @IsString() @Matches(UUID_PATTERN)
  providerId?: string;

  @IsOptional() @IsString() @MaxLength(32)
  environment?: string;
}

/** Filtres génériques réutilisables (non exposés directement). */
export interface PaginationInput {
  readonly cursor: string | null;
  readonly limit: number;
}

export const DTO_CONSTRAINTS = Object.freeze({
  UUID_PATTERN,
  CURRENCY_PATTERN,
  COUNTRY_PATTERN,
  MinLength,
  MaxLength,
  ArrayMaxSize,
  IsArray,
  IsBoolean
});
