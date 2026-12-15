import { Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsObject, IsOptional, IsString, IsUUID, Matches, Min, MinLength } from 'class-validator';

export class AuditRecordCreateDto {
  @IsString() @MinLength(1) auditEventCode!: string;
  @IsString() @MinLength(1) @Matches(/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/) eventVersion!: string;
  @IsString() @MinLength(1) sourceServiceCode!: string;
  @IsString() @MinLength(1) sourceSystemCode!: string;
  @IsString() @MinLength(1) actorType!: string;
  @IsString() @MinLength(1) actorReference!: string;
  @IsString() @MinLength(1) actionCode!: string;
  @IsString() @MinLength(1) resourceType!: string;
  @IsString() @MinLength(1) resourceReference!: string;
  @IsString() @MinLength(1) result!: string;
  @IsOptional() @IsString() @MinLength(1) reasonCode?: string | null;
  @IsUUID() correlationId!: string;
  @IsOptional() @IsUUID() causationId?: string | null;
  @IsOptional() @IsObject() eventData?: Record<string, unknown> | null;
  @IsISO8601({ strict: true }) @Matches(/(?:Z|[+-]\d{2}:\d{2})$/) occurredAt!: string;
}

export class AuditContextCreateDto {
  @IsString() @MinLength(1) contextType!: string;
  @IsObject() contextData!: Record<string, unknown>;
  @IsOptional() @IsString() @MinLength(1) contextReference?: string | null;
}

const UUID_V7_LOWER = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export class AuditIntegrityCheckCreateDto {
  @IsIn(['RECORD', 'BATCH']) checkScopeType!: 'RECORD' | 'BATCH';
  @IsOptional() @Matches(UUID_V7_LOWER) auditRecordId?: string | null;
  @IsOptional() @IsString() @MinLength(1) scopeReference?: string | null;
  @IsString() @MinLength(1) checkType!: string;
  @IsUUID() correlationId!: string;
}

export class PaginationQueryDto {
  @IsOptional() @IsString() @MinLength(1) cursor?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) limit?: number;
}