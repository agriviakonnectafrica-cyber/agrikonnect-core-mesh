/**
 * DTOs HTTP de CORE-INT-01 — validation stricte en entrée.
 *
 * Les noms de champs suivent EXACTEMENT les schémas `*Create` / `*Update` du
 * contrat OpenAPI `core-int-01` v1.0. Toute propriété non déclarée est refusée
 * (`forbidNonWhitelisted` du socle), ce qui interdit d'introduire un champ
 * hors contrat — y compris un secret.
 */
import { Type } from 'class-transformer';
import {
  IsArray, IsIn, IsInt, IsNotEmpty, IsObject, IsOptional, IsString,
  Matches, MaxLength, Min, MinLength, ValidateNested
} from 'class-validator';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UUID_ANY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const DIRECTION = ['INBOUND', 'OUTBOUND', 'BIDIRECTIONAL'];
const DEFINITION_STATUS = ['DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED'];

export class IntegrationDefinitionCreateDto {
  @IsString() @IsNotEmpty() @Matches(CODE, { message: 'integrationCode invalide.' })
  integrationCode!: string;

  @IsString() @IsNotEmpty() @MaxLength(200)
  integrationName!: string;

  @IsString() @IsNotEmpty() @MaxLength(100)
  integrationType!: string;

  @IsString() @IsNotEmpty() @MaxLength(200)
  externalSystem!: string;

  @IsIn(DIRECTION)
  direction!: string;
}

export class IntegrationDefinitionUpdateDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(200)
  integrationName?: string;

  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(100)
  integrationType?: string;

  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(200)
  externalSystem?: string;

  @IsOptional() @IsIn(DIRECTION)
  direction?: string;

  @IsOptional() @IsIn(DEFINITION_STATUS)
  status?: string;
}

export class ConnectorConfigurationCreateDto {
  @Matches(UUID_V7, { message: 'integrationDefinitionId doit être un UUIDv7.' })
  integrationDefinitionId!: string;

  @IsString() @IsNotEmpty() @Matches(CODE, { message: 'configurationCode invalide.' })
  configurationCode!: string;

  @IsInt() @Min(1)
  configurationVersion!: number;

  @IsString() @IsNotEmpty() @MaxLength(50)
  environment!: string;

  @IsOptional() @IsString() @MaxLength(500)
  endpointReference?: string | null;

  @IsOptional() @IsString() @MaxLength(500)
  credentialsReference?: string | null;

  @IsOptional() @IsObject()
  configurationParameters?: Record<string, unknown>;
}

export class ConnectorConfigurationUpdateDto {
  @IsIn(DEFINITION_STATUS)
  status!: string;
}

export class TransformationRuleDto {
  @IsIn([
    'SET_CONSTANT', 'RENAME_FIELD', 'COPY_FIELD', 'DROP_FIELD', 'CAST_TYPE',
    'TRIM_STRING', 'UPPER_CASE', 'LOWER_CASE', 'DEFAULT_IF_NULL'
  ])
  operation!: string;

  @IsOptional() @IsString() @MaxLength(128)
  source?: string;

  @IsString() @IsNotEmpty() @MaxLength(128)
  target!: string;

  @IsOptional() @IsString() @MaxLength(4096)
  value?: string;

  @IsOptional() @IsIn(['STRING', 'NUMBER', 'BOOLEAN'])
  type?: 'STRING' | 'NUMBER' | 'BOOLEAN';
}

export class TransformationRulesDto {
  @IsString() @IsNotEmpty() @MaxLength(50)
  version!: string;

  @IsArray() @ValidateNested({ each: true }) @Type(() => TransformationRuleDto)
  rules!: TransformationRuleDto[];
}

export class TransformationDefinitionCreateDto {
  @Matches(UUID_V7, { message: 'integrationDefinitionId doit être un UUIDv7.' })
  integrationDefinitionId!: string;

  @IsString() @IsNotEmpty() @Matches(CODE, { message: 'transformationCode invalide.' })
  transformationCode!: string;

  @IsString() @IsNotEmpty() @MaxLength(50)
  transformationVersion!: string;

  @IsString() @IsNotEmpty() @MaxLength(50)
  sourceFormat!: string;

  @IsString() @IsNotEmpty() @MaxLength(50)
  targetFormat!: string;

  @ValidateNested() @Type(() => TransformationRulesDto)
  transformationRules!: TransformationRulesDto;
}

export class TransformationDefinitionUpdateDto {
  @IsIn(DEFINITION_STATUS)
  status!: string;
}

export class IntegrationExecutionCreateDto {
  @Matches(UUID_V7, { message: 'integrationDefinitionId doit être un UUIDv7.' })
  integrationDefinitionId!: string;

  @Matches(UUID_V7, { message: 'connectorConfigurationId doit être un UUIDv7.' })
  connectorConfigurationId!: string;

  @IsOptional() @Matches(UUID_V7, { message: 'transformationDefinitionId doit être un UUIDv7.' })
  transformationDefinitionId?: string | null;

  @IsString() @IsNotEmpty() @MaxLength(200)
  executionReference!: string;

  @IsString() @IsNotEmpty() @MaxLength(120)
  requestingService!: string;

  @Matches(UUID_ANY, { message: 'correlationId doit être un UUID.' })
  correlationId!: string;
}

export class CancellationActionDto {
  @IsString() @MinLength(1) @MaxLength(500)
  reason!: string;
}

export class RetryActionDto {
  @IsString() @MinLength(1) @MaxLength(500)
  reason!: string;

  @IsOptional() @IsString()
  notBefore?: string | null;
}
