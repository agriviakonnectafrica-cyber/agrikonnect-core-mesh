/**
 * Supervision des erreurs (Sentry) — DOIT être importé EN PREMIER par
 * `src/server.js`, avant Express et le reste de l'application.
 *
 * Activation conditionnelle : sans `SENTRY_DSN`, Sentry n'est PAS initialisé
 * (aucun appel réseau) — c'est le cas du développement local sans
 * supervision. Les tests n'importent jamais ce module (ils chargent `app.js`).
 *
 * Confidentialité et périmètre : voir `shared/observability/sentryOptions.js`
 * (collecte restrictive `dataCollection` : aucun corps HTTP, ni cookies, ni
 * utilisateur automatique, ni variables locales ; événements nettoyés) et `shared/observability/sentryExpress.js` (seules les erreurs
 * renvoyées en 5xx et les exceptions non gérées sont signalées).
 * Le traçage des performances n'est pas activé (`tracesSampleRate: 0`).
 */
import 'dotenv/config';
import * as Sentry from '@sentry/node';

import { optionsSentry } from './shared/observability/sentryOptions.js';

const dsn = (process.env.SENTRY_DSN ?? '').trim();

export const sentryActif = dsn.length > 0;

if (sentryActif) {
  Sentry.init(optionsSentry({
    dsn,
    environment: (process.env.SENTRY_ENVIRONMENT ?? '').trim() || process.env.NODE_ENV || 'development',
  }));
}
