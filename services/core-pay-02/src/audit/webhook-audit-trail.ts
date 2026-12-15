/**
 * Audit signé HMAC des opérations sensibles de CORE-PAY-02 vers CORE-OBS-01.
 *
 * Exigences appliquées :
 *  - Transport M2M (`core_obs_01.ingest`), secret lu dans Vault KV v2.
 *  - En-tête `idempotency-key` obligatoire (exigé par CORE-OBS-01).
 *  - SIGNATURE HMAC produite par Vault Transit (`auditSigningKey`), jamais par
 *    une clé locale : le service ne détient aucune matière de signature d'audit.
 *  - Charge EXPURGÉE avant signature et avant envoi : aucun corps fournisseur,
 *    aucune référence de secret, aucun identifiant de carte.
 *  - Un échec d'audit ne bloque jamais la réception (l'audit est un effet
 *    secondaire), mais il est TOUJOURS journalisé : jamais silencieux.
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

@Injectable()
export class WebhookAuditTrail {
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

  /**
   * Signe (Vault Transit) puis transmet l'acte d'audit.
   *
   * La signature couvre la charge canonique JCS. Elle est jointe DANS le corps
   * (`eventData.auditSignature`) conformément au contrat d'audit consommé par
   * CORE-OBS-01, qui la vérifie à réception.
   */
  async record(input: AuditInput): Promise<AuditResult> {
    const endpoint = this.settings.auditEndpoint;
    const client = this.settings.auditClient;
    if (!endpoint || !client) {
      return { delivered: false, signatureAlgorithm: null, reason: 'AUDIT_ENDPOINT_ABSENT' };
    }

    const safeData = redact(input.payload) as Record<string, unknown>;
    const signingKey = (this.settings as unknown as { auditSigningKey?: string }).auditSigningKey ?? 'pay02-audit-integrity';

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
      writeStructuredLog({
        level: 'WARN',
        service: this.settings.serviceName,
        environment: this.settings.environment,
        instance: `${this.settings.serviceName}-${process.pid}`,
        operation: 'webhook_audit_sign',
        outcome: 'FAILURE',
        message: 'Signature HMAC d’audit indisponible ; acte non considéré comme livré.',
        errorCode: 'AUDIT_SIGNING_UNAVAILABLE',
        attributes: { detail: reason.slice(0, 200) }
      });
      return { delivered: false, signatureAlgorithm: null, reason };
    }

    try {
      const token = await this.ensureProvider().getToken(client.scope);
      const body = {
        auditEventCode: 'CORE-PAY-02.payment_webhook.intake',
        eventVersion: '1.0.0',
        sourceServiceCode: 'CORE-PAY-02',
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
          'idempotency-key': `pay02-audit-${uuidV7()}`
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000)
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        writeStructuredLog({
          level: 'WARN',
          service: this.settings.serviceName,
          environment: this.settings.environment,
          instance: `${this.settings.serviceName}-${process.pid}`,
          operation: 'webhook_audit_ingest',
          outcome: 'FAILURE',
          message: `Audit refusé par CORE-OBS-01 (${response.status}).`,
          errorCode: `HTTP_${response.status}`,
          attributes: { detail: text.slice(0, 250) }
        });
        return { delivered: false, signatureAlgorithm: algorithm, reason: `HTTP_${response.status}` };
      }
      return { delivered: true, signatureAlgorithm: algorithm };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      writeStructuredLog({
        level: 'WARN',
        service: this.settings.serviceName,
        environment: this.settings.environment,
        instance: `${this.settings.serviceName}-${process.pid}`,
        operation: 'webhook_audit_ingest',
        outcome: 'FAILURE',
        message: `Audit indisponible : ${reason.slice(0, 160)}`,
        errorCode: 'AUDIT_UNAVAILABLE'
      });
      return { delivered: false, signatureAlgorithm: algorithm, reason };
    }
  }
}
