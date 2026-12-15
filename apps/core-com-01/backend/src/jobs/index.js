/**
 * Exigences CDC couvertes : NFR-06.
 *
 * Chaque identifiant renvoie à la règle appliquée dans ce fichier ; la preuve
 * exécutable correspondante est référencée dans `tests/` (voir docs/TRACEABILITY.md).
 */
import { prisma } from '../config/prisma.js';
import { env } from '../config/env.js';
import { logger } from '../shared/http/logger.js';
import { notifyMany } from '../shared/events.js';
import { audit } from '../shared/audit.js';
import { moderateurs } from '../ports/directoryPort.js';
import { purgerClesExpirees } from '../middleware/idempotency.js';

/**
 * Tâches planifiées (jobs) — règles du CDC qui ne peuvent pas dépendre d'un
 * appel utilisateur.
 *
 * Principes :
 *  - chaque tâche est **idempotente** : la relancer ne produit pas de doublon ;
 *  - chaque tâche renvoie un compte-rendu (`result`) exposé
 *    dans les journaux et via `listJobs()` (observabilité, pas de boîte noire) ;
 *  - aucune tâche ne contourne les règles métier : elles délèguent aux services
 *    (`calls.expireRinging`) ou font des écritures conditionnelles, jamais de
 *    suppression physique non prévue ;
 *  - un échec de tâche ne tue pas le processus : il est journalisé et visible.
 */

const DAY_MS = 24 * 3600 * 1000;

const RETENTION_DAYS = Number(process.env.NOTIFICATION_RETENTION_DAYS ?? 90);

/**
 * Notifie les modérateurs et administrateurs (dédupliqué par `dedupeKey`).
 * Utilisé par la supervision : une tâche en échec répété alerte (U-M5-4).
 */
const notifyModerators = async (event) => {
  // Annuaire de communication : rôles de modération transmis par la source d'identité.
  return notifyMany(await moderateurs({ take: 50 }), event);
};

export const JOBS = {
  /*
   * Périmètre : Push, Messagerie & SMS, Appels audio, Synchronisation Offline.
   * Aucune tâche des anciens modules métier V1 (annonces, commandes, litiges,
   * data room, clés d'API, capteurs, satellite, alertes agronomiques, rapports,
   * fermes) n'est planifiée ici.
   */
  /**
   * Appels audio — sonneries échues → appels / invitations manqués.
   * Complément du mode paresseux (chaque lecture d'appel expire déjà ce qui
   * doit l'être, y compris quand les tâches sont désactivées en production).
   */
  'calls.expireRinging': {
    description: 'Marque comme manqués les appels audio dont la sonnerie a expiré',
    intervalMs: 60 * 1000,
    run: async () => {
      if (env.CALLS_ENABLED !== 'true') return { skipped: 'CALLS_ENABLED=false' };
      const { expirerSonneries } = await import("../modules/calls/calls.service.js");
      return expirerSonneries();
    },
  },

  /**
   * I7 — purge des clés d'idempotence expirées (24 h) de CETTE application
   * (portées `comm.*` : appels, conversations, groupes). Les clés des autres
   * services de la base partagée ne sont jamais touchées.
   */
  /**
   * COMP-05 → COMP-01 : relais des actes d'audit COMMITÉS vers CORE-OBS-01,
   * signés HMAC (Vault Transit) avec leur origine Bloc/version. Idempotent
   * (clé stable par acte). Inactif tant que CORE_AUDIT_PROVIDER=none.
   */
  'audit.relayToObs': {
    description: 'Relaie l’audit local signé vers CORE-OBS-01 (COMP-01)',
    intervalMs: 30 * 1000,
    run: async () => {
      if (env.CORE_AUDIT_PROVIDER !== 'core_obs_01') return { skipped: 'CORE_AUDIT_PROVIDER=none' };
      const { liensCoreMesh } = await import('../ports/coreMeshLinksPort.js');
      const charges = liensCoreMesh();
      if (!charges) return { skipped: 'liens CORE-MESH non chargés' };
      const { relayerAuditVersObs } = await import('../shared/relaisAuditObs.js');
      return relayerAuditVersObs({ db: prisma, emetteur: charges.liens.audit, origineParDefaut: charges.liens.origineParDefaut });
    },
  },

  'idempotency.purge': {
    description: 'Supprime les clés d’idempotence expirées (portées comm.*)',
    intervalMs: DAY_MS,
    run: async () => purgerClesExpirees(),
  },

  /**
   * Statuts éphémères — suppression des statuts dont `expiresAt` est passé,
   * de leurs vues (cascade) et de leurs médias dans le stockage. Complète la
   * purge à la volée de `GET /statuses` ; la lecture filtre déjà `expiresAt`,
   * la visibilité ne dépend donc jamais de cette tâche.
   */
  'status.purgeExpired': {
    description: 'Supprime les statuts expirés (24 h), leurs vues et leurs médias',
    intervalMs: 5 * 60 * 1000,
    run: async () => {
      const { purgerStatutsExpires } = await import('../modules/status/status.service.js');
      return purgerStatutsExpires();
    },
  },

  'notifications.purge': {
    description: 'Supprime les notifications lues au-delà de la durée de rétention',
    intervalMs: DAY_MS,
    run: async () => {
      const cutoff = new Date(Date.now() - RETENTION_DAYS * DAY_MS);
      const deleted = await prisma.notification.deleteMany({
        where: { readAt: { not: null, lt: cutoff } },
      });
      return {
        deleted: deleted.count ?? 0,
        retentionDays: RETENTION_DAYS,
        // Les notifications non lues ne sont jamais supprimées automatiquement.
        unreadKept: true,
      };
    },
  },
};

