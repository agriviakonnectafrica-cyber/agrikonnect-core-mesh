import { Inject, Injectable } from '@nestjs/common';
import {
  OAuth2M2MTokenProvider, RUNTIME_SETTINGS, RuntimeSettings, VaultClient, currentCorrelation,
  keycloakTokenEndpoint, uuidV7, writeStructuredLog
} from '@agrikonnect/core-common';

/**
 * Journalisation des actions sensibles de CORE-MDM-02 vers `CORE-OBS-01`.
 *
 * Même transport que CORE-MDM-01 : M2M `client_credentials`, scope
 * `core_obs_01.ingest`, secret lu dans Vault KV v2 (aucun secret en workspace).
 * L'audit ne bloque jamais une opération métier déjà committée : l'événement
 * Outbox reste la source de vérité durable de la mutation.
 */
@Injectable()
export class MappingAuditTrail {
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

  async record(input: {
    actionCode: string;
    resourceType?: string;
    resourceReference: string;
    correlationId: string;
    identitySubject: string;
    payload: Record<string, unknown>;
  }): Promise<{ delivered: boolean; reason?: string }> {
    const endpoint = this.settings.auditEndpoint;
    if (!endpoint || !this.settings.auditClient) return { delivered: false, reason: 'AUDIT_ENDPOINT_ABSENT' };
    try {
      const token = await this.ensureProvider().getToken(this.settings.auditClient.scope);
      const body = {
        auditEventCode: 'core.mdm.identifier_mapping.action',
        eventVersion: '1.0.0',
        sourceServiceCode: 'CORE-MDM-02',
        sourceSystemCode: this.settings.serviceName,
        actorType: 'TECHNICAL',
        actorReference: input.identitySubject.slice(0, 200),
        actionCode: input.actionCode,
        resourceType: input.resourceType ?? 'IDENTIFIER_MAPPING',
        resourceReference: input.resourceReference,
        result: 'SUCCESS',
        correlationId: input.correlationId,
        causationId: currentCorrelation()?.causationId ?? null,
        eventData: input.payload,
        occurredAt: new Date().toISOString()
      };
      const response = await fetch(`${endpoint.replace(/\/$/, '')}/api/v1/audit-records`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
          'idempotency-key': `mdm-02-${input.actionCode}-${uuidV7()}`,
          'x-correlation-id': input.correlationId
        },
        body: JSON.stringify(body)
      });
      if (!response.ok) throw new Error(`CORE-OBS-01 HTTP ${response.status}`);
      return { delivered: true };
    } catch (error) {
      writeStructuredLog({
        level: 'WARN', service: this.settings.serviceName, environment: this.settings.environment,
        instance: `${this.settings.serviceName}-${process.pid}`, operation: 'audit_trail', outcome: 'FAILURE',
        errorCode: 'AUDIT_DELIVERY_FAILED',
        message: `Trace d'audit non délivrée : ${error instanceof Error ? error.message : String(error)}`.slice(0, 300),
        dataClassification: 'INTERNE'
      });
      return { delivered: false, reason: 'AUDIT_DELIVERY_FAILED' };
    }
  }
}
