/**
 * Réglages du serveur HTTP de production et arrêt propre (Phase 4, P4-5 + SIGTERM).
 *
 * Pourquoi ce module :
 *  - Délais keep-alive. Node ferme par défaut une connexion inactive après 5 s.
 *    Le proxy de l'hébergeur (Render) réutilise ses connexions plus longtemps :
 *    s'il envoie une requête sur une connexion que Node vient de fermer, le
 *    client reçoit un 502 intermittent. Le serveur doit donc garder la connexion
 *    ouverte PLUS longtemps que le proxy (65 s), et `headersTimeout` doit
 *    dépasser `keepAliveTimeout` (sinon Node coupe une requête légitime).
 *  - Arrêt propre. Render envoie SIGTERM avant de remplacer l'instance : on
 *    cesse d'accepter du trafic, on ferme les connexions inactives, on laisse
 *    finir les requêtes en cours, puis on libère la base. Un second signal ne
 *    relance pas la séquence (garde « une seule fois »).
 *
 * Même source pour la production (`server.js`) et le harnais e2e : les tests
 * vérifient exactement les valeurs déployées.
 */

/** Délais en millisecondes. Ordre imposé : keepAlive < headers ≤ request. */
export const DELAIS_HTTP = Object.freeze({
  /** Inactivité tolérée sur une connexion réutilisable (> délai du proxy). */
  keepAliveTimeout: 65_000,
  /** Temps maximal pour recevoir les en-têtes ; doit dépasser keepAliveTimeout. */
  headersTimeout: 66_000,
  /** Temps maximal pour recevoir une requête complète (téléversements compris). */
  requestTimeout: 120_000,
});

/** Délai au-delà duquel l'arrêt est forcé si des connexions traînent. */
export const DELAI_ARRET_FORCE_MS = 10_000;

/**
 * Applique les délais au serveur HTTP Node (`http.Server`).
 * Retourne le serveur pour pouvoir chaîner.
 */
export function appliquerDelaisHttp(server, delais = DELAIS_HTTP) {
  // Garde d'invariant : une configuration incohérente coupe des requêtes valides.
  if (!(delais.headersTimeout > delais.keepAliveTimeout)) {
    throw new Error('headersTimeout doit être strictement supérieur à keepAliveTimeout');
  }
  if (delais.requestTimeout && delais.requestTimeout < delais.headersTimeout) {
    throw new Error('requestTimeout doit être supérieur ou égal à headersTimeout');
  }
  server.keepAliveTimeout = delais.keepAliveTimeout;
  server.headersTimeout = delais.headersTimeout;
  server.requestTimeout = delais.requestTimeout;
  return server;
}

/**
 * Construit la fonction d'arrêt propre, exécutée une seule fois.
 *
 * @param {object} p
 * @param {import('node:http').Server} p.server   serveur HTTP à fermer
 * @param {Array<() => unknown>} [p.avantFermeture] arrêts synchrones (planificateur, Socket.IO)
 * @param {Array<() => Promise<unknown>>} [p.liberations] libérations après fermeture (base, Sentry)
 * @param {{warn:Function, info:Function, error:Function}} p.journal journal structuré
 * @param {(code:number) => void} [p.quitter] sortie du processus (injectable pour les tests)
 * @param {number} [p.delaiForceMs] délai avant sortie forcée
 * @returns {(signal:string) => boolean} `true` si l'arrêt démarre, `false` s'il était déjà en cours
 */
export function creerArretPropre({
  server,
  avantFermeture = [],
  liberations = [],
  journal,
  quitter = (code) => process.exit(code),
  delaiForceMs = DELAI_ARRET_FORCE_MS,
}) {
  let enCours = false;
  return function arreter(signal) {
    // Second SIGTERM / SIGINT ou exception pendant l'arrêt : on ne recommence pas.
    if (enCours) return false;
    enCours = true;
    journal.warn(`${signal} reçu — arrêt en cours…`);

    for (const etape of avantFermeture) {
      try {
        etape();
      } catch (erreur) {
        // Un arrêt partiel ne doit pas bloquer la suite de la séquence.
        journal.error(`Étape d'arrêt en échec : ${erreur?.name ?? 'Error'}`);
      }
    }

    // Plus aucune nouvelle connexion ; les requêtes en cours se terminent.
    server.close(async () => {
      let code = 0;
      for (const liberer of liberations) {
        try {
          await liberer();
        } catch (erreur) {
          code = 1;
          journal.error(`Libération en échec à l'arrêt : ${erreur?.name ?? 'Error'}`);
        }
      }
      journal.info('Connexions fermées.');
      quitter(code);
    });
    // Connexions keep-alive inactives : fermées tout de suite, sinon `close`
    // attendrait jusqu'à 65 s (keepAliveTimeout) avant de rendre la main.
    server.closeIdleConnections?.();

    // Filet de sécurité : sortie en échec si des connexions actives traînent.
    setTimeout(() => quitter(1), delaiForceMs).unref();
    return true;
  };
}
