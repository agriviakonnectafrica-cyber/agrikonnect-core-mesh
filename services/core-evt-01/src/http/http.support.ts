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
  if (!value || value.length < 1 || value.length > 255) {
    throw d08Error(400, 'VALIDATION_FAILED', 'Idempotency-Key obligatoire (1 à 255 caractères).');
  }
  return value;
}

/**
 * Les valeurs d'en-tête HTTP arrivent en ISO-8859-1 côté Node/Express. Un motif
 * de dérogation accentué (français) serait altéré s'il était stocké tel quel :
 * on réinterprète donc les octets en UTF-8 dès lors que la séquence est
 * doublement encodée. Les en-têtes purement ASCII sont renvoyés inchangés.
 */
export function decodeHeaderText(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!/[\u0080-\u00FF]/.test(value)) return value;
  const candidate = Buffer.from(value, 'latin1').toString('utf8');
  return candidate.includes('\uFFFD') ? value : candidate;
}
