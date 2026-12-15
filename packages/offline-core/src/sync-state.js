// ============================================================================
// ÉTAT OBSERVABLE DE LA SYNCHRONISATION
//
// Alimente la signalisation obligatoire du cahier des charges §8 :
//   statut de connexion · statut hors-ligne · opérations en attente ·
//   opérations synchronisées · erreurs · date de la dernière synchronisation.
//
// Indépendant du framework : consommé tel quel par React (Web) et
// React Native (Mobile).
// ============================================================================

export function createSyncStatus(initial = {}) {
  let state = {
    online: initial.online ?? true,
    syncing: false,
    pending: 0,
    synced: 0,
    failed: 0,
    conflicts: 0,
    lastSyncAt: initial.lastSyncAt ?? null,
    lastError: null,
    ...initial,
  };

  const listeners = new Set();
  const emit = () => { for (const l of listeners) l(state); };

  return {
    get() { return state; },

    subscribe(listener) {
      listeners.add(listener);
      listener(state);
      return () => listeners.delete(listener);
    },

    set(patch) {
      state = { ...state, ...patch };
      emit();
      return state;
    },

    /** Résumé lisible pour l'interface. */
    describe() {
      const parts = [];
      parts.push(state.online ? 'En ligne' : 'Hors connexion');
      if (state.syncing) parts.push('synchronisation en cours');
      if (state.pending > 0) parts.push(`${state.pending} opération(s) en attente`);
      if (state.failed > 0) parts.push(`${state.failed} échec(s)`);
      if (state.conflicts > 0) parts.push(`${state.conflicts} conflit(s) à arbitrer`);
      if (state.lastSyncAt) parts.push(`dernière synchro : ${state.lastSyncAt}`);
      else parts.push('jamais synchronisé');
      return parts.join(' · ');
    },

    /** Met à jour depuis les statistiques du stockage local. */
    async refresh(store) {
      const stats = await store.stats();
      return this.set({
        pending: stats.pending,
        synced: stats.synced,
        failed: stats.failed,
        conflicts: stats.conflicts,
      });
    },
  };
}

/**
 * Planificateur de synchronisation automatique.
 * - déclenche au retour de la connexion
 * - déclenche périodiquement quand des opérations attendent
 * - respecte une synchronisation manuelle demandée par l'utilisateur
 */
export function createScheduler({ engine, status, intervalMs = 30_000, setIntervalFn = setInterval, clearIntervalFn = clearInterval }) {
  let handle = null;
  let paused = false;

  const runOnce = async (manual = false) => {
    if (paused && !manual) return null;
    if (!status.get().online && !manual) return null;
    status.set({ syncing: true });
    try {
      const report = await engine.sync({ manual });
      await status.refresh(engine.store);
      status.set({
        syncing: false,
        lastSyncAt: new Date().toISOString(),
        lastError: report?.aborted ? 'synchronisation interrompue' : null,
      });
      return report;
    } catch (err) {
      await status.refresh(engine.store);
      status.set({ syncing: false, lastError: err.message });
      return null;
    }
  };

  return {
    async start() {
      if (handle) return;
      await runOnce(false);
      handle = setIntervalFn(() => { void runOnce(false); }, intervalMs);
    },
    stop() {
      if (handle) { clearIntervalFn(handle); handle = null; }
    },
    syncNow: () => runOnce(true),
    /** Suspend les reprises automatiques (mise en pause, maintenance, test). */
    pause() { paused = true; },
    resume() { paused = false; },
    isPaused: () => paused,
    onConnectivityChange(isOnline) {
      status.set({ online: isOnline });
      if (isOnline) void runOnce(false);
    },
  };
}
