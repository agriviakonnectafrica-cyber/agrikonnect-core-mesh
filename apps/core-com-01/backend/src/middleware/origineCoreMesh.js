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

export const origineCoreMesh = (req, _res, next) => {
  const charges = liensCoreMesh();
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
