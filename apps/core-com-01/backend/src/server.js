// Supervision des erreurs : DOIT rester le premier import (avant Express).
import './instrument.js';
import * as Sentry from '@sentry/node';
import { avertissementDemarrage } from "./modules/calls/callsConfig.js";
import { createApp } from './app.js';
import { attachRealtime } from './realtime/index.js';
import { startScheduler, stopScheduler } from './jobs/index.js';
import { avertissementPush } from './integrations/push.js';
import { env } from './config/env.js';
import { prisma } from './config/prisma.js';
import { logger } from './shared/http/logger.js';
import { appliquerDelaisHttp, creerArretPropre } from './shared/http/serveurHttp.js';
import { demarrerSurveillanceHttp } from './shared/observability/metriquesHttp.js';
import {
  evaluerServicesExternes,
  formaterRapport,
} from './shared/startup/degradedServices.js';

/*
 * Périmètre : Push, Messagerie, Appels audio, Synchronisation Offline
 * (le SMS sortant relève de COMP-06 / CORE-INT-01).
 * La garde « configuration matériel » (capteurs, drones, satellite) des
 * modules V1 retirés n'a plus d'objet et a été supprimée.
 */
if (env.devOpenAccess) {
  logger.warn(
    '[accès] DEV_OPEN_ACCESS=true : les requêtes LOCALES sans jeton sont rattachées au profil '
    + (env.DEV_USER_ID ? 'DEV_USER_ID' : '(aucun DEV_USER_ID : en-tête X-Dev-User-Id requis)')
    + '. Développement uniquement.',
  );
}

const app = createApp();

/**
 * État des services externes.
 *
 * Affiché **avant** l'ouverture du port : un opérateur qui découvre l'URL dans
 * ses journaux doit savoir dans la foulée que les e-mails ne partent pas. `logger.warn` plutôt que `info` — ces lignes doivent survivre à un
 * `LOG_LEVEL=warn`.
 */
const rapportServices = evaluerServicesExternes({
  NODE_ENV: env.NODE_ENV,
  EMAIL_PROVIDER: env.EMAIL_PROVIDER,
  EMAIL_API_KEY: env.EMAIL_API_KEY,
  SUPABASE_SERVICE_ROLE_KEY: env.SUPABASE_SERVICE_ROLE_KEY,
});
const rapportFormate = formaterRapport(rapportServices);
if (rapportFormate) {
  const degrades = rapportServices.filter((f) => f.niveau !== 'ok');
  if (env.isProd) {
    logger.error(rapportFormate);
  } else {
    logger.warn(rapportFormate);
  }
  if (degrades.length > 0) {
    logger.warn(
      `Démarrage local sans service externe : ${degrades.map((f) => f.service).join(', ')}. `
      + 'Voir AUDIT-COMM-OFFLINE.md.',
    );
  }
}

const server = app.listen(env.PORT, '0.0.0.0', () => {
  logger.info(`AGRIKONNECT API démarrée sur http://localhost:${env.PORT}${env.apiPrefix} (${env.NODE_ENV})`);
});

/**
 * Temps réel (V2 §8.7) : Socket.IO partage le serveur HTTP, sur le chemin
 * `/realtime`. La clé est un jeton Supabase passé dans `auth.token`.
 */
const io = env.REALTIME_ENABLED === 'false' ? null : attachRealtime(server);

/*
 * P4-5 — délais keep-alive supérieurs à ceux du proxy de l'hébergeur (sinon
 * 502 intermittents sur connexion réutilisée). Valeurs dans `serveurHttp.js`.
 */
appliquerDelaisHttp(server);

/*
 * Appels audio : contradiction visible au démarrage (demandés mais LiveKit
 * absent), et rappel que la sonnerie temps réel dépend de Socket.IO.
 */
{
  const avertissementAppels = avertissementDemarrage();
  if (avertissementAppels) logger.warn(`[appels] ${avertissementAppels}`);
  const avertissementNotifPush = avertissementPush();
  if (avertissementNotifPush) logger.warn(`[push] ${avertissementNotifPush}`);
  if (env.CALLS_ENABLED === 'true' && env.REALTIME_ENABLED === 'false') {
    logger.warn('[appels] REALTIME_ENABLED=false : les invitations ne seront pas poussées en temps réel (notifications seulement).');
  }
}

/** Tâches planifiées (expirations, SLO, purges) — voir `src/jobs/index.js`. */
startScheduler();

/*
 * Phase 4 — alertes Day-2 : taux de 5xx et latence p95 évalués chaque minute.
 * Une ligne `alerte` (JSON en production) à chaque déclenchement / résolution,
 * relayée à Sentry quand il est actif (sans effet sinon).
 */
const arreterSurveillanceHttp = demarrerSurveillanceHttp({
  journal: logger,
  signaler: (alerte) => Sentry.captureMessage(`[alerte] ${alerte.type} — ${alerte.mode}`, 'error'),
});

/**
 * Arrêt propre (SIGTERM de l'hébergeur, SIGINT local) : exécuté une seule fois.
 * On cesse d'accepter des requêtes, on ferme les connexions inactives, on
 * laisse finir les requêtes en cours, puis on libère la base et Sentry.
 * Sortie forcée en échec après 10 s si des connexions traînent.
 */
const shutdown = creerArretPropre({
  server,
  avantFermeture: [stopScheduler, arreterSurveillanceHttp, () => io?.close()],
  liberations: [
    () => prisma.$disconnect(),
    // Envoie les erreurs encore en file avant de quitter (sans effet si Sentry est inactif).
    () => Sentry.close(2000).catch(() => {}),
  ],
  journal: logger,
});

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('unhandledRejection', (reason) => {
  logger.error('UnhandledRejection :', reason);
});

process.on('uncaughtException', (error) => {
  logger.error('UncaughtException :', error);
  shutdown('uncaughtException');
});

export { app, server };
