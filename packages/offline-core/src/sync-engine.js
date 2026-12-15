// ============================================================================
// MOTEUR DE SYNCHRONISATION — centralisé, agnostique du stockage.
//
// Le même code tourne dans le navigateur (IndexedDB) et dans l'application
// mobile (SQLite via react-native). Le stockage est injecté : le moteur ne
// connaît ni IndexedDB ni SQLite, il connaît les opérations et les états.
//
// Responsabilités (cahier des charges §5) :
//   détecter le retour de connexion · identifier les opérations en attente ·
//   vérifier leur validité · envoyer au backend · recevoir les confirmations ·
//   mettre à jour le local · gérer erreurs et réessais · résoudre les conflits.
// ============================================================================
import { SYNC_STATES, canTransition, ENTITIES } from './contracts.js';
import { toWire, isOrphaned } from './operation.js';
import { nextDelay, shouldRetry, DEFAULT_RETRY } from './retry.js';

export class SyncEngine {
  /**
   * @param {object} deps
   * @param {object} deps.store        stockage local (voir interface ci-dessous)
   * @param {object} deps.transport    client HTTP vers Supabase
   * @param {object} [deps.clock]      { now(): number }
   * @param {object} [deps.retry]      politique de réessai
   * @param {(e:object)=>void} [deps.onEvent] journal d'événements
   */
  constructor({ store, transport, clock = { now: () => Date.now() }, retry = DEFAULT_RETRY, onEvent = () => {} }) {
    this.store = store;
    this.transport = transport;
    this.clock = clock;
    this.retry = retry;
    this.onEvent = onEvent;
    this.running = false;
    this.abortRequested = false;
    this._runToken = 0;
  }

  // --- Interface attendue du stockage ---------------------------------------
  //   listPending(): Promise<Operation[]>            état ≠ SYNCED
  //   put(op): Promise<void>
  //   get(opId): Promise<Operation|null>
  //   all(): Promise<Operation[]>
  //   applyServerRecord(entity, record): Promise<void>
  //   recordConflict(entry): Promise<void>
  //   markSynced(opId, serverVersion, syncedAt): Promise<void>
  //   setCursor(serverTime): Promise<void>
  //   getCursor(): Promise<string|null>
  //   stats(): Promise<{pending, synced, failed, conflicts}>
  // --------------------------------------------------------------------------

  /** Transition d'état contrôlée — aucune transition sauvage. */
  async transition(operation, to, patch = {}) {
    if (!canTransition(operation.state, to)) {
      throw new Error(`transition interdite: ${operation.state} -> ${to} (op ${operation.opId})`);
    }
    const next = { ...operation, ...patch, state: to };
    await this.store.put(next);
    this.onEvent({ type: 'state', opId: next.opId, from: operation.state, to });
    return next;
  }

  /**
   * Enregistre une nouvelle opération après une saisie hors-ligne.
   * Elle part directement en PENDING_SYNC : rien n'est « synchronisé »
   * tant que le serveur n'a pas répondu.
   */
  async enqueue(operation) {
    // Idempotent : ré-enregistrer une opération déjà en attente ne doit pas
    // échouer (l'appelant peut rejouer son enregistrement après une coupure).
    if (operation.state === SYNC_STATES.PENDING_SYNC) {
      await this.store.put(operation);
      return operation;
    }
    return this.transition(operation, SYNC_STATES.PENDING_SYNC);
  }

  /**
   * Synchronisation complète : envoi des opérations en attente puis tirage.
   * Retourne un rapport exploitable par l'interface.
   */
  async sync({ manual = false } = {}) {
    if (this.running) return { skipped: true, reason: 'déjà en cours' };
    const token = ++this._runToken;
    this.running = true;
    this.abortRequested = false;

    const report = { manual, sent: 0, applied: 0, duplicate: 0, conflicts: 0, failed: 0, pulled: 0, aborted: false };

    try {
      const pending = (await this.store.listPending())
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));

