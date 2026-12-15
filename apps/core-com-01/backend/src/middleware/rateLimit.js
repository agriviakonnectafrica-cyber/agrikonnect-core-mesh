/**
 * Limitation de débit — Push, Messagerie, Appels, Synchronisation Offline.
 *
 * Seuls les limiteurs réellement montés sont déclarés ici :
 *  - `globalLimiter` : toute l'API, par IP (clé par défaut de la bibliothèque,
 *    qui regroupe déjà les adresses IPv6 par sous-réseau /56) ;
 *  - `writeLimiter`  : écritures (messages, blocages, appels, appareils push),
 *    par utilisateur authentifié, sinon par IP.
 *
 * Les limiteurs des anciens modules V1 (authentification publique, contact,
 * import de membres, fiches publiques) sont retirés avec ces modules.
 */
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { env } from '../config/env.js';
import { MagasinPartageAvecRepli } from './rateLimitStore.js';

/**
 * Magasin partagé (PostgreSQL) quand `env.rateLimitStore === 'postgres'`
 * (défaut en production), avec repli automatique en mémoire si la base est
 * indisponible. `passOnStoreError: false` : une erreur imprévue bloque la
 * requête plutôt que de la laisser passer sans limite.
 */
const magasinPartage = (prefixe) =>
  env.rateLimitStore === 'postgres'
    ? { store: new MagasinPartageAvecRepli(prefixe), passOnStoreError: false }
    : {};

/**
 * Clé « utilisateur authentifié », sinon IP.
 *
 * Le repli IP passe OBLIGATOIREMENT par `ipKeyGenerator` : utiliser `req.ip`
 * brut laisserait un client IPv6 changer d'adresse dans son préfixe (/64 ou
 * plus large) pour obtenir un nouveau compteur à chaque requête
 * (ERR_ERL_KEY_GEN_IPV6).
 */
export const cleUtilisateur = (req) =>
  req.user?.id ? `user:${req.user.id}` : `ip:${ipKeyGenerator(req.ip ?? '')}`;

/**
 * Corps d'erreur des limiteurs : `code` au niveau racine, comme
 * `errorHandler.js`, et répété dans `errors[0].code`.
 */
const errorBody = (code, message) => ({
  success: false,
  code,
  message,
  errors: [{ field: null, code }],
});

/** Limite globale sur l'API, par IP : 1 000 requêtes / 15 min en production. */
export const LIMITE_GLOBALE_PRODUCTION = 1_000;
export const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.isProd ? LIMITE_GLOBALE_PRODUCTION : 10_000,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: errorBody('RATE_LIMITED', 'Trop de requêtes, réessaie plus tard'),
});

/**
 * Écritures (messages, blocages, appels, appareils push) : 30 / min par
 * utilisateur en production. À monter APRÈS `authenticate` pour compter par
 * compte ; sans utilisateur, le compteur reste actif par IP.
 */
export const writeLimiter = rateLimit({
  ...magasinPartage('writeLimiter'),
  windowMs: 60 * 1000,
  limit: env.isProd ? 30 : 1_000,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: cleUtilisateur,
  message: errorBody('WRITE_RATE_LIMITED', 'Trop d\'écritures, réessaie dans une minute'),
});
