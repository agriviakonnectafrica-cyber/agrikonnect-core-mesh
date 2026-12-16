import { Prisma } from '@prisma/client';
import { ZodError } from 'zod';
import { ApiError } from '../errors/ApiError.js';
import { logger } from './logger.js';
import { estMessageTechnique, messagePublic } from './messagePublic.js';
import { env } from '../../config/env.js';
import { translateMessage, zodIssuesToFieldErrors } from '../i18n/index.js';

/** Délai conseillé au client avant de rejouer une requête refusée pour saturation. */
export const RETRY_AFTER_POOL_SECONDES = 2;

const poolSature = () =>
  new ApiError(503, 'Service momentanément surchargé, réessaie dans quelques instants', {
    code: 'DB_POOL_EXHAUSTED',
    details: { retryAfterSeconds: RETRY_AFTER_POOL_SECONDES },
  });

/** Délai conseillé avant de rejouer une requête refusée pour verrou occupé (TX-1, TX-3). */
export const RETRY_AFTER_VERROU_SECONDES = 1;

const verrouOccupe = () =>
  new ApiError(503, 'Opération identique déjà en cours, réessaie dans un instant', {
    code: 'DB_LOCK_TIMEOUT',
    details: { retryAfterSeconds: RETRY_AFTER_VERROU_SECONDES },
  });

/**
 * D6 — classification CENTRALISÉE des erreurs base de données.
 *
 * Principe : on classe sur des propriétés STRUCTURÉES (code Prisma `Pxxxx`,
 * SQLSTATE PostgreSQL dans `meta.code`), jamais sur la présence d'un mot dans
 * un message. Une indisponibilité TEMPORAIRE (base injoignable, verrou,
 * interblocage, délai, pool) répond 503 et n'est pas confondue avec une
 * erreur de validation (422). `Retry-After` n'est posé que lorsqu'un nouvel
 * essai est SÛR, c'est-à-dire quand la transaction n'a pas pu être validée.
 * L'erreur d'origine (avec son code) est journalisée pour tout 5xx ; la
 * réponse ne contient ni SQL, ni pile, ni structure interne.
 */
const indisponible = (code, message, retryAfterSeconds = null) =>
  new ApiError(503, message, { code, ...(retryAfterSeconds ? { details: { retryAfterSeconds } } : {}) });

/** Délai conseillé pour une base momentanément injoignable. */
export const RETRY_AFTER_INDISPONIBLE_SECONDES = 5;

const baseInjoignable = () =>
  indisponible('DB_UNAVAILABLE', 'Service momentanément indisponible, réessaie dans quelques instants', RETRY_AFTER_INDISPONIBLE_SECONDES);

/**
 * SQLSTATE réessayables (transaction annulée par PostgreSQL : rien n'est validé).
 * Sources : documentation PostgreSQL, annexe A « Codes d'erreur ».
 */
const SQLSTATE_REESSAYABLES = {
  '55P03': () => verrouOccupe(), // lock_not_available (lock_timeout, NOWAIT)
  '40P01': () => indisponible('DB_DEADLOCK', 'Conflit d’accès concurrent, réessaie dans un instant', 1), // deadlock_detected
  '40001': () => indisponible('DB_SERIALIZATION_FAILURE', 'Conflit d’accès concurrent, réessaie dans un instant', 1), // serialization_failure
  '57014': () => indisponible('DB_STATEMENT_TIMEOUT', 'Opération trop longue, réessaie dans quelques instants', RETRY_AFTER_INDISPONIBLE_SECONDES), // query_canceled
  '57P01': baseInjoignable, // admin_shutdown
  '57P02': baseInjoignable, // crash_shutdown
  '57P03': baseInjoignable, // cannot_connect_now
};

/** Classes SQLSTATE d'indisponibilité : 08 (connexion), 53 (ressources insuffisantes). */
const CLASSES_INDISPONIBLES = ['08', '53'];

/** Erreur SQL brute (P2010) classée par son SQLSTATE. */
const classerSqlstate = (sqlstate) => {
  if (!sqlstate) return null;
  if (SQLSTATE_REESSAYABLES[sqlstate]) return SQLSTATE_REESSAYABLES[sqlstate]();
  if (CLASSES_INDISPONIBLES.includes(sqlstate.slice(0, 2))) return baseInjoignable();
  if (sqlstate === '23505') return ApiError.conflict('Cette valeur existe déjà');
  // 22 (données invalides), 23 (contrainte d'intégrité) : la requête est en cause.
  if (['22', '23'].includes(sqlstate.slice(0, 2))) return ApiError.badRequest('Erreur base de données (P2010)');
  // SQLSTATE inconnu : défaut du serveur, pas du client (journalisé avec son code).
  return ApiError.internal();
};

