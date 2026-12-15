import { Inject, Injectable } from '@nestjs/common';
import {
  OAuth2M2MTokenProvider, RUNTIME_SETTINGS, RuntimeSettings, VaultClient, currentCorrelation,
  keycloakTokenEndpoint, uuidV7
} from '@agrikonnect/core-common';

/**
 * Journalisation des actes de gouvernance CORE-EVT-01 vers `CORE-OBS-01`.
 *
 * Même transport que les Lots 2 et 3 : M2M `client_credentials`, scope
 * `core_obs_01.ingest`, secret lu dans Vault KV v2 (aucun secret en workspace).
 * L'audit ne bloque jamais une opération métier déjà committée : l'événement
 * Outbox reste la source de vérité durable.
 */
@Injectable()
export class RegistryAuditTrail {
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
    resourceType: string;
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
        auditEventCode: 'core.evt.event_registry.action',
        eventVersion: '1.0.0',
        sourceServiceCode: 'CORE-EVT-01',
        sourceSystemCode: this.settings.serviceName,
        actorType: 'TECHNICAL',
        actorReference: input.identitySubject.slice(0, 200),
        actionCode: input.actionCode,
        resourceType: input.resourceType,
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
          'idempotency-key': `evt-01-${input.actionCode}-${uuidV7()}`
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) return { delivered: false, reason: `OBS_HTTP_${response.status}` };
      return { delivered: true };
    } catch (error) {
      return { delivered: false, reason: error instanceof Error ? error.message : 'AUDIT_FAILURE' };
    }
  }
}
