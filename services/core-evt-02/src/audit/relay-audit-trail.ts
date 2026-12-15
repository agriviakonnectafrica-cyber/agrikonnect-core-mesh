import { Inject, Injectable } from '@nestjs/common';
import {
  OAuth2M2MTokenProvider, RUNTIME_SETTINGS, RuntimeSettings, VaultClient,
  keycloakTokenEndpoint, writeStructuredLog
} from '@agrikonnect/core-common';

/**
 * Journalisation d'audit CORE-OBS-01 des actes d'exploitation du relais.
 *
 * Sont audités : rejeu manuel, annulation, et les bascules automatiques en DLQ.
 * Le transport est identique aux autres services (M2M `core_obs_01.ingest`,
 * secret lu dans Vault KV v2 — aucun secret en workspace).
 *
 * L'audit ne bloque jamais une opération déjà committée : l'événement Outbox
 * reste la source de vérité durable. Un échec d'audit est journalisé et
 * retourné, jamais silencieux.
 */
@Injectable()
export class RelayAuditTrail {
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
    idempotencyKey: string;
    payload: Record<string, unknown>;
  }): Promise<{ delivered: boolean; reason?: string }> {
    const endpoint = this.settings.auditEndpoint;
    if (!endpoint || !this.settings.auditClient) return { delivered: false, reason: 'AUDIT_ENDPOINT_ABSENT' };
    try {
      const token = await this.ensureProvider().getToken(this.settings.auditClient.scope);
      // Corps conforme à `AuditRecordCreateDto` de CORE-OBS-01 (schéma réel) :
      // aucun champ n'est inventé, aucun n'est omis parmi les obligatoires.
      const body = {
        auditEventCode: 'CORE-EVT-02.event_relay.operation',
        eventVersion: '1.0.0',
        sourceServiceCode: 'CORE-EVT-02',
        sourceSystemCode: this.settings.serviceName,
        actorType: 'TECHNICAL',
        actorReference: input.identitySubject.slice(0, 200),
        actionCode: input.actionCode,
        resourceType: input.resourceType,
        resourceReference: input.resourceReference,
        result: 'SUCCESS',
        correlationId: input.correlationId,
        occurredAt: new Date().toISOString(),
        eventData: input.payload
      };
      const response = await fetch(`${endpoint.replace(/\/$/, '')}/api/v1/audit-records`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
          // CORE-OBS-01 exige une clé d'idempotence sur la création d'un
          // enregistrement d'audit (protection contre un rejeu réseau).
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
        return { delivered: false, reason: `HTTP_${response.status}` };
      }
      return { delivered: true };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      writeStructuredLog({
        level: 'WARN', service: this.settings.serviceName, environment: this.settings.environment,
        instance: `${this.settings.serviceName}-${process.pid}`, operation: 'audit_ingest',
        outcome: 'FAILURE', message: `Audit indisponible : ${reason}`, errorCode: 'AUDIT_UNAVAILABLE'
      });
      return { delivered: false, reason };
    }
  }
}
