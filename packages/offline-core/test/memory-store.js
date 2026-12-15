// Stockage en mémoire conforme à l'interface attendue par le moteur.
// Sert aux tests du moteur. Les applications réelles utilisent IndexedDB (Web)
// et SQLite (Mobile) derrière la même interface.
import { SYNC_STATES, isPending } from '../src/index.js';

export function createMemoryStore(initial = []) {
  const ops = new Map(initial.map((o) => [o.opId, { ...o }]));
  const records = new Map();
  const conflicts = [];
  let cursor = null;

  return {
    async listPending() {
      return [...ops.values()].filter((o) => isPending(o)).map((o) => ({ ...o }));
    },
    async all() { return [...ops.values()].map((o) => ({ ...o })); },
    async get(opId) { const o = ops.get(opId); return o ? { ...o } : null; },
    async put(op) { ops.set(op.opId, { ...op }); },
    async markSynced(opId, serverVersion) {
      const o = ops.get(opId);
      if (!o) return;
      ops.set(opId, { ...o, state: SYNC_STATES.SYNCED, serverVersion, syncedAt: new Date().toISOString() });
    },
    async applyServerRecord(entity, row) {
      const key = `${entity}:${row.id}`;
      records.set(key, { ...row, __entity: entity });
    },
    async recordConflict(entry) { conflicts.push(entry); },
    async setCursor(t) { cursor = t; },
    async getCursor() { return cursor; },
    async stats() {
      const list = [...ops.values()];
      return {
        pending: list.filter((o) => isPending(o)).length,
        synced: list.filter((o) => o.state === SYNC_STATES.SYNCED).length,
        failed: list.filter((o) => o.state === SYNC_STATES.SYNC_FAILED).length,
        conflicts: list.filter((o) => o.state === SYNC_STATES.CONFLICT).length,
      };
    },
    // Accès de test
    _records: records,
    _conflicts: conflicts,
    _ops: ops,
  };
}
