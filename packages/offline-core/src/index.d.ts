/**
 * Déclarations TypeScript de @agrikonnect/offline-core (le code reste en JS ESM).
 * Elles décrivent l'API publique utilisée par les applications Web et Mobile ;
 * toute évolution de src/*.js doit être reportée ici (le typecheck mobile le vérifie).
 */

/** Les 6 états de synchronisation du cahier des charges. */
export type SyncState = 'LOCAL_ONLY' | 'PENDING_SYNC' | 'SYNCING' | 'SYNCED' | 'SYNC_FAILED' | 'CONFLICT';
export declare const SYNC_STATES: Readonly<Record<SyncState, SyncState>>;
export declare const SYNC_STATE_VALUES: readonly SyncState[];
export declare const SYNC_TRANSITIONS: Readonly<Record<SyncState, readonly SyncState[]>>;
export declare function canTransition(from: SyncState, to: SyncState): boolean;

export declare const STRATEGY: Readonly<{ APPEND: 'append'; VERSIONED: 'versioned' }>;

export interface EntityContract {
  readonly strategy: 'append' | 'versioned';
  readonly area: string;
  readonly label: string;
  readonly fields: readonly string[];
  readonly required: readonly string[];
  readonly defaults: Readonly<Record<string, unknown>>;
}
export declare const ENTITIES: Readonly<Record<string, EntityContract>>;
export declare const ENTITY_NAMES: readonly string[];
export declare const AREAS: Readonly<Record<string, { label: string; entities: readonly string[] }>>;
export declare const OFFLINE_MANIFEST: Readonly<{ version: number; areas: Readonly<Record<string, Readonly<Record<string, unknown>>>> }>;

export declare class ContractError extends Error {
  readonly entity: string;
  constructor(entity: string, message: string);
}
export declare function validatePayload(entity: string, payload: unknown): { ok: boolean; errors: string[] };
export declare function withDefaults(entity: string, payload: Record<string, unknown>): Record<string, unknown>;

/** Erreur enregistrée sur une opération (aucune donnée sensible). */
export interface OperationError { message: string; kind: string; at: string }

/** Unité de travail hors ligne. */
export interface Operation {
  opId: string;
  entity: string;
  kind: 'create' | 'update';
  entityId: string;
  baseVersion: number | string | null;
  payload: Record<string, unknown>;
  state: SyncState;
  userId: string;
  deviceId: string | null;
  createdAt: string;
  attempts: number;
  lastError: OperationError | null;
  serverVersion: number | string | null;
  syncedAt: string | null;
  revisionGroup?: string;
}

/** Forme envoyée au serveur. */
export interface WireOperation {
  op_id: string;
  entity: string;
  entity_id: string;
  kind: 'create' | 'update';
  base_version: number | string | null;
  device_id: string | null;
  payload: Record<string, unknown>;
}

export declare function newOpId(random?: () => number): string;
export declare function buildOperation(input: {
  entity: string;
  kind: 'create' | 'update';
  entityId: string;
  payload?: Record<string, unknown>;
  baseVersion?: number | string | null;
  userId: string;
  deviceId?: string | null;
  createdAt?: string;
  opId?: string;
}): Operation;
export declare function toWire(operation: Operation): WireOperation;
export declare function isScientific(entity: string): boolean;
export declare function isPending(operation: Operation): boolean;
export declare function isOrphaned(operation: Operation): boolean;

export interface RetryPolicy { maxAttempts: number; baseDelayMs: number; maxDelayMs: number; jitterRatio: number }
export declare const DEFAULT_RETRY: Readonly<RetryPolicy>;
export declare function nextDelay(attempt: number, policy?: RetryPolicy, random?: () => number): number;
export declare function shouldRetry(attempt: number, error: unknown, policy?: RetryPolicy): boolean;
export declare function isFatal(error: unknown): boolean;

/** Résultat serveur pour UNE opération. */
export interface ServerOutcome {
  status: 'APPLIED' | 'DUPLICATE' | 'CONFLICT' | 'REJECTED' | string;
  reason?: string;
  server_version?: number | string | null;
  revision_no?: number | string | null;
  revision_group?: string;
  server_payload?: unknown;
}

/** Entrée de conflit conservée pour décision. */
export interface ConflictEntry {
  opId: string;
  entity: string;
  entityId: string;
  reason: string;
  baseVersion: number | string | null;
  serverVersion: number | string | null;
  clientPayload: Record<string, unknown>;
  serverPayload: unknown;
  deviceId: string | null;
  detectedAt: string;
  requiresHumanDecision: boolean;
}

/** Interface de stockage attendue par le moteur. */
export interface SyncStore {
  listPending(): Promise<Operation[]>;
  put(op: Operation): Promise<void>;
  get(opId: string): Promise<Operation | null>;
  all(): Promise<Operation[]>;
  applyServerRecord(entity: string, record: unknown): Promise<void>;
  recordConflict(entry: ConflictEntry): Promise<void>;
  markSynced(opId: string, serverVersion: number | string | null, syncedAt: string): Promise<void>;
  setCursor(serverTime: string): Promise<void>;
  getCursor(): Promise<string | null>;
  stats(): Promise<{ pending: number; synced: number; failed: number; conflicts: number }>;
}

/** Interface de transport attendue par le moteur. */
export interface SyncTransport {
  push(operations: WireOperation[]): Promise<{ results: ServerOutcome[] }>;
  pull(since: string): Promise<Record<string, unknown> & { server_time?: string }>;
}

export interface SyncReport {
  manual: boolean;
  sent: number;
  applied: number;
  duplicate: number;
  conflicts: number;
  failed: number;
  pulled: number;
  aborted: boolean;
  pullFailed?: boolean;
  pullError?: string;
  skipped?: boolean;
  reason?: string;
}

export type SyncEvent = { type: string; [cle: string]: unknown };

export declare class SyncEngine {
  constructor(deps: {
    store: SyncStore;
    transport: SyncTransport;
    clock?: { now(): number };
    retry?: RetryPolicy;
    onEvent?: (event: SyncEvent) => void;
  });
  readonly running: boolean;
  transition(operation: Operation, to: SyncState, patch?: Partial<Operation>): Promise<Operation>;
  enqueue(operation: Operation): Promise<Operation>;
  sync(options?: { manual?: boolean }): Promise<SyncReport>;
  applyOutcome(operation: Operation, outcome: ServerOutcome, report?: Partial<SyncReport>): Promise<SyncState>;
  abort(): void;
  reset(): void;
  requeue(opId: string, overrides?: Partial<Operation>): Promise<Operation>;
}

export declare const RESOLUTION: Readonly<Record<string, string>>;
export declare function autoResolve(...args: unknown[]): unknown;
export declare function mergeFields(...args: unknown[]): unknown;
export declare function toRevision(...args: unknown[]): unknown;
export declare function describeResolution(...args: unknown[]): unknown;
export declare function createSyncStatus(...args: unknown[]): unknown;
export declare function createScheduler(...args: unknown[]): unknown;
