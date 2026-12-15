/**
 * Exigences CDC couvertes : SEC-04.
 *
 * Chaque identifiant renvoie à la règle appliquée dans ce fichier ; la preuve
 * exécutable correspondante est référencée dans `tests/` (voir docs/TRACEABILITY.md).
 */
import { ApiError } from '../shared/errors/ApiError.js';
import { PLATFORM_ROLES } from '../shared/permissions.js';

/** H-03 — fonction pure (testée) : rôles applicables dans l'organisation active. */
export const rolesEffectifs = (rolesOrganisationActive = [], rolesTousTenants = []) => [
  ...new Set([
    ...rolesOrganisationActive,
    ...rolesTousTenants.filter((role) => PLATFORM_ROLES.includes(role)),
  ]),
];

/**
 * Isolation tenant (CDC §3.4 / A.3, couche 4 du modèle d'autorisation).
 *
 * Le client ne fournit JAMAIS l'organizationId utilisé pour filtrer :
 * il peut seulement *choisir* une organisation à laquelle il appartient
 * (header `X-Organization-Id`). Le serveur vérifie l'appartenance.
 *
 * Tout service métier DOIT filtrer par `req.tenant.organizationId`.
 */
const resoudreTenant = (req, next, { tolerant }) => {
  if (!req.user) return next(ApiError.unauthorized());

  const { memberships } = req.user;
  if (!memberships?.length) {
    return next(ApiError.forbidden('Aucune organisation associée à ce compte'));
  }

  const requested = req.headers['x-organization-id'];

  let membership;
  let ignoree = false;
  if (requested) {
    membership = memberships.find((m) => m.organizationId === requested);
    if (!membership && tolerant) {
      // Découverte du contexte (`GET /me`) : une organisation mémorisée qui
      // n'est plus (ou n'a jamais été) la sienne est IGNORÉE, sans rien
      // révéler — le choix se fait parmi SES adhésions. Sinon le client ne
      // pourrait jamais apprendre quelle organisation choisir.
      ignoree = true;
    } else if (!membership) {
      // 404 volontaire : on ne révèle pas l'existence d'une organisation tierce.
      return next(ApiError.notFound('Organisation introuvable'));
    }
  }
  if (!membership) {
    // Par défaut : l'organisation individuelle du producteur (CDC D2),
    // sinon la première organisation active.
    membership =
      memberships.find((m) => m.organization.type === 'INDIVIDUAL') ?? memberships[0];
  }

  req.tenant = {
    organizationId: membership.organizationId,
    organization: membership.organization,
    roles: membership.roles,
    /**
     * H-03 — rôles effectifs = rôles de l'organisation active + rôles de
     * plateforme portés ailleurs. Les rôles métier d'une AUTRE organisation ne
     * s'appliquent jamais ici (isolation des rôles par tenant).
     */
    effectiveRoles: rolesEffectifs(membership.roles, req.user.roles),
    /**
     * Permissions de communication transmises par la source d'identité (V1 /
     * CORE-MESH) pour CETTE organisation. Vides = calcul local depuis les rôles
     * (`shared/permissions.js`).
     */
    permissions: Array.isArray(membership.permissions) ? membership.permissions : [],
    /** true : `X-Organization-Id` ne désignait pas une adhésion (mode tolérant). */
    requestedOrganizationIgnored: ignoree,
  };

  return next();
};

export const resolveTenant = (req, _res, next) => resoudreTenant(req, next, { tolerant: false });

/**
 * Variante RÉSERVÉE à la découverte du contexte (`GET /me`) : un
 * `X-Organization-Id` hors adhésions retombe sur l'organisation par défaut au
 * lieu d'une 404 (organisation mémorisée périmée côté client). Toutes les
 * autres routes gardent `resolveTenant` (404).
 */
export const resolveTenantDecouverte = (req, _res, next) => resoudreTenant(req, next, { tolerant: true });

/**
 * Vérifie qu'une ressource appartient bien au tenant courant.
 * À appeler dans les services avec la ressource déjà chargée.
 * Renvoie une 404 (et non 403) pour ne pas confirmer son existence.
 */
export const assertOwnership = (resource, organizationId, label = 'Ressource') => {
  if (!resource || resource.deletedAt) throw ApiError.notFound(`${label} introuvable`);
  if (resource.organizationId !== organizationId) throw ApiError.notFound(`${label} introuvable`);
  return resource;
};
