/**
 * Métriques HTTP et alertes « Day-2 » (Phase 4).
 *
 * Objectif d'exploitation : savoir, sans outil externe, si l'API rend service
 * en ce moment — volume, taux d'erreurs serveur (5xx), latence p50/p95 — et
 * être alerté quand ça se dégrade.
 *
 *  - Fenêtre glissante de 5 minutes, en compartiments d'une minute : mémoire
 *    bornée (au plus 5 compartiments, 500 durées échantillonnées chacun).
 *  - `middlewareMetriques` mesure chaque requête à la fin de la réponse et, si
 *    demandé, écrit une ligne d'accès structurée (méthode, chemin SANS chaîne
 *    de requête — elle peut porter un jeton —, statut, durée, identifiant).
 *  - `alertesHttp` traduit l'instantané en alertes au format de
 *    `supervisionAlerts` (console admin) ; `demarrerSurveillanceHttp` les
 *    évalue chaque minute et journalise une ligne `alerte` à chaque CHANGEMENT
 *    d'état (déclenchée / résolue), jamais en boucle.
 *
 * Aucune donnée personnelle : ni identifiant d'utilisateur, ni IP, ni corps.
 */

/** Seuils d'alerte (ajustables ici, documentés dans le runbook Day-2). */
export const SEUILS_HTTP = Object.freeze({
  /** Taux de 5xx au-delà duquel l'API est jugée en échec (5 %). */
  tauxErreurServeur: 0.05,
  /** Latence p95 au-delà de laquelle l'API est jugée lente (ms). */
  latenceP95Ms: 2_000,
  /** Volume minimal sur la fenêtre pour juger (évite les fausses alertes la nuit). */
  volumeMinimal: 20,
});

const DUREE_COMPARTIMENT_MS = 60_000;
const NB_COMPARTIMENTS = 5;
const ECHANTILLON_MAX = 500;

/**
 * Crée un collecteur indépendant (un par processus en production ; un par test).
 * `horloge` est injectable pour les tests.
 */
export function creerCollecteur({ horloge = () => Date.now() } = {}) {
  /** Compartiments indexés par minute absolue. */
  const compartiments = new Map();

  const compartimentCourant = () => {
    const cle = Math.floor(horloge() / DUREE_COMPARTIMENT_MS);
    let c = compartiments.get(cle);
    if (!c) {
      c = { total: 0, c4xx: 0, c5xx: 0, durees: [], vus: 0 };
      compartiments.set(cle, c);
      // Purge des compartiments sortis de la fenêtre (mémoire bornée).
      for (const k of compartiments.keys()) if (k <= cle - NB_COMPARTIMENTS) compartiments.delete(k);
    }
    return c;
  };

  return {
    /** Enregistre une réponse terminée. */
    enregistrer(statut, dureeMs) {
      const c = compartimentCourant();
      c.total += 1;
      if (statut >= 500) c.c5xx += 1;
      else if (statut >= 400) c.c4xx += 1;
      // Échantillonnage par réservoir : distribution représentative, taille bornée.
      c.vus += 1;
      if (c.durees.length < ECHANTILLON_MAX) c.durees.push(dureeMs);
      else {
        const j = Math.floor(Math.random() * c.vus);
        if (j < ECHANTILLON_MAX) c.durees[j] = dureeMs;
      }
    },

    /** Instantané agrégé de la fenêtre glissante. */
    instantane() {
      const cleCourante = Math.floor(horloge() / DUREE_COMPARTIMENT_MS);
      let total = 0;
      let c4xx = 0;
      let c5xx = 0;
      const durees = [];
      for (const [cle, c] of compartiments) {
        if (cle <= cleCourante - NB_COMPARTIMENTS) continue;
        total += c.total;
        c4xx += c.c4xx;
        c5xx += c.c5xx;
        durees.push(...c.durees);
      }
      durees.sort((a, b) => a - b);
      const centile = (p) => (durees.length ? durees[Math.min(durees.length - 1, Math.ceil(p * durees.length) - 1)] : null);
      const arrondi = (v) => (v === null ? null : Math.round(v));
      return {
        fenetreMinutes: NB_COMPARTIMENTS,
        requetes: total,
        erreursClient: c4xx,
        erreursServeur: c5xx,
        tauxErreurServeur: total ? Number((c5xx / total).toFixed(4)) : 0,
        latenceP50Ms: arrondi(centile(0.5)),
        latenceP95Ms: arrondi(centile(0.95)),
      };
    },
  };
}

