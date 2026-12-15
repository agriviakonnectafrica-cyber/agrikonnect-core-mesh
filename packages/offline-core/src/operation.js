// ============================================================================
// OPÉRATION — unité de travail hors-ligne.
//
// Toute écriture, même hors connexion, devient une opération journalisée
// possédant : identifiant unique, état de synchronisation, horodatage,
// utilisateur et appareil d'origine (cahier des charges §5 et §6).
// ============================================================================
import { SYNC_STATES, ENTITIES, validatePayload, withDefaults, ContractError } from './contracts.js';

/**
 * Identifiant unique d'opération — UUID v4.
 *
 * Pourquoi UUID : il doit être unique entre appareils qui ne se sont jamais
 * parlés. Un compteur local ne suffit pas. `crypto.randomUUID()` n'existe
 * qu'en contexte sécurisé (https, localhost) : un repli explicite construit
 * le même format ailleurs, notamment sur d'anciens WebView Android.
 */
export function newOpId(random = Math.random) {
  const c = globalThis.crypto;
  if (c?.randomUUID && random === Math.random) return c.randomUUID();

  const bytes = new Uint8Array(16);
  if (c?.getRandomValues && random === Math.random) {
    c.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(random() * 256) & 0xff;
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variante RFC 4122
  const h = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Construit une opération prête à être stockée localement.
 * Lève ContractError si le payload viole le contrat — AVANT tout envoi.
 */
export function buildOperation({
  entity, kind, entityId, payload, baseVersion = null,
  userId, deviceId, createdAt = new Date().toISOString(), opId,
}) {
  const def = ENTITIES[entity];
  if (!def) throw new ContractError(entity, 'entité inconnue');
  if (kind !== 'create' && kind !== 'update') {
    throw new ContractError(entity, `type d'opération invalide: ${kind}`);
  }
  if (def.strategy === 'append' && kind === 'update') {
    throw new ContractError(
      entity,
      'entité scientifique en ajout seul : une correction crée une nouvelle révision, elle ne modifie pas'
    );
  }
  if (kind === 'update' && (baseVersion === null || baseVersion === undefined)) {
    throw new ContractError(entity, 'baseVersion est obligatoire pour une mise à jour (contrôle de version)');
  }
  if (!entityId) throw new ContractError(entity, 'entityId obligatoire');
  if (!userId) throw new ContractError(entity, 'userId obligatoire (traçabilité)');

  const complete = withDefaults(entity, payload ?? {});
  const check = validatePayload(entity, complete);
  if (!check.ok) throw new ContractError(entity, check.errors.join(' ; '));

  return {
    opId: opId ?? newOpId(),
    entity,
    kind,
    entityId,
    baseVersion: kind === 'create' ? null : baseVersion,
    payload: complete,
    state: SYNC_STATES.LOCAL_ONLY,
    userId,
    deviceId: deviceId ?? null,
    createdAt,
    attempts: 0,
    lastError: null,
    serverVersion: null,
    syncedAt: null,
  };
}

/** Forme envoyée au backend : aucun champ local superflu. */
export function toWire(operation) {
  return {
    op_id: operation.opId,
    entity: operation.entity,
    entity_id: operation.entityId,
    kind: operation.kind,
    base_version: operation.baseVersion,
    device_id: operation.deviceId,
    payload: operation.payload,
  };
}

export const isScientific = (entity) => ENTITIES[entity]?.strategy === 'append';

/** Le serveur est seul juge : rien n'est « synchronisé » avant sa réponse. */
export function isPending(operation) {
  return [
    SYNC_STATES.LOCAL_ONLY,
    SYNC_STATES.PENDING_SYNC,
    SYNC_STATES.SYNC_FAILED,
    // SYNCING fait partie des états à traiter : une opération qui était en
    // cours d'envoi quand l'application a été fermée, ou quand le réseau est
    // tombé brutalement, reste marquée SYNCING en base locale. Si elle était
    // exclue de cette liste, elle deviendrait invisible pour toujours : ni
    // envoyée, ni signalée, ni supprimée. C'était un défaut réel — une
    // opération perdue en silence, exactement le cas « reprise des
    // synchronisations interrompues » du cahier des charges.
    SYNC_STATES.SYNCING,
  ].includes(operation.state);
}

/**
 * Vrai pour une opération restée en cours d'envoi sans processus derrière
 * elle. `attempts` et `lastError` ne sont écrits que par la branche d'échec
 * du moteur (voir sync-engine.js) : une opération SYNCING qui ne porte ni
 * l'un ni l'autre n'a donc jamais abouti à un échec, elle a été interrompue.
 */
export function isOrphaned(operation) {
  return operation.state === SYNC_STATES.SYNCING
    && !operation.attempts
    && !operation.lastError;
}
