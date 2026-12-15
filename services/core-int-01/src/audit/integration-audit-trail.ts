/**
 * Audit signé HMAC des opérations de CORE-INT-01 vers CORE-OBS-01.
 *
 * Exigences appliquées (identiques au Lot 7, adaptées) :
 *  - Transport M2M (`core_obs_01.ingest`), secret lu dans Vault KV v2 ;
 *    le service ne détient AUCUNE matière de signature d'audit.
 *  - Signature produite par Vault Transit (clé `int01-audit-integrity`),
 *    `exportable=false` : la clé ne sort jamais de Vault.
 *  - Charge EXPURGÉE avant signature ET avant envoi : aucune configuration
 *    de connecteur, aucune référence de credential en clair, aucune donnée
 *    métier. Un acte d'audit dit QUI a fait QUOI, pas le contenu.
 *  - En-tête `idempotency-key` obligatoire (exigé par CORE-OBS-01).
 *  - Un échec d'audit ne bloque jamais l'opération métier (effet secondaire),
 *    mais il est TOUJOURS journalisé : jamais silencieux.
 */
import { Inject, Injectable } from '@nestjs/common';
import {
  OAuth2M2MTokenProvider,
  RUNTIME_SETTINGS,
  RuntimeSettings,
  VaultClient,
  jcsBytes,
  keycloakTokenEndpoint,
  writeStructuredLog,
  uuidV7
} from '@agrikonnect/core-common';
import { redact } from '../domain/redaction';

export interface AuditInput {
  readonly actionCode: string;
  readonly resourceType: string;
  readonly resourceReference: string;
  readonly correlationId: string;
  readonly actorReference: string;
  readonly payload: Record<string, unknown>;
}

export interface AuditResult {
  readonly delivered: boolean;
  readonly signatureAlgorithm: string | null;
  readonly reason?: string;
}

/** Clé Transit dédiée à CORE-INT-01 (créée par le provisioning). */
const DEFAULT_TRANSIT_KEY = 'int01-audit-integrity';

@Injectable()
export class IntegrationAuditTrail {
  private provider?: OAuth2M2MTokenProvider;

  constructor(
    @Inject(RUNTIME_SETTINGS) private readonly settings: RuntimeSettings,
    @Inject(VaultClient) private readonly vault: VaultClient
  ) {}

  private ensureProvider(): OAuth2M2MTokenProvider {
    if (!this.provider) {
      if (!this.settings.auditEndpoint) throw new Error('auditEndpoint absent de la configuration runtime.');
      const client = this.settings.auditClient;
      if (!client) throw new Error('auditClient absent de la configuration runtime.');
      this.provider = new OAuth2M2MTokenProvider(
        keycloakTokenEndpoint(this.settings.oidc),
        client.clientId,
        this.vault,
        client.credentialPath
      );
    }
    return this.provider;
  }

  /** Signe (Vault Transit) puis transmet l'acte d'audit. */
  async record(input: AuditInput): Promise<AuditResult> {
    const endpoint = this.settings.auditEndpoint;
    const client = this.settings.auditClient;
    if (!endpoint || !client) {
      return { delivered: false, signatureAlgorithm: null, reason: 'AUDIT_ENDPOINT_ABSENT' };
    }

    const safeData = redact(input.payload) as Record<string, unknown>;
    const signingKey =
      (this.settings as unknown as { auditSigningKey?: string }).auditSigningKey ?? DEFAULT_TRANSIT_KEY;

    let signature: string | null = null;
    let algorithm: string | null = null;
    try {
      const canonical = jcsBytes({
        actionCode: input.actionCode,
        resourceReference: input.resourceReference,
        correlationId: input.correlationId,
        eventData: safeData
      });
      const hmac = await this.vault.transitHmac(signingKey, Buffer.from(canonical));
      signature = hmac.vaultEncoded;
      algorithm = `vault-transit:${hmac.keyVersion}`;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.log('integration_audit_sign', 'AUDIT_SIGNING_UNAVAILABLE', reason);
      return { delivered: false, signatureAlgorithm: null, reason };
    }

    try {
      const token = await this.ensureProvider().getToken(client.scope);
      const body = {
        auditEventCode: 'CORE-INT-01.external_integration.operation',
        eventVersion: '1.0.0',
        sourceServiceCode: 'CORE-INT-01',
        sourceSystemCode: this.settings.serviceName,
        actorType: 'TECHNICAL',
        actorReference: input.actorReference.slice(0, 200),
        actionCode: input.actionCode,
        resourceType: input.resourceType,
        resourceReference: input.resourceReference,
        result: 'SUCCESS',
        correlationId: input.correlationId,
        occurredAt: new Date().toISOString(),
        eventData: {
          ...safeData,
          auditSignature: signature,
          auditSignatureAlgorithm: algorithm
        }
      };
      const response = await fetch(`${endpoint.replace(/\/$/, '')}/api/v1/audit-records`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
          'idempotency-key': `int01-audit-${uuidV7()}`
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000)
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        this.log('integration_audit_ingest', `HTTP_${response.status}`, text.slice(0, 250));
        return { delivered: false, signatureAlgorithm: algorithm, reason: `HTTP_${response.status}` };
      }
      return { delivered: true, signatureAlgorithm: algorithm };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.log('integration_audit_ingest', 'AUDIT_UNAVAILABLE', reason.slice(0, 160));
      return { delivered: false, signatureAlgorithm: algorithm, reason };
    }
  }

  private log(operation: string, errorCode: string, detail: string): void {
    writeStructuredLog({
      level: 'WARN',
      service: this.settings.serviceName,
      environment: this.settings.environment,
      instance: `${this.settings.serviceName}-${process.pid}`,
      operation,
      outcome: 'FAILURE',
      message: 'Acte d’audit non délivré ; opération métier non bloquée.',
      errorCode,
      attributes: { detail: detail.slice(0, 200) }
    });
  }
}
