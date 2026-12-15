import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { AuthenticatedIdentity, d08Error, isUuidV7 } from '@agrikonnect/core-common';

export const CurrentIdentity = createParamDecorator((_data: unknown, context: ExecutionContext): AuthenticatedIdentity => {
  const request = context.switchToHttp().getRequest<{ identity?: AuthenticatedIdentity }>();
  if (!request.identity) throw d08Error(401, 'UNAUTHENTICATED', 'Authentification requise.');
  return request.identity;
});

export function requireUuidV7(value: string, field = 'id'): string {
  if (!isUuidV7(value)) throw d08Error(400, 'VALIDATION_FAILED', `${field} doit être un UUIDv7.`);
  return value.toLowerCase();
}

export function requireIdempotencyKey(value: string | undefined): string {
  if (!value || value.length < 1 || value.length > 255) throw d08Error(400, 'VALIDATION_FAILED', 'Idempotency-Key obligatoire (1 à 255 caractères).');
  return value;
}