      if (pending.length > 0) {
        const ready = [];
        for (const op of pending) {
          if (op.state === SYNC_STATES.LOCAL_ONLY) {
            ready.push(await this.transition(op, SYNC_STATES.PENDING_SYNC));
          } else if (isOrphaned(op)) {
            // Reprise d'une synchronisation interrompue : l'application a été
            // fermée (ou le processus tué) alors qu'un envoi était en cours.
            // L'opération porte encore SYNCING mais plus personne ne l'envoie.
            // On la remet en file. Le rejeu est sans danger : côté serveur,
            // l'op_id est unique et un renvoi donne DUPLICATE, pas un doublon.
            // L'état SYNCING n'allait donc pas de soi : il fallait l'inclure
            // dans listPending() (voir operation.js) pour qu'elle réapparaisse ici.
            this.onEvent({ type: 'resumed', opId: op.opId });
            ready.push(await this.transition(
              await this.transition(op, SYNC_STATES.PENDING_SYNC), SYNC_STATES.SYNCING,
            ));
          } else if (op.state === SYNC_STATES.SYNC_FAILED) {
            // Reprise : une opération en échec repart en attente puis en envoi.
            ready.push(await this.transition(await this.transition(op, SYNC_STATES.PENDING_SYNC), SYNC_STATES.SYNCING));
          } else {
            ready.push(op);
          }
        }

        for (const op of ready) {
          if (this.abortRequested) { report.aborted = true; break; }

          const syncing = op.state === SYNC_STATES.SYNCING
            ? op
            : await this.transition(op, SYNC_STATES.SYNCING);
          let result;
          try {
            result = await this.transport.push([toWire(syncing)]);
            report.sent++;
          } catch (err) {
            const attempt = (op.attempts ?? 0) + 1;
            const willRetry = shouldRetry(attempt, err, this.retry);
            await this.transition(syncing, SYNC_STATES.SYNC_FAILED, {
              attempts: attempt,
              lastError: { message: err.message, kind: err.kind ?? 'unknown', at: new Date().toISOString() },
            });
            if (willRetry) {
              await this.backoff(attempt);
            }
            report.failed++;
            this.onEvent({ type: 'sync_error', opId: op.opId, message: err.message, willRetry });
            continue;
          }

          const outcome = result?.results?.[0] ?? { status: 'REJECTED', reason: 'réponse vide' };
          await this.applyOutcome(syncing, outcome, report);
        }
      }

      // Tirage : récupérer ce que les autres appareils ont produit.
      // Une panne ici ne doit pas invalider le rapport d'envoi déjà établi,
      // et surtout ne rien marquer comme synchronisé.
      try {
        const since = (await this.store.getCursor()) ?? '1970-01-01T00:00:00Z';
        const pulled = await this.transport.pull(since);
        let count = 0;
        for (const [entity, rows] of Object.entries(pulled ?? {})) {
          if (entity === 'server_time' || !Array.isArray(rows)) continue;
          for (const row of rows) {
            await this.store.applyServerRecord(entity, row);
            count++;
          }
        }
        if (pulled?.server_time) await this.store.setCursor(pulled.server_time);
        report.pulled = count;
      } catch (err) {
        report.pullFailed = true;
        report.pullError = err.message;
        this.onEvent({ type: 'pull_error', message: err.message });
      }

