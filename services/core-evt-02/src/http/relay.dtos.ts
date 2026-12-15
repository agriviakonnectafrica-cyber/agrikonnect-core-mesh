import { IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { d08Error } from '@agrikonnect/core-common';

/**
 * DTO REST — alignés sur `openapi/core-evt-02.openapi.yaml` v1.0.
 * Aucune propriété hors contrat n'est acceptée (`forbidNonWhitelisted`).
 */

export const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UUID_ANY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ListJobsQuery {
  @IsOptional()
  @IsIn(['PENDING', 'PROCESSING', 'RETRY_SCHEDULED', 'DELIVERED', 'DEAD_LETTER', 'CANCELLED'])
  deliveryStatus?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  destinationService?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  eventCode?: string;

  @IsOptional()
  @IsString()
  @Matches(UUID_ANY, { message: 'correlationId doit être un UUID.' })
  correlationId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  cursor?: string;
}

export class ListAttemptsQuery {
  @IsOptional()
  @IsIn(['STARTED', 'DELIVERED', 'RETRY_SCHEDULED', 'DEAD_LETTER', 'CANCELLED'])
  attemptStatus?: string;
}

export class ListCheckpointsQuery {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  sourceService?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  sourceName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  partitionKey?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  cursor?: string;
}

/**
 * Corps du rejeu contrôlé (`RetryAction`). `reason` est exigé (arbitrage §8.3) ;
 * `notBefore` est un instant RFC 3339 facultatif qui diffère la remise en file.
 */
export class RetryJobDto {
  @IsString()
  @MaxLength(2000)
  reason!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/, { message: 'notBefore doit être un instant RFC 3339 UTC.' })
  notBefore?: string | null;
}

/** Corps de l'annulation. */
export class CancelJobDto {
  @IsString()
  @MaxLength(2000)
  reason!: string;
}

/**
 * Valide un identifiant de chemin. Une valeur non UUID est une ERREUR CLIENT
 * (400) au sens D08 — jamais un 500 : le contrat OpenAPI déclare `400` sur
 * toutes les opérations paramétrées par `{id}`.
 */
export function requireUuid(value: string, field: string): string {
  if (!UUID_ANY.test(value)) {
    throw d08Error(400, 'VALIDATION_FAILED', `${field} doit être un UUID.`);
  }
  return value;
}