/** Codes Prisma d'indisponibilité de la base. */
const CODES_PRISMA_INDISPONIBLES = new Set(['P1001', 'P1002', 'P1003', 'P1010', 'P1011']);
/**
 * Connexion perdue ou délai dépassé PENDANT l'opération : l'issue d'une
 * validation éventuelle est inconnue, donc 503 SANS `Retry-After` (pas
 * d'incitation à rejouer une écriture peut-être déjà faite ; les créations
 * hors ligne sont protégées par leurs clés d'idempotence).
 */
const CODES_PRISMA_ISSUE_INCONNUE = new Set(['P1008', 'P1017']);

const classerPrismaConnu = (err) => {
  if (err.code === 'P2010') {
    // Revue DB-RC1 : le SQLSTATE (`meta.code`, fourni par Prisma 5.22) fait foi.
    // Sans `meta.code`, seul le texte EXACT de PostgreSQL désigne un lock_timeout.
    const sqlstate = typeof err.meta?.code === 'string' ? err.meta.code : null;
    if (sqlstate) return classerSqlstate(sqlstate);
    if (/canceling statement due to lock timeout/i.test(String(err.meta?.message ?? err.message))) return verrouOccupe();
    return ApiError.internal();
  }
  if (CODES_PRISMA_INDISPONIBLES.has(err.code)) return baseInjoignable();
  if (CODES_PRISMA_ISSUE_INCONNUE.has(err.code)) return indisponible('DB_CONNECTION_LOST', 'Service momentanément indisponible, réessaie dans quelques instants');
  switch (err.code) {
    case 'P2002': {
      const target = Array.isArray(err.meta?.target) ? err.meta.target.join(', ') : 'valeur unique';
      return ApiError.conflict(`Cette valeur existe déjà (${target})`);
    }
    case 'P2025':
      return ApiError.notFound('Ressource introuvable');
    case 'P2003':
      return ApiError.badRequest('Référence invalide vers une ressource liée');
    case 'P2014':
      return ApiError.badRequest('Relation requise manquante');
    /*
     * POOL-1 — saturation du pool : indisponibilité TEMPORAIRE, pas une erreur du client.
     *  - P2024 : délai d'obtention d'une connexion dépassé ;
     *  - P2028 « Unable to start a transaction » : `maxWait` dépassé (même cause).
     */
    case 'P2024':
      return poolSature();
    case 'P2034': // conflit d'écriture ou interblocage détecté par Prisma : transaction annulée
      return indisponible('DB_DEADLOCK', 'Conflit d’accès concurrent, réessaie dans un instant', 1);
    case 'P2028':
      /*
       * D6 — erreur de l'API de transaction interactive. Prisma ne fournit pas
       * de sous-code : le texte distingue seulement DEUX libellés, tous deux 503
       * (temporaire, transaction non validée) — aucune décision de sécurité ne
       * dépend de ce texte. « Unable to start » = pool ; sinon transaction
       * expirée ou fermée par le délai (annulée par PostgreSQL).
       */
      if (/unable to start a transaction/i.test(err.message ?? '')) return poolSature();
      return indisponible('DB_TRANSACTION_TIMEOUT', 'Opération trop longue, réessaie dans quelques instants', RETRY_AFTER_POOL_SECONDES);
    /*
     * Table (P2021) ou colonne (P2022) absente : base non migrée ou dérive de
     * schéma. Défaut du serveur, jamais du client — 500 (journalisé avec son
     * code), et non 422 qui ferait afficher une « saisie invalide ».
     */
    case 'P2021':
    case 'P2022':
      return ApiError.internal();
    default:
      // Autres codes P2xxx : erreurs de requête (valeur trop longue, type invalide…) — inchangé.
      return ApiError.badRequest(`Erreur base de données (${err.code})`);
  }
};