      return report;
    } finally {
      // Seule la passe qui a posé le verrou peut le lever : un abandon
      // manuel ne doit jamais laisser le moteur bloqué en « en cours ».
      if (token === this._runToken) {
        this.running = false;
        this.abortRequested = false;
      }
    }
  }

  /** Applique la réponse du serveur pour UNE opération. */
  async applyOutcome(operation, outcome, report = {}) {
    const status = outcome?.status;

    if (status === 'APPLIED') {
      // Entité en ajout seul : la révision fait foi côté serveur.
      const patch = { serverVersion: outcome.server_version ?? outcome.revision_no ?? null };
      if (outcome.revision_group) patch.revisionGroup = outcome.revision_group;
      await this.store.markSynced(operation.opId, patch.serverVersion, new Date().toISOString());
      if (report) report.applied = (report.applied ?? 0) + 1;
      this.onEvent({ type: 'applied', opId: operation.opId });
      return SYNC_STATES.SYNCED;
    }

    if (status === 'DUPLICATE') {
      // Déjà appliquée lors d'une tentative précédente : aucun doublon créé.
      await this.store.markSynced(operation.opId, outcome.server_version ?? null, new Date().toISOString());
      if (report) report.duplicate = (report.duplicate ?? 0) + 1;
      this.onEvent({ type: 'duplicate', opId: operation.opId });
      return SYNC_STATES.SYNCED;
    }

    if (status === 'CONFLICT' || status === 'REJECTED') {
      const isScientific = ENTITIES[operation.entity]?.strategy === 'append';
      const entry = {
        opId: operation.opId,
        entity: operation.entity,
        entityId: operation.entityId,
        reason: outcome.reason ?? status,
        baseVersion: operation.baseVersion,
        serverVersion: outcome.server_version ?? null,
        clientPayload: operation.payload,
        serverPayload: outcome.server_payload ?? null,
        deviceId: operation.deviceId,
        detectedAt: new Date().toISOString(),
        requiresHumanDecision: isScientific || outcome.reason === 'VERSION_MISMATCH',
      };
      await this.store.recordConflict(entry);
      await this.transition(operation, SYNC_STATES.CONFLICT, {
        lastError: { message: outcome.reason ?? status, kind: 'conflict', at: new Date().toISOString() },
      });
      if (report) report.conflicts = (report.conflicts ?? 0) + 1;
      this.onEvent({ type: 'conflict', opId: operation.opId, reason: entry.reason });
      return SYNC_STATES.CONFLICT;
    }

    // Statut inconnu : ne jamais prétendre que c'est synchronisé.
    await this.transition(operation, SYNC_STATES.SYNC_FAILED, {
      lastError: { message: `statut serveur inattendu: ${status}`, kind: 'protocol', at: new Date().toISOString() },
    });
    if (report) report.failed = (report.failed ?? 0) + 1;
    return SYNC_STATES.SYNC_FAILED;
  }

  async backoff(attempt) {
    const delay = nextDelay(attempt, this.retry);
    this.onEvent({ type: 'backoff', attempt, delayMs: delay });
    await new Promise((resolve) => setTimeout(resolve, Math.min(delay, 50)));
    // Plafonné dans le moteur : la vraie attente est pilotée par le planificateur
    // de l'application (voir sync-state.js), pour ne pas bloquer l'interface.
  }

  /**
   * Coupure demandée (perte de réseau détectée, déconnexion, fermeture).
   * Les opérations en cours repasseront en attente : reprise au retour.
   */
  abort() {
    this.abortRequested = true;
  }

  /**
   * Déblocage d'urgence : utilisé par l'interface quand l'utilisateur coupe
   * brutalement l'application, et par les tests. Sans cela, une exception
   * sortie du chemin normal pourrait laisser le moteur verrouillé.
   */
  reset() {
    this.running = false;
    this.abortRequested = false;
    this._runToken++;
    this.onEvent({ type: 'reset' });
  }

  /** Reprise d'une opération après résolution de son conflit. */
  async requeue(opId, overrides = {}) {
    const op = await this.store.get(opId);
    if (!op) throw new Error(`opération introuvable: ${opId}`);
    const next = { ...op, ...overrides, attempts: 0, lastError: null };
    await this.store.put({ ...next, state: SYNC_STATES.PENDING_SYNC });
    this.onEvent({ type: 'requeued', opId });
    return next;
  }
}
