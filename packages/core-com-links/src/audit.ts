/**
 * Lien COMP-05 → COMP-01 : actes d'audit signés HMAC vers CORE-OBS-01.
 *
 * Même modèle que CORE-INT-01 et CORE-PAY-01 (Lots 6 à 8), adapté à CORE-COM :
 *  - transport M2M (`core_obs_01.ingest`) ; le secret du client d'audit est lu
 *    dans Vault KV v2, jamais dans un fichier ni une variable du dépôt ;
 *  - signature HMAC-SHA256 produite par Vault Transit (clé non exportable
 *    `com01-audit-integrity`) sur la forme canonique JCS de l'acte ;
 *  - identifiant de clé (`auditKeyId`, « kid ») = clé + version Transit : la
 *    vérification reste possible après une rotation ;
 *  - `sourceBloc` / `sourceVersion` portés par l'acte ET couverts par la
 *    signature : l'origine ne peut pas être modifiée après coup ;
 *  - charge MINIMALE : identifiants et champs techniques seulement. Toute clé
 *    hors liste blanche est retirée avant signature (aucun contenu de message,
 *    aucun nom, téléphone ni e-mail) ;
 *  - en-tête `idempotency-key` exigé par OBS ;
 *  - un échec d'audit ne bloque jamais l'opération de communication, mais il
 *    est toujours journalisé (jamais silencieux).
 */
import { jcsBytes, OAuth2M2MTokenProvider, uuidV7, writeStructuredLog, type VaultClient } from '@agrikonnect/core-common';

import type { OrigineAppel } from './origine';

/** Code de service accepté par CORE-OBS-01 pour COMP-05. */
export const CODE_SERVICE_COM = 'CORE-COM-01';
/** Clé Vault Transit dédiée à la signature d'audit de CORE-COM. */
export const CLE_TRANSIT_COM = 'com01-audit-integrity';

/** Champs autorisés dans `eventData` : identifiants et techniques uniquement. */
export const CHAMPS_AUTORISES = Object.freeze([
  'auditEventId', 'organizationId', 'conversationId', 'messageId', 'callId', 'statusId', 'deviceId',
  'clientOpId', 'attachmentCount', 'participantCount', 'viaOfflineSync', 'outcome', 'reasonCode',
] as const);

export interface ReglagesAuditCom {
  /** URL de CORE-OBS-01 (ex. http://127.0.0.1:13001). */
  readonly obsEndpoint: string;
  /** Point d'émission des jetons OIDC (Keycloak `.../protocol/openid-connect/token`). */
  readonly tokenEndpoint: string;
  readonly clientId: string;
  readonly scope: string;
  /** Chemin KV v2 du secret M2M du client d'audit. */
  readonly credentialPath: string;
  readonly transitKey?: string;
  readonly serviceName: string;
  readonly environment: string;
  readonly timeoutMs?: number;
}

export interface ActeAuditCom {
  readonly actionCode: string;
  readonly resourceType: string;
  readonly resourceReference: string;
  readonly correlationId: string;
  readonly actorReference: string;
  readonly origine: OrigineAppel;
  readonly result?: 'SUCCESS' | 'FAILURE';
  readonly data?: Readonly<Record<string, unknown>>;
  /**
   * Clé d'idempotence STABLE (ex. dérivée de l'identifiant de l'acte local) :
   * un relais rejoué ou concurrent est dédoublonné par OBS. Défaut : aléatoire.
   */
  readonly idempotencyKey?: string;
  /** Instant réel de l'opération (ISO-8601 avec fuseau). Défaut : maintenant. */
  readonly occurredAt?: string;
}

export interface ResultatAuditCom {
  readonly delivered: boolean;
  readonly auditKeyId: string | null;
  readonly reason?: string;
  readonly auditRecordId?: string;
}

const MOTIF_CODE = /^[a-z][a-z0-9_.]{2,79}$/;
const MOTIF_IDEMPOTENCE = /^[A-Za-z0-9._:-]{8,200}$/;

/** Retire toute clé hors liste blanche et toute valeur non scalaire. */
export function chargeMinimale(data: Readonly<Record<string, unknown>> = {}): Record<string, string | number | boolean> {
  const sortie: Record<string, string | number | boolean> = {};
  for (const cle of CHAMPS_AUTORISES) {
    const valeur = data[cle];
    if (typeof valeur === 'string') sortie[cle] = valeur.slice(0, 128);
    else if (typeof valeur === 'number' && Number.isFinite(valeur)) sortie[cle] = valeur;
    else if (typeof valeur === 'boolean') sortie[cle] = valeur;
  }
  return sortie;
}

/** Forme canonique signée : tout ce qui identifie l'acte, origine comprise. */
export function formeSignee(acte: ActeAuditCom, eventData: Record<string, unknown>): Buffer {
  return jcsBytes({
    sourceServiceCode: CODE_SERVICE_COM,
    actionCode: acte.actionCode,
    resourceType: acte.resourceType,
    resourceReference: acte.resourceReference,
    correlationId: acte.correlationId,
    sourceBloc: acte.origine.sourceBloc,
    sourceVersion: acte.origine.sourceVersion,
    eventData
  });
}

