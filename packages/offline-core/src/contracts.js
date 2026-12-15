// ============================================================================
// CONTRATS DE DONNÉES — source unique de vérité, partagée Web + Mobile.
//
// Exigence du cahier des charges (§12) : « Les deux applications utiliseront
// les mêmes règles métier et les mêmes contrats de données afin de garantir
// leur cohérence. »
//
// Ce fichier est la SEULE définition des entités. Le Web et le Mobile
// l'importent ; aucun des deux ne redéfinit une forme de donnée.
// ============================================================================

/** États de synchronisation — liste fermée, imposée par le cahier des charges §5. */
export const SYNC_STATES = Object.freeze({
  LOCAL_ONLY: 'LOCAL_ONLY',
  PENDING_SYNC: 'PENDING_SYNC',
  SYNCING: 'SYNCING',
  SYNCED: 'SYNCED',
  SYNC_FAILED: 'SYNC_FAILED',
  CONFLICT: 'CONFLICT',
});

export const SYNC_STATE_VALUES = Object.freeze(Object.values(SYNC_STATES));

/** Transitions autorisées. Toute autre transition est un défaut. */
export const SYNC_TRANSITIONS = Object.freeze({
  LOCAL_ONLY: ['PENDING_SYNC'],
  PENDING_SYNC: ['SYNCING', 'LOCAL_ONLY'],
  // SYNCING -> PENDING_SYNC : reprise d'une synchronisation interrompue.
  // Si l'application est fermée, le processus tué ou le réseau coupé au milieu
  // d'un envoi, l'opération reste SYNCING en base locale sans personne pour
  // la terminer. Sans cette transition, elle était définitivement perdue :
  // invisible, jamais renvoyée, jamais signalée. Le rejeu est sûr — l'op_id
  // est unique et un second envoi donne DUPLICATE côté serveur, jamais un
  // doublon. Constaté par test, corrigé ici.
  SYNCING: ['SYNCED', 'SYNC_FAILED', 'CONFLICT', 'PENDING_SYNC'],
  SYNC_FAILED: ['PENDING_SYNC', 'CONFLICT'],
  SYNCED: ['PENDING_SYNC'],
  CONFLICT: ['SYNCED', 'PENDING_SYNC'],
});

export function canTransition(from, to) {
  return (SYNC_TRANSITIONS[from] ?? []).includes(to);
}

/**
 * Stratégies de résolution :
 *  - `append`    : entité scientifique, jamais écrasée. Une correction crée
 *                  une nouvelle révision (revision_group + revision_no).
 *  - `versioned` : entité éditable, protégée par contrôle de version
 *                  optimiste ; divergence => CONFLICT (jamais d'écrasement).
 */
export const STRATEGY = Object.freeze({ APPEND: 'append', VERSIONED: 'versioned' });

/**
 * Catalogue des entités. `fields` = colonnes autorisées dans un payload.
 * Toute clé inconnue est rejetée avant l'envoi : le contrat est vérifié
 * côté client ET côté serveur (défense en profondeur).
 */
