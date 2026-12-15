/**
 * Audit des opérations sensibles de paiement vers CORE-OBS-01.
 *
 * Exigences :
 *  - Transport M2M `core_obs_01.ingest`, secret lu dans Vault KV v2.
 *  - Corps strictement conforme à `AuditRecordCreateDto` de CORE-OBS-01.
 *  - En-tête `idempotency-key` obligatoire (exigé par CORE-OBS-01).
 *  - SIGNATURE HMAC : l'acte d'audit est scellé par Vault Transit
 *    (`transitHmac`). La signature couvre la charge canonique (JCS), jamais un
 *    secret client.
 *  - Aucune donnée secrète ni financière n'est transmise : la charge est
 *    expurgée avant signature.
 */
import { Inject, Injectable } from '@nestjs/common';
import {
  OAuth2M2MTokenProvider,
  RUNTIME_SETTINGS,
  RuntimeSettings,
  VaultClient,
  jcsBytes,
  keycloakTokenEndpoint,
  writeStructuredLog
} from '@agrikonnect/core-common';
import { redact } from '../domain/redaction';

export interface PaymentAuditInput {
  readonly actionCode: string;
  readonly resourceType: string;
  readonly resourceReference: string;
  readonly correlationId: string;
  readonly identitySubject: string;
  readonly idempotencyKey: string;
  readonly payload: Record<string, unknown>;
}

export interface PaymentAuditResult {
  readonly delivered: boolean;
  readonly signatureAlgorithm: string | null;
  readonly reason?: string;
}

@Injectable()
export class PaymentAuditTrail {
  private provider?: OAuth2M2MTokenProvider;

  constructor(
    @Inject(RUNTIME_SETTINGS) private readonly settings: RuntimeSettings,
    @Inject(VaultClient) private readonly vault: VaultClient
  ) {}

  private ensureProvider(): OAuth2M2MTokenProvider {
    if (!this.provider) {
      if (!this.settings.auditEndpoint) throw new Error('auditEndpoint absent.');
      this.provider = new OAuth2M2MTokenProvider(
        keycloakTokenEndpoint(this.settings.oidc),
        this.settings.auditClient!.clientId,
        this.vault,
        this.settings.auditClient!.credentialPath
      );
    }
    return this.provider;
  }

  /**
   * Signe une charge via Vault Transit puis l'envoie à CORE-OBS-01.
   *
   * La signature est produite par une clé Transit nommée dans la configuration
   * runtime (`auditSigningKey`), jamais une clé en clair dans le workspace.
   */
  async record(input: PaymentAuditInput): Promise<PaymentAuditResult> {
    const endpoint = this.settings.auditEndpoint;
    if (!endpoint || !this.settings.auditClient) return { delivered: false, signatureAlgorithm: null, reason: 'AUDIT_ENDPOINT_ABSENT' };

    const safeData = redact(input.payload) as Record<string, unknown>;
    const signingKey = (this.settings as unknown as { auditSigningKey?: string }).auditSigningKey ?? 'agrikonnect-audit';

    let signature: string | null = null;
    let algorithm: string | null = null;
    try {
      const canonical = jcsBytes({ actionCode: input.actionCode, resourceReference: input.resourceReference, correlationId: input.correlationId, eventData: safeData });
      const hmac = await this.vault.transitHmac(signingKey, Buffer.from(canonical));
      signature = hmac.vaultEncoded;
      algorithm = `vault-transit:${hmac.keyVersion}`;
    } catch (error) {
      // La signature est exigée : sans elle, l'acte n'est PAS considéré livré.
      const reason = error instanceof Error ? error.message : String(error);
      writeStructuredLog({
        level: 'WARN', service: this.settings.serviceName, environment: this.settings.environment,
        instance: `${this.settings.serviceName}-${process.pid}`, operation: 'audit_sign',
        outcome: 'FAILURE', message: 'Signature HMAC indisponible', errorCode: 'AUDIT_SIGNING_UNAVAILABLE'
      });
      return { delivered: false, signatureAlgorithm: null, reason };
    }

    try {
      const token = await this.ensureProvider().getToken(this.settings.auditClient.scope);
      const body = {
        auditEventCode: 'CORE-PAY-01.payment_connector.operation',
        eventVersion: '1.0.0',
        sourceServiceCode: 'CORE-PAY-01',
        sourceSystemCode: this.settings.serviceName,
        actorType: 'TECHNICAL',
        actorReference: input.identitySubject.slice(0, 200),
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
          'idempotency-key': input.idempotencyKey
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000)
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        writeStructuredLog({
          level: 'WARN', service: this.settings.serviceName, environment: this.settings.environment,
          instance: `${this.settings.serviceName}-${process.pid}`, operation: 'audit_ingest',
          outcome: 'FAILURE', message: `Audit refusé (${response.status})`, errorCode: `HTTP_${response.status}`,
          attributes: { detail: text.slice(0, 300) }
        });
        return { delivered: false, signatureAlgorithm: algorithm, reason: `HTTP_${response.status}` };
      }
      return { delivered: true, signatureAlgorithm: algorithm };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      writeStructuredLog({
        level: 'WARN', service: this.settings.serviceName, environment: this.settings.environment,
        instance: `${this.settings.serviceName}-${process.pid}`, operation: 'audit_ingest',
        outcome: 'FAILURE', message: `Audit indisponible : ${reason}`, errorCode: 'AUDIT_UNAVAILABLE'
      });
      return { delivered: false, signatureAlgorithm: algorithm, reason };
    }
  }
}