/** Contrat minimal du fournisseur de jetons (remplaçable en test). */
export interface FournisseurJeton {
  getToken(scope?: string): Promise<string>;
}

export class CommAuditEmitter {
  private readonly jetons: FournisseurJeton;

  constructor(
    private readonly reglages: ReglagesAuditCom,
    private readonly vault: Pick<VaultClient, 'transitHmac' | 'readKvV2'>,
    jetons?: FournisseurJeton,
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    this.jetons = jetons ?? new OAuth2M2MTokenProvider(
      reglages.tokenEndpoint, reglages.clientId, vault as VaultClient, reglages.credentialPath
    );
  }

  /** Signe (Vault Transit) puis transmet l'acte à CORE-OBS-01. Ne lève jamais. */
  async emettre(acte: ActeAuditCom): Promise<ResultatAuditCom> {
    if (!MOTIF_CODE.test(acte.actionCode)) {
      return { delivered: false, auditKeyId: null, reason: 'ACTION_CODE_INVALIDE' };
    }
    if (acte.idempotencyKey !== undefined && !MOTIF_IDEMPOTENCE.test(acte.idempotencyKey)) {
      return { delivered: false, auditKeyId: null, reason: 'IDEMPOTENCY_KEY_INVALIDE' };
    }
    if (acte.occurredAt !== undefined && Number.isNaN(Date.parse(acte.occurredAt))) {
      return { delivered: false, auditKeyId: null, reason: 'OCCURRED_AT_INVALIDE' };
    }
    const eventData = { ...chargeMinimale(acte.data), sourceBloc: acte.origine.sourceBloc, sourceVersion: acte.origine.sourceVersion, sourceDeclared: acte.origine.declaree };
    const cle = this.reglages.transitKey ?? CLE_TRANSIT_COM;

    let signature: string;
    let auditKeyId: string;
    try {
      const hmac = await this.vault.transitHmac(cle, formeSignee(acte, eventData));
      signature = hmac.vaultEncoded;
      auditKeyId = `vault-transit:${cle}:v${hmac.keyVersion}`;
    } catch (erreur) {
      this.journaliser('com_audit_sign', 'AUDIT_SIGNING_UNAVAILABLE', erreur);
      return { delivered: false, auditKeyId: null, reason: 'AUDIT_SIGNING_UNAVAILABLE' };
    }

    try {
      const jeton = await this.jetons.getToken(this.reglages.scope);
      const corps = {
        auditEventCode: `${CODE_SERVICE_COM}.communication.${acte.actionCode}`.slice(0, 120),
        eventVersion: '1.0.0',
        sourceServiceCode: CODE_SERVICE_COM,
        sourceSystemCode: this.reglages.serviceName,
        actorType: 'USER',
        actorReference: acte.actorReference.slice(0, 200),
        actionCode: acte.actionCode,
        resourceType: acte.resourceType,
        resourceReference: acte.resourceReference,
        result: acte.result ?? 'SUCCESS',
        correlationId: acte.correlationId,
        occurredAt: acte.occurredAt ? new Date(acte.occurredAt).toISOString() : new Date().toISOString(),
        eventData: { ...eventData, auditSignature: signature, auditSignatureAlgorithm: 'HMAC-SHA256', auditKeyId }
      };
      const reponse = await this.fetchImpl(`${this.reglages.obsEndpoint.replace(/\/$/, '')}/api/v1/audit-records`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${jeton}`, 'idempotency-key': acte.idempotencyKey ?? `com01-audit-${uuidV7()}` },
        body: JSON.stringify(corps),
        signal: AbortSignal.timeout(this.reglages.timeoutMs ?? 10_000)
      });
      if (!reponse.ok) {
        this.journaliser('com_audit_ingest', `HTTP_${reponse.status}`, null);
        return { delivered: false, auditKeyId, reason: `HTTP_${reponse.status}` };
      }
      const enregistre = (await reponse.json().catch(() => ({}))) as { id?: unknown };
      return typeof enregistre.id === 'string'
        ? { delivered: true, auditKeyId, auditRecordId: enregistre.id }
        : { delivered: true, auditKeyId };
    } catch (erreur) {
      this.journaliser('com_audit_ingest', 'AUDIT_UNAVAILABLE', erreur);
      return { delivered: false, auditKeyId, reason: 'AUDIT_UNAVAILABLE' };
    }
  }

  /** Journal structuré : nom de l'erreur seulement, jamais d'URL ni de secret. */
  private journaliser(operation: string, errorCode: string, erreur: unknown): void {
    writeStructuredLog({
      level: 'WARN',
      service: this.reglages.serviceName,
      environment: this.reglages.environment,
      instance: `${this.reglages.serviceName}-${process.pid}`,
      operation,
      outcome: 'FAILURE',
      message: 'Acte d’audit CORE-COM non délivré ; opération de communication non bloquée.',
      errorCode,
      attributes: { errorName: erreur instanceof Error ? erreur.name : 'none' }
    });
  }
}