/** Traduit les erreurs connues (Prisma, Zod, JSON…) en ApiError lisibles. */
const normalize = (err, locale) => {
  if (err instanceof ApiError) return err;

  if (err instanceof ZodError) {
    return ApiError.badRequest('Validation error', zodIssuesToFieldErrors(err.issues, 'body', locale));
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) return classerPrismaConnu(err);

  // D6 — base injoignable au démarrage du client ou à la reconnexion (P1001…) : temporaire.
  if (err instanceof Prisma.PrismaClientInitializationError) return baseInjoignable();

  if (err instanceof Prisma.PrismaClientValidationError) {
    return ApiError.badRequest('Requête base de données invalide');
  }

  if (err?.type === 'entity.parse.failed') {
    return ApiError.badRequest('Corps de requête JSON invalide');
  }

  /**
   * SEC-06 — les erreurs du middleware de corps (payload trop volumineux,
   * encodage non supporté…) portent déjà un statut HTTP : on le respecte au
   * lieu de renvoyer un 500 trompeur.
   */
  if (err?.type === 'entity.too.large') {
    return new ApiError(413, 'Corps de requête trop volumineux', { code: 'PAYLOAD_TOO_LARGE' });
  }

  if (err?.code === 'LIMIT_FILE_SIZE') {
    return ApiError.badRequest('Fichier trop volumineux');
  }

  return ApiError.internal();
};

/**
 * Classification exportée (sans changement de comportement) : la supervision
 * (Sentry) l'utilise pour ne signaler QUE ce que l'API renvoie en 5xx.
 */
export const normaliserErreur = normalize;

/** Middleware d'erreur final — doit être déclaré en dernier. */
// eslint-disable-next-line no-unused-vars
export const errorHandler = (err, req, res, _next) => {
  // I18N-01 — langue posée par localeMiddleware ; repli sur le français.
  const locale = req.locale ?? 'fr';
  const apiError = normalize(err, locale);
  const requestId = req.id ?? null;

  if (apiError.status >= 500) {
    logger.error(`[${requestId}] ${req.method} ${req.originalUrl} —`, err);
  } else {
    logger.warn(`[${requestId}] ${req.method} ${req.originalUrl} — ${apiError.status} ${apiError.message}`);
  }
  // Filet de sécurité (CORE-MESH-PREPROD-FINISH-001) : un message qui contient un nom de
  // variable serveur ou de clé reste au journal ci-dessus, la réponse porte un texte neutre.
  if (estMessageTechnique(apiError.message)) {
    logger.error(`[${requestId}] message technique masqué pour l'utilisateur (code ${apiError.code ?? 'aucun'})`);
  }

  const body = {
    success: false,
    /*
     * Code machine de l'erreur. **Ajout** au contrat, rien n'est retiré : les
     * clients existants lisent `success`, `message` et `requestId`, qui restent
     * inchangés.
     *
     * `ApiError` portait déjà ce code (`VALIDATION_ERROR`, `NOT_FOUND`,
     * `CONFLICT`…) sans jamais l'exposer : un client ne pouvait donc pas
     * distinguer deux erreurs de même statut autrement qu'en comparant des
     * messages destinés à être lus par des humains, et voués à changer. Le
     * statut HTTP seul ne suffit pas — 422 couvre aussi bien un champ manquant
     * qu'un type de fichier refusé.
     *
     * `null` quand l'erreur ne porte pas de code, plutôt que d'omettre la clé :
     * une clé toujours présente est plus simple à consommer.
     */
    code: apiError.code ?? null,
    // Message lisible dans la langue de la requête (le texte source reste
    // français dans le code ; voir shared/i18n).
    message: translateMessage(messagePublic(apiError.message), locale),
    requestId,
  };

  /*
   * Erreurs par champ : `field` et `code` inchangés ; `message` ajouté (langue
   * de la requête) quand l'émetteur ne l'a pas déjà fourni.
   */
  if (apiError.errors) {
    body.errors = Array.isArray(apiError.errors)
      ? apiError.errors.map((e) =>
          e && typeof e === 'object' && e.message === undefined && typeof e.code === 'string'
            ? { ...e, message: translateMessage(e.code, locale) }
            : e,
        )
      : apiError.errors;
  }
  if (apiError.details) body.details = apiError.details;
  // Pile d'appels en développement seulement, et JAMAIS si elle porte un nom technique :
  // sa première ligne reprend le message brut (RCA 2026-12-16, banc sur clone neuf).
  if (env.isDev && apiError.status >= 500 && !estMessageTechnique(err?.stack)) body.stack = err?.stack;
  // D6 — `Retry-After` uniquement pour une indisponibilité temporaire où un nouvel essai est sûr.
  if (apiError.status === 503 && Number.isInteger(apiError.details?.retryAfterSeconds)) {
    res.set?.('Retry-After', String(apiError.details.retryAfterSeconds));
  }

  return res.status(apiError.status).json(body);
};