/** Statistiques d'exécution en mémoire (exposées à l'administration). */
const stats = new Map();
const running = new Set();
/**
 * Tâches en pause (M5 U-M5-2 : pause/reprise, palier 2 côté route).
 * Une tâche en pause n'est ni planifiée ni déclençable manuellement tant
 * qu'elle n'est pas reprise — l'oubli d'une pause est visible dans
 * `listJobs()` et dans les alertes de supervision.
 */
const paused = new Set();

/**
 * File d'exécution unique : une seule tâche à la fois dans ce processus.
 *
 * Chaque tâche garde une connexion pour la transaction qui porte son verrou
 * consultatif, et `job.run()` en demande d'autres au même pool. Lancées
 * ensemble (11 au démarrage), elles prenaient toutes les connexions du pool
 * (`connection_limit`) puis attendaient chacune une connexion libre : blocage
 * mutuel, « Timed out fetching a new connection from the connection pool ».
 * En file, une tâche occupe au plus 2 connexions et les requêtes HTTP gardent
 * le reste. Le verrou consultatif protège toujours contre un autre processus.
 */
let fileTaches = Promise.resolve();
const enFileUnique = (executer) => {
  const tour = fileTaches.then(executer, executer);
  fileTaches = tour.catch(() => {});
  return tour;
};

/** Seuil d'alerte : après N échecs consécutifs, les administrateurs sont notifiés (U-M5-4). */
const JOB_ALERT_FAILURES = Number(process.env.JOB_ALERT_FAILURES ?? 3);

export const listJobs = () =>
  Object.entries(JOBS).map(([name, job]) => {
    const s = stats.get(name);
    const estPause = paused.has(name);
    // Prochaine échéance estimée = dernier passage + cadence (le planificateur
    // est un intervalle, pas un cron : aucune date n'est stockée côté timer).
    const nextRunAt =
      !estPause && s?.lastRunAt ? new Date(new Date(s.lastRunAt).getTime() + job.intervalMs).toISOString() : null;
    return {
      name,
      description: job.description,
      intervalMs: job.intervalMs,
      intervalHuman: `${Math.round(job.intervalMs / 60000)} min`,
      lastRunAt: s?.lastRunAt ?? null,
      lastDurationMs: s?.lastDurationMs ?? null,
      lastOk: s?.lastOk ?? null,
      lastError: s?.lastError ?? null,
      lastResult: s?.lastResult ?? null,
      consecutiveFailures: s?.consecutiveFailures ?? 0,
      paused: estPause,
      nextRunAt,
      running: running.has(name),
    };
  });

/**
 * Exécute une tâche à la demande (cron ou administration).
 * Un nom inconnu renvoie `null` : l'appelant décide du statut HTTP.
 * Un déclenchement manuel est **audité** (`admin.job.run`) avec l'acteur et
 * le motif (RG-M5-2). Une tâche en pause ou déjà en cours est signalée par
 * `skipped` — jamais exécutée deux fois en parallèle (verrou `running`).
 */
