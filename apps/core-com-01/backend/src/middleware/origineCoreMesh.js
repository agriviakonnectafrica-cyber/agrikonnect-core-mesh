/**
 * Origine CORE-MESH de chaque appel : quel Bloc, quelle version (V1 à V10).
 *
 * Les clients posent `X-Source-Bloc` / `X-Source-Version` (SDK CORE-MESH).
 * Quand les liens CORE-MESH sont chargés, l'origine est validée par la
 * topologie officielle du paquet `@agrikonnect/core-com-links` :
 *  - couple incohérent ou version inconnue → 400 SOURCE_INCOHERENTE ;
 *  - aucun en-tête → origine par défaut de l'instance (non déclarée) ;
 *  - sinon → `req.coreMeshOrigine`, recopiée dans l'audit local puis relayée,
 *    signée, vers COMP-01 (CORE-OBS-01).
 * Liens non chargés (tests, CORE_AUDIT_PROVIDER=none) : middleware inerte.
 */
import { ApiError } from '../shared/errors/ApiError.js';
import { liensCoreMesh } from '../ports/coreMeshLinksPort.js';
import { env } from '../config/env.js';

/**
 * Q14-B — drapeau lu À CHAQUE requête (variable d'environnement, sinon valeur
 * validée au démarrage) : un test peut exercer les deux états dans le même
 * processus ; en exploitation, la bascule reste « variable + redémarrage ».
 */
export const origineStricte = () => (process.env.COREMESH_ORIGINE_STRICTE ?? env.COREMESH_ORIGINE_STRICTE) === 'true';

/** Méthodes d'écriture : Idempotency-Key exigée en mode strict. */
const METHODES_MUTANTES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Chemins hors exigences strictes : santé, documentation et webhook LiveKit
 * (signé par LiveKit, qui n'envoie ni origine ni clé d'idempotence).
 */
const estExempte = (req) => {
  const chemin = req.path ?? req.url ?? '';
  return req.method === 'OPTIONS'
    || chemin.startsWith(`${env.apiPrefix}/health`) || chemin === '/health'
    || chemin.startsWith(`${env.apiPrefix}/docs`)
    || chemin.startsWith(`${env.apiPrefix}/webhooks/`);
};

export const origineCoreMesh = (req, _res, next) => {
  const charges = liensCoreMesh();
  const strict = origineStricte() && !estExempte(req);
  if (strict) {
    // Sans topologie chargée, l'origine est invérifiable : refus (jamais d'acceptation par défaut).
    if (!charges) return next(new ApiError(503, 'Origine CORE-MESH invérifiable : topologie non chargée', { code: 'ORIGINE_INVERIFIABLE' }));
    if (!req.headers['x-source-bloc'] || !req.headers['x-source-version']) {
      return next(new ApiError(400, 'Origine requise : en-têtes X-Source-Bloc et X-Source-Version', { code: 'SOURCE_INCOHERENTE' }));
    }
    const cle = req.headers['idempotency-key'];
    if (METHODES_MUTANTES.has(req.method) && (!cle || String(cle).length < 8 || String(cle).length > 200)) {
      return next(new ApiError(400, 'En-tête Idempotency-Key requis (généré par le client, 8 à 200 caractères)', { code: 'IDEMPOTENCY_KEY_REQUIRED' }));
    }
  }
  if (!charges) return next();
  try {
    req.coreMeshOrigine = charges.paquet.origineDepuisEntetes(req.headers, charges.liens.origineParDefaut);
    return next();
  } catch (erreur) {
    if (erreur?.code === 'SOURCE_INCOHERENTE') {
      return next(new ApiError(400, erreur.message, { code: 'SOURCE_INCOHERENTE' }));
    }
    return next(erreur);
  }
};
