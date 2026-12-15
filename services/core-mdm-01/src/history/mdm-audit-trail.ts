import { Inject, Injectable } from '@nestjs/common';
import {
  OAuth2M2MTokenProvider, RUNTIME_SETTINGS, RuntimeSettings, VaultClient, currentCorrelation,
  keycloakTokenEndpoint, uuidV7, writeStructuredLog
} from '@agrikonnect/core-common';

/**
 * Journalisation des actions sensibles vers `CORE-OBS-01`.
 *
 * Chaque action de cycle de vie (validation, publication, dépréciation, retrait,
 * modification d'un référentiel) produit une trace d'audit chainée côté
 * `CORE-OBS-01` via `POST /api/v1/audit-records`, en M2M `client_credentials`
 * avec le scope d'ingestion. Le secret client est lu dans Vault KV v2 : aucun
 * secret n'est présent dans le workspace ni dans la configuration runtime.
 *
 * Le transport d'audit ne doit jamais bloquer une opération métier déjà
 * committée : un échec est journalisé localement (JSON structuré, corrélé) et
 * exposé en métrique, sans réécrire l'état métier. L'événement Outbox
 * correspondant reste la source de vérité durable de la mutation.
 */
@Injectable()
export class MdmAuditTrail {
  private provider?: OAuth2M2MTokenProvider;

  constructor(
    @Inject(RUNTIME_SETTINGS) private readonly settings: RuntimeSettings,
    @Inject(VaultClient) private readonly vault: VaultClient
  ) {}

  private get endpoint(): string | undefined {
    return this.settings.auditEndpoint;
  }

  private ensureProvider(): OAuth2M2MTokenProvider {
    if (!this.provider) {
      const endpoint = this.endpoint;
      if (!endpoint) throw new Error('auditEndpoint absent.');
      this.provider = new OAuth2M2MTokenProvider(
        keycloakTokenEndpoint(this.settings.oidc),
        this.settings.auditClient!.clientId,
        this.vault,
        this.settings.auditClient!.credentialPath
      );
    }
    return this.provider;
  }

  async recordSensitiveAction(input: {
    actionCode: string;
    resourceType: string;
    resourceReference: string;
    correlationId: string;
    identitySubject: string;
    payload: Record<string, unknown>;
  }): Promise<{ delivered: boolean; reason?: string }> {
    const endpoint = this.endpoint;
    if (!endpoint || !this.settings.auditClient) return { delivered: false, reason: 'AUDIT_ENDPOINT_ABSENT' };
    try {
      const token = await this.ensureProvider().getToken(this.settings.auditClient.scope);
      const body = {
        auditEventCode: 'core.mdm.reference.action',
        eventVersion: '1.0.0',
        sourceServiceCode: 'CORE-MDM-01',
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
          'idempotency-key': `mdm-${input.actionCode}-${uuidV7()}`,
          'x-correlation-id': input.correlationId
        },
        body: JSON.stringify(body)
      });
      if (!response.ok) throw new Error(`CORE-OBS-01 HTTP ${response.status}`);
      return { delivered: true };
    } catch (error) {
      writeStructuredLog({
        level: 'WARN',
        service: this.settings.serviceName,
        environment: this.settings.environment,
        instance: `${this.settings.serviceName}-${process.pid}`,
        operation: 'audit_trail',
        outcome: 'FAILURE',
        errorCode: 'AUDIT_DELIVERY_FAILED',
        message: `Trace d'audit non délivrée : ${error instanceof Error ? error.message : String(error)}`.slice(0, 300),
        dataClassification: 'INTERNE'
      });
      return { delivered: false, reason: 'AUDIT_DELIVERY_FAILED' };
    }
  }

  domainUpdated(input: { domainId: string; changedBy: string; at: string }): Promise<{ delivered: boolean; reason?: string }> {
    return this.recordSensitiveAction({
      actionCode: 'REFERENCE_DOMAIN_UPDATED',
      resourceType: 'REFERENCE_DOMAIN',
      resourceReference: input.domainId,
      correlationId: currentCorrelation()?.correlationId ?? uuidV7(),
      identitySubject: input.changedBy,
      payload: { domainId: input.domainId, changedAt: input.at }
    });
  }

  versionTransition(input: {
    versionId: string; domainId: string; from: string; to: string; changedBy: string; at: string; reason: string | null;
  }): Promise<{ delivered: boolean; reason?: string }> {
    return this.recordSensitiveAction({
      actionCode: `REFERENCE_VERSION_${input.to}`,
      resourceType: 'REFERENCE_VERSION',
      resourceReference: input.versionId,
      correlationId: currentCorrelation()?.correlationId ?? uuidV7(),
      identitySubject: input.changedBy,
      payload: {
        versionId: input.versionId, domainId: input.domainId,
        previousStatus: input.from, newStatus: input.to, reason: input.reason, changedAt: input.at
      }
    });
  }

  itemChanged(input: {
    itemId: string; versionId: string; changeType: string; changedBy: string; at: string;
  }): Promise<{ delivered: boolean; reason?: string }> {
    return this.recordSensitiveAction({
      actionCode: input.changeType,
      resourceType: 'REFERENCE_ITEM',
      resourceReference: input.itemId,
      correlationId: currentCorrelation()?.correlationId ?? uuidV7(),
      identitySubject: input.changedBy,
      payload: { itemId: input.itemId, versionId: input.versionId, changedAt: input.at }
    });
  }
}
