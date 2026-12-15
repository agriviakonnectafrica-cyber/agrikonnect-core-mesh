/**
 * DTOs de l'API `/api/v1` — conformes à l'OpenAPI `core-pay-02` v1.0.
 *
 * Les DTOs ne valident que ce que le contrat valide. Le corps de webhook
 * (`WebhookPayload`) est volontairement `additionalProperties: true` : le
 * fournisseur envoie SON format. La validation métier du contenu fournisseur
 * se fait par la signature, pas par un schéma rigide.
 */
import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';

/** `ReprocessingAction` — reason obligatoire (minLength 1). */
export class ReprocessingActionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  reason!: string;
}

/** Paramètres de pagination par curseur (`Cursor` + `Limit`). */
export class CursorQueryDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  cursor?: string;

  @IsOptional()
  @Transform(({ value }) => (value === undefined ? undefined : Number(value)))
  @IsInt()
  @Min(1)
  limit?: number;
}

/** Filtres de la liste des références d'événement. */
export class EventReferenceQueryDto extends CursorQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  referenceStatus?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  eventType?: string;
}

/** Filtre de la liste des tentatives de traitement. */
export class ProcessingQueryDto extends CursorQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @IsIn(['PENDING', 'PROCESSING', 'SUCCEEDED', 'RETRY_SCHEDULED', 'FAILED', 'QUARANTINED'])
  processingStatus?: string;
}

/** Codes fournisseurs et environnements : segments d'URL bornés. */
export const PROVIDER_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
export const ENVIRONMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
