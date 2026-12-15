import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { createRemoteJWKSet, jwtVerify, JWTPayload } from 'jose';
import { OidcSettings, VaultSettings } from '../config/config.service';
import { VaultClient } from '../config/vault.client';
import { metrics } from '../observability/metrics';
import { extractBearerToken } from '../observability/correlation.middleware';

export const PUBLIC_ROUTE = 'core:public-route';
export const REQUIRED_SCOPES = 'core:required-scopes';
export const Public = () => SetMetadata(PUBLIC_ROUTE, true);
export const RequireScopes = (...scopes: string[]) => SetMetadata(REQUIRED_SCOPES, scopes);

export interface AuthenticatedIdentity {
  subject: string;
  clientId: string;
  actorType: 'USER' | 'TECHNICAL';
  scopes: readonly string[];
  tokenType: string;
  issuedAt: Date;
  expiresAt: Date;
}

export class JwtValidationError extends Error {
  constructor(message = 'Jeton invalide.') { super(message); this.name = 'JwtValidationError'; }
}

export class OidcJwtValidator {
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(private readonly settings: OidcSettings) {
    this.jwks = createRemoteJWKSet(new URL(settings.jwksUri), {
      cacheMaxAge: settings.jwksCacheMaxAgeMs,
      cooldownDuration: Math.min(settings.jwksCacheMaxAgeMs, 30_000)
    });
  }

  async validate(token: string): Promise<AuthenticatedIdentity> {
    try {
      const { payload, protectedHeader } = await jwtVerify(token, this.jwks, {
        issuer: this.settings.issuer,
        audience: this.settings.audience,
        algorithms: this.settings.allowedAlgorithms,
        clockTolerance: this.settings.clockToleranceSeconds,
        requiredClaims: ['exp', 'iat', 'sub', 'iss', 'aud']
      });
      this.validateClaims(payload, protectedHeader.typ);
      const scopeClaim = typeof payload.scope === 'string' ? payload.scope : typeof payload.scp === 'string' ? payload.scp : '';
      const scopes = scopeClaim.split(/\s+/).filter(Boolean);
      const clientId = this.clientId(payload);
      return {
        subject: String(payload.sub),
        clientId,
        actorType: 'TECHNICAL',
        scopes,
        tokenType: String(payload.typ ?? protectedHeader.typ ?? ''),
        issuedAt: new Date(Number(payload.iat) * 1000),
        expiresAt: new Date(Number(payload.exp) * 1000)
      };
    } catch (error) {
      if (error instanceof JwtValidationError) throw error;
      throw new JwtValidationError();
    }
  }

  private validateClaims(payload: JWTPayload, headerType?: string): void {
    const tokenType = String(payload.typ ?? headerType ?? '');
    if (!this.settings.allowedTokenTypes.includes(tokenType)) throw new JwtValidationError('Type de jeton refusé.');
    const clientId = this.clientId(payload);
    if (!this.settings.allowedClientIds.includes(clientId)) throw new JwtValidationError('Client appelant non autorisé.');
    if (typeof payload.iat !== 'number' || typeof payload.exp !== 'number' || payload.exp <= payload.iat) throw new JwtValidationError('Cohérence temporelle du jeton invalide.');
    if (payload.nbf !== undefined && (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf))) throw new JwtValidationError('nbf invalide.');
  }

  private clientId(payload: JWTPayload): string {
    const candidate = typeof payload.azp === 'string' ? payload.azp : typeof payload.client_id === 'string' ? payload.client_id : '';
    if (!candidate || candidate.length > 255) throw new JwtValidationError('Identité client absente.');
    return candidate;
  }
}

@Injectable()
export class OidcAuthGuard implements CanActivate {
  constructor(private readonly validator: OidcJwtValidator, private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;
    const request = context.switchToHttp().getRequest<Request & { identity?: AuthenticatedIdentity }>();
    let token: string;
    try {
      token = extractBearerToken(request.headers.authorization);
    } catch {
      metrics.counter('core_auth_failures_total', 'Échecs d’authentification', { reason: 'missing_or_malformed' });
      throw new UnauthorizedException({ code: 'UNAUTHENTICATED', message: 'Authentification requise.' });
    }
    let identity: AuthenticatedIdentity;
    try {
      identity = await this.validator.validate(token);
    } catch {
      metrics.counter('core_auth_failures_total', 'Échecs d’authentification', { reason: 'invalid_token' });
      throw new UnauthorizedException({ code: 'UNAUTHENTICATED', message: 'Jeton invalide, expiré ou non autorisé.' });
    }
    request.identity = identity;
    const required = this.reflector.getAllAndOverride<string[]>(REQUIRED_SCOPES, [context.getHandler(), context.getClass()]) ?? [];
    const missing = required.filter((scope) => !identity.scopes.includes(scope));
    if (missing.length > 0) {
      metrics.counter('core_authz_denials_total', 'Refus d’autorisation', { scope: required.join(' ') });
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Habilitation insuffisante.' });
    }
    return true;
  }
}

export {};

export class OAuth2M2MTokenProvider {
  private cached?: { token: string; expiresAt: number };

  constructor(
    private readonly tokenEndpoint: string,
    private readonly clientId: string,
    private readonly vault: VaultClient,
    private readonly credentialPath: string
  ) {}

  async getToken(scope?: string): Promise<string> {
    if (this.cached && Date.now() < this.cached.expiresAt - 5_000) return this.cached.token;
    const credentials = await this.vault.readKvV2(this.credentialPath);
    const clientSecret = credentials.client_secret ?? credentials.clientSecret;
    if (typeof clientSecret !== 'string' || clientSecret.length < 16) throw new Error('Credential M2M Vault invalide.');
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: this.clientId, client_secret: clientSecret });
    if (scope) body.set('scope', scope);
    const response = await fetch(this.tokenEndpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
    if (!response.ok) throw new Error(`Émission M2M refusée (HTTP ${response.status}).`);
    const data = await response.json() as { access_token?: string; expires_in?: number };
    if (!data.access_token) throw new Error('Réponse M2M sans access_token.');
    this.cached = { token: data.access_token, expiresAt: Date.now() + (data.expires_in ?? 60) * 1000 };
    return data.access_token;
  }
}

export function keycloakTokenEndpoint(oidc: OidcSettings): string {
  return `${oidc.issuer.replace(/\/$/, '')}/protocol/openid-connect/token`;
}

export function vaultSettingsForM2M(settings: OidcSettings, vault: VaultSettings): { tokenEndpoint: string; vault: VaultSettings } {
  return { tokenEndpoint: keycloakTokenEndpoint(settings), vault };
}