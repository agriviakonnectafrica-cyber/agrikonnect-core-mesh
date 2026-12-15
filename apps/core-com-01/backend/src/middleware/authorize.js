/**
 * Exigences CDC couvertes : SEC-03.
 *
 * Chaque identifiant renvoie à la règle appliquée dans ce fichier ; la preuve
 * exécutable correspondante est référencée dans `tests/` (voir docs/TRACEABILITY.md).
 */
import { ApiError } from '../shared/errors/ApiError.js';
import { can } from '../shared/permissions.js';

/**
 * Couche 2 du modèle d'autorisation : permission requise (CDC A.2).
 * À utiliser après `authenticate` et, pour les routes privées, après `resolveTenant`.
 *
 *   router.post('/', authenticate, resolveTenant, authorize('messages.write'), handler)
 *
 * Source des droits : les permissions transmises par l'IdentityContext pour
 * l'organisation active si elles existent, sinon la matrice locale des
 * permissions de COMMUNICATION (`shared/permissions.js`).
 *
 * Plusieurs permissions peuvent être passées : elles sont alors **alternatives**
 * (une seule suffit) — utile pour les écrans de modération accessibles à
 * plusieurs équipes.
 */
export const autorise = (req, permission) => {
  const fournies = req.tenant?.permissions;
  // Permissions transmises par la source d'identité : elles font foi.
  if (Array.isArray(fournies) && fournies.length > 0) return fournies.includes(permission);
  return can(req.tenant?.effectiveRoles ?? req.user?.roles ?? [], permission);
};

export const authorize = (...permissions) => (req, _res, next) => {
  const allowed = permissions.some((permission) => autorise(req, permission));
  if (!allowed) {
    return next(ApiError.forbidden(`Permission requise : ${permissions.join(' ou ')}`));
  }
  next();
};