/** Collecteur du processus (production). */
export const collecteurHttp = creerCollecteur();

/** Instantané du collecteur du processus. */
export const metriquesHttp = () => collecteurHttp.instantane();

/**
 * Middleware Express : mesure chaque requête ; écrit la ligne d'accès si
 * `journal` est fourni. Monté APRÈS `requestId` pour disposer de `req.id`.
 */
export function middlewareMetriques({ collecteur = collecteurHttp, journal = null } = {}) {
  return (req, res, next) => {
    const debut = process.hrtime.bigint();
    res.on('finish', () => {
      const dureeMs = Number(process.hrtime.bigint() - debut) / 1e6;
      collecteur.enregistrer(res.statusCode, dureeMs);
      if (journal) {
        journal.info({
          type: 'acces',
          methode: req.method,
          // Chemin seul : la chaîne de requête peut porter un jeton ou une donnée personnelle.
          chemin: String(req.originalUrl ?? req.url ?? '').split('?')[0],
          statut: res.statusCode,
          dureeMs: Math.round(dureeMs),
          requestId: req.id ?? null,
        });
      }
    });
    next();
  };
}

/**
 * Alertes au format `supervisionAlerts` (console admin) depuis un instantané.
 * Rien sous le volume minimal : une seule erreur à 3 h du matin n'est pas 100 % d'échec.
 */
export function alertesHttp(instantane, seuils = SEUILS_HTTP) {
  const alertes = [];
  if (instantane.requetes < seuils.volumeMinimal) return alertes;
  if (instantane.tauxErreurServeur > seuils.tauxErreurServeur) {
    alertes.push({
      type: 'http_5xx_rate',
      severity: 'error',
      service: 'api',
      mode: `${(instantane.tauxErreurServeur * 100).toFixed(1)} % de 5xx sur ${instantane.fenetreMinutes} min`,
      message: `Taux d'erreurs serveur au-dessus de ${seuils.tauxErreurServeur * 100} %.`,
      howToFix: 'Journaux JSON (niveau error), état base et services externes ; retour arrière si lié au dernier déploiement.',
    });
  }
  if (instantane.latenceP95Ms !== null && instantane.latenceP95Ms > seuils.latenceP95Ms) {
    alertes.push({
      type: 'http_latency_p95',
      severity: 'warning',
      service: 'api',
      mode: `p95 ${instantane.latenceP95Ms} ms sur ${instantane.fenetreMinutes} min`,
      message: `Latence p95 au-dessus de ${seuils.latenceP95Ms} ms.`,
      howToFix: 'Pool de connexions (connection_limit), requêtes lentes, CPU de l\'instance.',
    });
  }
  return alertes;
}

/**
 * Évalue les alertes à intervalle régulier et journalise chaque transition.
 * Retourne une fonction d'arrêt (appelée par l'arrêt propre du serveur).
 *
 * @param {object} p
 * @param {{warn:Function, error:Function, info:Function}} p.journal
 * @param {(alerte:object) => void} [p.signaler] relais externe (Sentry), optionnel
 * @param {number} [p.intervalleMs]
 * @param {() => object} [p.lire] source de l'instantané (injectable)
 */
export function demarrerSurveillanceHttp({ journal, signaler = null, intervalleMs = 60_000, lire = metriquesHttp }) {
  const actives = new Set();
  const evaluer = () => {
    const instantane = lire();
    const courantes = new Map(alertesHttp(instantane).map((a) => [a.type, a]));
    for (const [type, alerte] of courantes) {
      if (actives.has(type)) continue;
      actives.add(type);
      journal.error({ type: 'alerte', etat: 'declenchee', alerte: type, detail: alerte.mode, metriques: instantane });
      signaler?.(alerte);
    }
    for (const type of [...actives]) {
      if (courantes.has(type)) continue;
      actives.delete(type);
      journal.warn({ type: 'alerte', etat: 'resolue', alerte: type, metriques: instantane });
    }
    return [...actives];
  };
  const minuterie = setInterval(evaluer, intervalleMs);
  minuterie.unref();
  const arreter = () => clearInterval(minuterie);
  arreter.evaluer = evaluer; // exposé pour les tests
  return arreter;
}
