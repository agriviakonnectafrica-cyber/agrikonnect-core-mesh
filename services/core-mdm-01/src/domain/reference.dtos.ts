import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsInt, IsObject, IsOptional, IsString, Matches, Max, Min, MinLength, ValidateIf
} from 'class-validator';

const UUID_V7_LOWER = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const CODE = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;

export class ReferenceDomainCreateDto {
  @IsString() @MinLength(1) @Matches(CODE) domainCode!: string;
  @IsString() @MinLength(1) domainName!: string;
  @IsOptional() @ValidateIf((_o, value) => value !== null) @IsString() description?: string | null;
}

export class ReferenceDomainUpdateDto {
  @IsOptional() @ValidateIf((_o, value) => value !== null) @IsString() @MinLength(1) domainName?: string | null;
  @IsOptional() @ValidateIf((_o, value) => value !== null) @IsString() description?: string | null;
  @IsOptional() @ValidateIf((_o, value) => value !== null) @IsString() @Matches(/^(ACTIVE|INACTIVE|DEPRECATED)$/) status?: string | null;
}

export class ReferenceVersionCreateDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) versionNumber?: number;
  @IsOptional() @ValidateIf((_o, value) => value !== null) @IsString() @Matches(DATE_ONLY) effectiveFrom?: string | null;
  @IsOptional() @ValidateIf((_o, value) => value !== null) @IsString() @Matches(DATE_ONLY) effectiveUntil?: string | null;
}

export class ReferenceItemCreateDto {
  @IsString() @MinLength(1) @Matches(CODE) itemCode!: string;
  @IsString() @MinLength(1) itemLabel!: string;
  @IsOptional() @ValidateIf((_o, value) => value !== null) @IsString() description?: string | null;
  @IsObject() attributes!: Record<string, unknown>;
  @IsOptional() @ValidateIf((_o, value) => value !== null) @IsString() @Matches(UUID_V7_LOWER) parentItemId?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(256) @IsString({ each: true }) ancestors?: string[];
}

export class ReferenceItemUpdateDto {
  @IsOptional() @ValidateIf((_o, value) => value !== null) @IsString() @MinLength(1) itemLabel?: string | null;
  @IsOptional() @ValidateIf((_o, value) => value !== null) @IsString() description?: string | null;
  @IsOptional() @ValidateIf((_o, value) => value !== null) @IsObject() attributes?: Record<string, unknown> | null;
  @IsOptional() @ValidateIf((_o, value) => value !== null) @IsString() @Matches(/^(ACTIVE|INACTIVE|RETIRED)$/) status?: string | null;
  @IsOptional() @ValidateIf((_o, value) => value !== null) @IsString() @Matches(UUID_V7_LOWER) parentItemId?: string | null;
}

/**
 * Corps STRICTEMENT conforme à `ReferenceVersionTransition` de l'OpenAPI
 * (`additionalProperties: false`, seul `targetStatus` est requis).
 *
 * Les dates d'effet (MDM-01-D06/D14) sont posées à la création de la version,
 * et la dérogation de chevauchement est portée par un en-tête dédié
 * (`X-Overlap-Override-Reason`) : elle n'élargit donc jamais le contrat JSON.
 */
export class ReferenceVersionTransitionDto {
  @IsString() @Matches(/^(VALIDATED|PUBLISHED|DEPRECATED|RETIRED)$/) targetStatus!: 'VALIDATED' | 'PUBLISHED' | 'DEPRECATED' | 'RETIRED';
  @IsOptional() @ValidateIf((_o, value) => value !== null) @IsString() reason?: string | null;
  @IsOptional() @ValidateIf((_o, value) => value !== null) @IsString() @Matches(/^(DRAFT|VALIDATED|PUBLISHED|DEPRECATED|RETIRED)$/) expectedCurrentStatus?: string | null;
}

export class PaginationQueryDto {
  @IsOptional() @IsString() @MinLength(1) cursor?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) limit?: number;
}
