import { Type } from 'class-transformer';
import {
  IsIn, IsNotEmpty, IsObject, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateIf
} from 'class-validator';
import {
  IDENTIFIER_TYPES, MAPPING_METHODS, RESOLUTIONS, VALIDATION_TYPES
} from '../domain/mapping.types';

/**
 * DTO HTTP — alignés champ par champ sur `core-mdm-02.openapi.yaml`
 * (`additionalProperties: false` + `forbidNonWhitelisted` côté pipe).
 *
 * Le préfixe `Id` est utilisé pour éviter toute confusion avec `id`.
 */
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONFIDENCE = /^(0(\.[0-9]{1,4})?|1(\.0{1,4})?)$/;

export class CreateMappingDto {
  @IsString()
  @Matches(UUID_V7, { message: 'sourceNamespaceId doit être un UUIDv7.' })
  sourceNamespaceId!: string;

  @IsString()
  @Matches(UUID_V7, { message: 'targetNamespaceId doit être un UUIDv7.' })
  targetNamespaceId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(2048)
  sourceIdentifier!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(2048)
  targetIdentifier!: string;

  @IsString()
  @IsIn([...MAPPING_METHODS])
  mappingMethod!: string;

  @IsOptional()
  @IsString()
  @Matches(CONFIDENCE, { message: 'confidenceScore doit être un décimal de [0,1].' })
  confidenceScore?: string | null;
}

export class UpdateMappingDto {
  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  mappingStatus?: string | null;

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @IsIn([...MAPPING_METHODS])
  mappingMethod?: string | null;

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @Matches(CONFIDENCE, { message: 'confidenceScore doit être un décimal de [0,1].' })
  confidenceScore?: string | null;

  /** Extension de cycle de vie : transition explicite vers SUSPENDED/REVOKED/MERGED. */
  @IsOptional()
  @IsString()
  lifecycleTransition?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  justification?: string | null;
}

export class CreateNamespaceDto {
  @IsString()
  @Matches(/^[A-Z][A-Z0-9_]{2,63}$/, { message: 'namespaceCode invalide (majuscules, [A-Z0-9_]).' })
  namespaceCode!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(256)
  namespaceName!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  systemOwner!: string;

  @IsString()
  @IsIn([...IDENTIFIER_TYPES])
  identifierType!: string;

  @IsOptional()
  @IsString()
  @IsIn(['ACTIVE', 'SUSPENDED', 'RETIRED'])
  status?: string;
}

export class UpdateNamespaceDto {
  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(256)
  namespaceName?: string | null;

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(128)
  systemOwner?: string | null;

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @IsIn([...IDENTIFIER_TYPES])
  identifierType?: string | null;

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @IsIn(['ACTIVE', 'SUSPENDED', 'RETIRED'])
  status?: string | null;
}

export class CreateValidationDto {
  @IsString()
  @IsIn([...VALIDATION_TYPES])
  validationType!: string;

  @IsOptional()
  @IsObject()
  @Type(() => Object)
  validationResult?: Record<string, unknown> | null;
}

export class ValidationDecisionDto extends CreateValidationDto {
  @IsOptional()
  @IsString()
  @IsIn(['VALIDATED', 'REJECTED'])
  decision?: 'VALIDATED' | 'REJECTED';

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  justification?: string | null;
}

export class ResolutionDto {
  @IsString()
  @IsIn([...RESOLUTIONS])
  resolution!: 'CONFIRMED' | 'REJECTED' | 'CONFLICT_RESOLVED';

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(2048)
  targetIdentifier?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  justification!: string;

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(512)
  evidenceReference?: string | null;
}

export class ResolutionQueryDto {}
