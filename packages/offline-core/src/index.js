// ============================================================================
// @agrikonnect/offline-core — point d'entrée.
//
// Partagé à l'identique par l'application Web (React/PWA) et l'application
// Mobile (React Native). Une seule définition des contrats, des états et des
// règles. Les différences entre les deux plateformes se limitent au stockage
// et au transport, injectés à la construction du moteur.
// ============================================================================
export {
  SYNC_STATES, SYNC_STATE_VALUES, SYNC_TRANSITIONS, canTransition,
  STRATEGY, ENTITIES, ENTITY_NAMES, AREAS, OFFLINE_MANIFEST,
  ContractError, validatePayload, withDefaults,
} from './contracts.js';

export { newOpId, buildOperation, toWire, isScientific, isPending, isOrphaned } from './operation.js';

export { DEFAULT_RETRY, nextDelay, shouldRetry, isFatal } from './retry.js';

export {
  RESOLUTION, autoResolve, mergeFields, toRevision, describeResolution,
} from './merge.js';

export { SyncEngine } from './sync-engine.js';

export { createSyncStatus, createScheduler } from './sync-state.js';