export const runJob = async (name, { actorId = null, req = null, reason = null } = {}) => {
  const job = JOBS[name];
  if (!job) return null;
  if (paused.has(name)) {
    return { skipped: true, reason: 'Tâche en pause — reprends-la avant de la déclencher' };
  }
  if (running.has(name)) return { skipped: true, reason: 'déjà en cours' };

  running.add(name);
  const startedAt = Date.now();
  try {
    const execution = await enFileUnique(() => prisma.$transaction(
      async (tx) => {
        /*
         * JOBS-1 — verrou de TRANSACTION, libéré par PostgreSQL au COMMIT ou au
         * ROLLBACK, quoi qu'il arrive. L'ancien verrou de SESSION
         * (`pg_try_advisory_lock` + `pg_advisory_unlock` dans un `finally`)
         * survivait à une transaction expirée ou coupée : le déverrouillage
         * échouait et le verrou restait sur la connexion rendue au pool — ou
         * sur le serveur partagé par PgBouncer en mode transaction — bloquant la
         * tâche sans limite (preuve : journal 44). Même espace de clés
         * (`hashtext(nom)`) : l'exclusion entre processus est inchangée.
         */
        const [lock] = await tx.$queryRaw`
          SELECT pg_try_advisory_xact_lock(hashtext(${name})) AS locked
        `;
        if (!lock?.locked) return { acquired: false };
        return { acquired: true, result: await job.run() };
      },
      { maxWait: 10_000, timeout: 30 * 60 * 1000 },
    ));
    if (!execution.acquired) {
      return { skipped: true, reason: 'déjà en cours sur un autre processus' };
    }
    const result = execution.result;

    if (actorId) {
      await audit({
        actorId,
        action: 'admin.job.run',
        resource: 'jobs',
        resourceId: name,
        req,
        newValue: { manual: true, reason, result: result ?? null },
      });
    }

    stats.set(name, {
      lastRunAt: new Date().toISOString(),
      lastDurationMs: Date.now() - startedAt,
      lastOk: true,
      lastError: null,
      lastResult: result ?? null,
      consecutiveFailures: 0,
    });
    logger.info(`[job] ${name} terminé en ${Date.now() - startedAt} ms`, result ?? {});
    return { ok: true, name, durationMs: Date.now() - startedAt, result };
  } catch (error) {
    // U-M5-4 : un job en erreur ×N fait l'objet d'une alerte notifiée aux
    // administrateurs (déduction par jour et par tâche, jamais de bourrage).
    const echecs = (stats.get(name)?.consecutiveFailures ?? 0) + 1;
    stats.set(name, {
      lastRunAt: new Date().toISOString(),
      lastDurationMs: Date.now() - startedAt,
      lastOk: false,
      lastError: error.message,
      lastResult: null,
      consecutiveFailures: echecs,
    });
    logger.error(`[job] ${name} en échec : ${error.message}`);
    if (echecs >= JOB_ALERT_FAILURES) {
      const jour = new Date().toISOString().slice(0, 10);
      await notifyModerators({
        type: 'JOB_FAILURE',
        title: `Tâche ${name} en échec (${echecs} de suite)`,
        body: `La tâche planifiée « ${name} » a échoué ${echecs} fois consécutives : ${error.message}`,
        payload: { job: name, consecutiveFailures: echecs },
        dedupeKey: `job-failure:${name}:${jour}`,
      }).catch(() => {});
    }
    throw error;
  } finally {
    running.delete(name);
  }
};

/**
 * M5 U-M5-2 — pause / reprise d’une tâche (auditées côté
 * appelant). Le nom inconnu renvoie `null`, comme `runJob`.
 */
export const pauseJob = (name) => {
  if (!JOBS[name]) return null;
  paused.add(name);
  return { name, paused: true };
};

export const resumeJob = (name) => {
  if (!JOBS[name]) return null;
  paused.delete(name);
  return { name, paused: false };
};

export const runAll = async () => {
  const results = [];
  for (const name of Object.keys(JOBS)) {
    try {
      // eslint-disable-next-line no-await-in-loop
      results.push(await runJob(name));
    } catch (error) {
      results.push({ ok: false, name, error: error.message });
    }
  }
  return results;
};

const timers = [];

/**
 * Démarre le planificateur. Désactivable par `JOBS_ENABLED=false`
 * (utile en test ou pour un déploiement « worker » séparé).
 */
export const startScheduler = ({ initialDelayMs = 15_000 } = {}) => {
  if (String(env.JOBS_ENABLED ?? process.env.JOBS_ENABLED ?? 'true') === 'false') {
    logger.info('[jobs] planificateur désactivé (JOBS_ENABLED=false)');
    return { started: false, reason: 'JOBS_ENABLED=false' };
  }

  for (const [name, job] of Object.entries(JOBS)) {
    // Premier passage différé : ne pas concurrencer le démarrage HTTP.
    const initial = setTimeout(() => {
      runJob(name).catch(() => {});
    }, initialDelayMs);
    initial.unref?.();
    timers.push(initial);

    const timer = setInterval(() => {
      runJob(name).catch(() => {});
    }, job.intervalMs);
    timer.unref?.();
    timers.push(timer);
  }

  logger.info(`[jobs] planificateur démarré : ${Object.keys(JOBS).length} tâche(s)`);
  return { started: true, jobs: Object.keys(JOBS), initialDelayMs };
};

export const stopScheduler = () => {
  while (timers.length) {
    const timer = timers.pop();
    clearTimeout(timer);
    clearInterval(timer);
  }
};

export const schedulerStatus = () => ({
  enabled: String(env.JOBS_ENABLED ?? 'true') !== 'false',
  scheduled: timers.length / 2,
  jobs: listJobs(),
});
