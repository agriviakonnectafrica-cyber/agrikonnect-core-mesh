import { Type } from 'class-transformer';
import {
  IsBoolean, IsIn, IsNotEmpty, IsObject, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateIf
} from 'class-validator';
import { COMPATIBILITY_MODES, SCHEMA_FORMATS, SUBSCRIPTION_MODES } from '../domain/event.types';

/**
 * DTO HTTP — alignés champ par champ sur `core-evt-01.openapi.yaml`
 * (`additionalProperties: false` + `forbidNonWhitelisted` côté pipe).
 *
 * Les patterns de surface (nommage, SemVer) sont ici volontairement LARGES : les
 * contrôles normatifs complets sont exécutés par `event-naming.ts`
 * (messages d'erreur détaillés et codes D08 stables). Le DTO protège la forme,
 * le domaine protège la règle.
 */
const EVENT_CODE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){2}\.v[1-9][0-9]*$/;
const SEMVER = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

export class CreateDefinitionDto {
  @IsString()
  @MinLength(5)
  @MaxLength(200)
  @Matches(EVENT_CODE, { message: 'eventCode doit respecter domain.entity.action.vN (RES-15).' })
  eventCode!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  eventName!: string;

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  owningService!: string;
}

export class UpdateDefinitionDto {
  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  eventName?: string | null;

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(2000)
  description?: string | null;
}

export class CreateSchemaVersionDto {
  @IsString()
  @Matches(SEMVER, { message: 'version doit respecter SemVer MAJOR.MINOR.PATCH (RES-15).' })
  version!: string;

  @IsString()
  @IsIn([...SCHEMA_FORMATS])
  schemaFormat!: string;

  @IsObject()
  schemaDefinition!: Record<string, unknown>;

  /**
   * Extension de service (non présente dans l'OpenAPI PROPOSED) : mode de
   * compatibilité appliqué. `BACKWARD` par défaut (RES-15). Refusé par
   * `forbidNonWhitelisted` si le client l'envoie sur un autre endpoint.
   */
  @IsOptional()
  @IsString()
  @IsIn([...COMPATIBILITY_MODES])
  compatibilityMode?: string | null;
}

export class RegisterProducerDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  producerService!: string;
}

export class RegisterConsumerDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  consumerService!: string;

  @IsString()
  @IsIn([...SUBSCRIPTION_MODES])
  subscriptionMode!: string;
}

/** `LifecycleAction` du contrat : `reason` REQUIS (nullable), `expectedCurrentStatus` optionnel. */
export class LifecycleActionDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MaxLength(2000)
  reason?: string | null;

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(40)
  expectedCurrentStatus?: string | null;
}

/** `RevocationAction` du contrat : `reason` non vide, `effectiveAt` optionnel. */
export class RevocationActionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  reason!: string;

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  effectiveAt?: string | null;
}

/**
 * Extension `POST /{id}/transition` (hors OpenAPI PROPOSED) : porte les
 * transitions VALIDATED / DEPRECATED / RETIRED que le contrat ne couvre pas.
 */
export class TransitionActionDto {
  @IsString()
  @IsIn(['VALIDATED', 'DEPRECATED', 'RETIRED'])
  target!: 'VALIDATED' | 'DEPRECATED' | 'RETIRED';

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(2000)
  reason?: string | null;

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(40)
  expectedCurrentStatus?: string | null;
}

/** Filtre `isActive` du contrat sur la liste des versions. */
export class SchemaVersionFilterDto {
  @IsOptional()
  @IsBoolean()
  @Type(() => Boolean)
  isActive?: boolean;

  @IsOptional()
  @IsString()
  versionStatus?: string;
}
