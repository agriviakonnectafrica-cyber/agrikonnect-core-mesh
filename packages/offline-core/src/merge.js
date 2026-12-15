// ============================================================================
// RÉSOLUTION DES CONFLITS
//
// Règle cardinale (cahier des charges §6) : les données scientifiques,
// géospatiales et les mesures d'inspection ne sont JAMAIS écrasées
// silencieusement. Toute collision sur ces entités exige une décision humaine.
//
// Pour les entités éditables, trois issues :
//   - client   : la version locale est retenue (elle part en nouvelle op.)
//   - server   : la version serveur est retenue (l'op. locale est abandonnée)
//   - merged   : fusion champ par champ, décidée explicitement
// Et pour les entités scientifiques :
//   - revision : la correction devient une NOUVELLE révision (append)
// ============================================================================
import { ENTITIES, STRATEGY, SYNC_STATES } from './contracts.js';

export const RESOLUTION = Object.freeze({
  CLIENT: 'client',
  SERVER: 'server',
  MERGED: 'merged',
  REVISION: 'revision',
  MANUAL: 'manual',
});

/**
 * Résolution automatique des cas simples. Ne décide JAMAIS seule sur une
 * entité scientifique : elle renvoie MANUAL.
 *
 * Cas simple reconnu :
 *   - le serveur n'a pas bougé depuis la base locale (serverVersion === baseVersion)
 *     => le client gagne, l'opération est rejouable sans risque.
 */
export function autoResolve({ entity, clientOperation, serverRecord }) {
  const def = ENTITIES[entity];
  if (!def) return { resolution: RESOLUTION.MANUAL, reason: 'entité inconnue' };

  if (def.strategy === STRATEGY.APPEND) {
    return {
      resolution: RESOLUTION.MANUAL,
      reason: 'donnée scientifique : jamais d\'écrasement, aucune résolution automatique',
    };
  }

  const base = clientOperation?.baseVersion ?? null;
  const serverVersion = serverRecord?.version ?? null;

  if (serverVersion === null) return { resolution: RESOLUTION.MANUAL, reason: 'enregistrement serveur introuvable' };
  if (base === null) return { resolution: RESOLUTION.MANUAL, reason: 'version de base inconnue' };

  // Le serveur n'a pas avancé : plus de conflit réel, le client peut repartir.
  if (serverVersion === base) {
    return { resolution: RESOLUTION.CLIENT, reason: 'le serveur n\'a pas avancé depuis la base locale' };
  }

  // Le serveur a avancé d'une seule version et le client ne modifie que des
  // champs que le serveur n'a pas touchés : fusion sans perte possible.
  return { resolution: RESOLUTION.MANUAL, reason: 'modification concurrente : arbitrage requis' };
}

/**
 * Fusion champ par champ explicite. Aucun champ n'est écrasé sans décision.
 * @param {object} serverRecord
 * @param {object} clientPayload
 * @param {string[]} takeClientFields champs pour lesquels le client fait foi
 */
export function mergeFields(serverRecord, clientPayload, takeClientFields) {
  const out = { ...serverRecord };
  for (const field of takeClientFields) {
    if (!(field in clientPayload)) continue;
    if (ENTITIES[serverRecord.__entity]?.strategy === STRATEGY.APPEND) continue;
    out[field] = clientPayload[field];
  }
  return out;
}

/**
 * Prépare la résolution d'un conflit scientifique par révision.
 * Retourne une nouvelle opération de type `create` portant le même
 * revision_group, avec une valeur corrigée. L'original n'est pas modifié.
 */
export function toRevision(clientOperation, correction, newOpId) {
  const def = ENTITIES[clientOperation.entity];
  if (!def || def.strategy !== STRATEGY.APPEND) {
    throw new Error(`toRevision ne s'applique qu'aux entités scientifiques (reçu: ${clientOperation.entity})`);
  }
  const group = clientOperation.payload?.revision_group ?? clientOperation.entityId;
  return {
    ...clientOperation,
    opId: newOpId,
    kind: 'create',
    entityId: correction.entityId ?? clientOperation.entityId,
    baseVersion: null,
    payload: {
      ...clientOperation.payload,
      ...correction.payload,
      revision_group: group,
    },
    state: SYNC_STATES.PENDING_SYNC,
    attempts: 0,
    lastError: null,
  };
}

/**
 * Décrit la décision pour la trace d'audit (qui, quoi, pourquoi).
 */
export function describeResolution({ entity, resolution, actor, note }) {
  return {
    entity,
    resolution,
    actor: actor ?? null,
    note: note ?? null,
    decidedAt: new Date().toISOString(),
    silent: false, // par construction : aucune résolution n'est silencieuse
  };
}
