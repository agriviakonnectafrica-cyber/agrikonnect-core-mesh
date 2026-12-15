/**
 * Options Sentry du backend — SOURCE UNIQUE, partagée par `src/instrument.js`
 * et par le banc de test sans réseau (`tests/fixtures/sentryTransportFactice.mjs`).
 *
 * N'importe rien de l'application : ce module est chargé AVANT Express, Prisma
 * et la configuration (`instrument.js` doit rester le premier import).
 */
import * as Sentry from '@sentry/node';

import { nettoyerEvenement, nettoyerFilAriane } from './sentryScrub.js';

/**
 * Intégrations par défaut RETIRÉES :
 *  - `Express` : en v11, elle capture d'elle-même les erreurs avec son propre
 *    filtre (`status >= 500` porté par l'erreur), ce qui doublerait nos
 *    événements et compterait une erreur Prisma renvoyée en 409 comme une 500.
 *    Elle est remplacée par une instance qui ne capture rien : c'est notre
 *    middleware (`sentryExpress.js`) qui décide, avec la classification de
 *    `errorHandler.js` ;
 *  - `LocalVariablesAsync` / `LocalVariables` : joindrait la VALEUR des
 *    variables locales de chaque cadre de pile (mots de passe, jetons, données
 *    personnelles en mémoire) — hors de portée du masquage par clé ;
 *  - `Console` : enverrait les lignes de journal (méthode, chemin, messages)
 *    comme fils d'Ariane.
 */
export const INTEGRATIONS_RETIREES = new Set(['Express', 'LocalVariables', 'LocalVariablesAsync', 'Console']);

export const integrationsSentry = (parDefaut) => [
  ...parDefaut.filter((integration) => !INTEGRATIONS_RETIREES.has(integration.name)),
  Sentry.expressIntegration({ shouldHandleError: () => false }),
];

/**
 * Collecte RESTRICTIVE (`dataCollection`, Sentry v11) : par défaut le SDK
 * collecte utilisateur, cookies, en-têtes, corps HTTP et paramètres d'URL —
 * `sendDefaultPii` n'existe plus en v11. Ici :
 *  - aucun corps HTTP (un corps d'inscription contient nom, téléphone, e-mail) ;
 *  - ni cookies, ni utilisateur automatique, ni en-têtes de réponse ;
 *  - en-têtes de requête SANS authentification/jetons (refusés à la source,
 *    puis masqués une seconde fois par `beforeSend`) ;
 *  - paramètres d'URL conservés mais masqués s'ils sont sensibles ;
 *  - ni données SQL, ni variables des cadres de pile, ni files, ni IA.
 */
export const COLLECTE_DONNEES = {
  userInfo: false,
  cookies: false,
  httpHeaders: {
    request: { deny: ['authorization', 'cookie', 'set-cookie', 'x-service-token', 'x-mfa-proof', 'x-api-key', 'proxy-authorization'] },
    response: false,
  },
  httpBodies: [],
  urlQueryParams: true,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
};

export const optionsSentry = ({ dsn, environment }) => ({
  dsn,
  environment,
  tracesSampleRate: 0,
  includeLocalVariables: false,
  dataCollection: COLLECTE_DONNEES,
  integrations: integrationsSentry,
  beforeSend: nettoyerEvenement,
  beforeSendTransaction: nettoyerEvenement,
  beforeBreadcrumb: nettoyerFilAriane,
});