export const ENTITIES = Object.freeze({
  agricultural_records: {
    strategy: STRATEGY.VERSIONED,
    area: 'agriculture',
    label: 'Fiche agricole',
    fields: ['name', 'crop', 'plot_ref', 'area_hectares', 'notes', 'status'],
    required: ['name'],
    defaults: { status: 'draft' },
  },
  agricultural_activities: {
    strategy: STRATEGY.VERSIONED,
    area: 'agriculture',
    label: 'Activité agricole',
    fields: ['record_id', 'activity_type', 'performed_at', 'details'],
    required: ['record_id', 'activity_type'],
    defaults: {},
  },
  inspection_missions: {
    strategy: STRATEGY.VERSIONED,
    area: 'inspection',
    label: 'Mission d\'inspection',
    fields: ['title', 'site_name', 'planned_at', 'status', 'notes'],
    required: ['title'],
    defaults: { status: 'planned' },
  },
  inspection_measurements: {
    strategy: STRATEGY.APPEND,
    area: 'inspection',
    label: 'Mesure d\'inspection',
    fields: [
      'mission_id', 'revision_group', 'instrument', 'depth_cm', 'value', 'unit',
      'gps_lat', 'gps_lng', 'gps_accuracy_m', 'photo_refs', 'observations', 'measured_at',
    ],
    required: ['mission_id', 'instrument', 'value', 'unit'],
    defaults: {},
  },
  geo_observations: {
    strategy: STRATEGY.APPEND,
    area: 'geospatial',
    label: 'Observation géolocalisée',
    fields: ['kind', 'lat', 'lng', 'accuracy_m', 'geometry', 'layer_id', 'payload', 'observed_at', 'revision_group'],
    required: ['kind'],
    defaults: { kind: 'point' },
  },
  academic_documents: {
    strategy: STRATEGY.VERSIONED,
    area: 'academia',
    label: 'Document académique',
    fields: ['title', 'doc_type', 'body', 'storage_path'],
    required: ['title'],
    defaults: { doc_type: 'note' },
  },
  reports: {
    strategy: STRATEGY.VERSIONED,
    area: 'reports',
    label: 'Rapport',
    fields: ['title', 'report_type', 'content', 'status'],
    required: ['title'],
    defaults: { report_type: 'inspection', status: 'draft' },
  },
  /**
   * COMP-05 (CORE-COM-01) — message envoyé hors ligne (ajout seul).
   * Nom identique à l'entité du registre serveur `core_offline_sync`
   * (`sync_entity_registry`, propriétaire core-com-01). L'opération porte
   * `opId = localTempId` : le serveur dédoublonne par cet identifiant.
   * Aucun contenu n'est journalisé côté DB_02 (empreinte seule).
   */
  'comm.message': {
    strategy: STRATEGY.APPEND,
    area: 'communication',
    label: 'Message',
    fields: ['conversation_id', 'body', 'attachments'],
    required: ['conversation_id'],
    defaults: { body: '', attachments: [] },
  },
});

export const ENTITY_NAMES = Object.freeze(Object.keys(ENTITIES));

/** Les 6 areas du cahier des charges, avec les entités qui les servent. */
export const AREAS = Object.freeze({
  users: { label: 'Gestion des utilisateurs', entities: [] },
  agriculture: { label: 'Collecte des données agricoles', entities: ['agricultural_records', 'agricultural_activities'] },
  inspection: { label: 'Inspection des sols et sous-sols', entities: ['inspection_missions', 'inspection_measurements'] },
  geospatial: { label: 'Géospatial et SIG', entities: ['geo_observations'] },
  academia: { label: 'Académia', entities: ['academic_documents'] },
  reports: { label: 'Rapports', entities: ['reports'] },
  communication: { label: 'Communication (COMP-05)', entities: ['comm.message'] },
});

// --- Manifeste hors-ligne : quoi télécharger avant de partir sur le terrain --
export const OFFLINE_MANIFEST = Object.freeze({
  version: 1,
  areas: {
    users: { session: true, profile: true, permissions: true },
    agriculture: { reference: ['farms', 'plots', 'crops'], cacheDays: 30 },
    inspection: { instruments: true, protocols: true, cacheDays: 30 },
    geospatial: { mapTiles: true, layers: true, maxBytes: 80 * 1024 * 1024, tileZoom: [8, 16] },
    academia: { documents: true, maxBytes: 40 * 1024 * 1024 },
    reports: { templates: true },
  },
});

/** Erreur de contrat — levée avant tout envoi réseau. */
export class ContractError extends Error {
  constructor(entity, message) {
    super(`[${entity}] ${message}`);
    this.name = 'ContractError';
    this.entity = entity;
  }
}

/**
 * Valide un payload contre le contrat de son entité.
 * @returns {{ok: boolean, errors: string[]}}
 */
export function validatePayload(entity, payload) {
  const def = ENTITIES[entity];
  if (!def) return { ok: false, errors: [`entité inconnue: ${entity}`] };
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, errors: ['le payload doit être un objet'] };
  }

  const errors = [];
  for (const key of Object.keys(payload)) {
    if (!def.fields.includes(key)) errors.push(`champ inconnu: ${key}`);
  }
  for (const key of def.required) {
    const v = payload[key];
    if (v === undefined || v === null || v === '') errors.push(`champ requis manquant: ${key}`);
  }
  return { ok: errors.length === 0, errors };
}

/** Applique les valeurs par défaut sans muter l'entrée. */
export function withDefaults(entity, payload) {
  const def = ENTITIES[entity];
  if (!def) throw new ContractError(entity, 'entité inconnue');
  return { ...def.defaults, ...payload };
}
