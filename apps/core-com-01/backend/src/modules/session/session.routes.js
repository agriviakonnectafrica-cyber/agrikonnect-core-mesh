/**
 * `GET /me` — contexte de l'utilisateur COURANT pour les clients Web et Mobile.
 *
 * Ce n'est PAS un module d'authentification : aucune connexion, aucun jeton
 * émis, aucun compte créé. La route renvoie l'identité déjà résolue par
 * `authenticate` (IdentityContext : V1 / CORE-MESH, ou identité de
 * développement local quand `DEV_OPEN_ACCESS=true`) et les SEULES permissions
 * de communication utiles pour afficher Discussions, Appels audio et
 * Notifications. Le serveur
 * revérifie chaque permission sur chaque route : cette liste ne sert qu'à
 * l'affichage.
 */
import { Router } from 'express';
import { asyncHandler } from '../../shared/http/asyncHandler.js';
import { success } from '../../shared/http/response.js';
import { authenticate } from '../../middleware/auth.js';
import { resolveTenantDecouverte } from '../../middleware/tenant.js';
import { PERMISSIONS_COMMUNICATION, peut } from '../../shared/permissions.js';

export { PERMISSIONS_COMMUNICATION };

/**
 * Permissions de communication de l'organisation active : celles transmises
 * par la source d'identité si présentes, sinon la matrice locale des rôles.
 * Accepte aussi une simple liste de rôles (compatibilité).
 */
export const permissionsCommunication = (tenant = []) => {
  const adhesion = Array.isArray(tenant) ? { roles: tenant } : { roles: tenant.effectiveRoles ?? tenant.roles ?? [], permissions: tenant.permissions };
  return PERMISSIONS_COMMUNICATION.filter((permission) => peut(adhesion, permission));
};

/** Projection publique : jamais de statut interne, de MFA ni de préférence privée. */
export const projectionUtilisateur = (user) => {
  const profile = user.profile ?? {};
  return {
    id: user.id,
    email: user.email ?? null,
    phone: user.phone ?? null,
    firstName: profile.firstName ?? '',
    lastName: profile.lastName ?? '',
    locale: profile.locale ?? 'fr',
    avatarUrl: profile.avatarUrl ?? null,
    emailVerified: Boolean(user.emailConfirmed),
    phoneVerified: Boolean(user.phoneVerified),
    organizations: (user.memberships ?? []).map((m) => ({
      id: m.organizationId,
      name: m.organization?.name ?? '',
      slug: m.organization?.slug ?? null,
      type: m.organization?.type ?? null,
      countryCode: m.organization?.countryCode ?? null,
      roles: m.roles ?? [],
    })),
  };
};

const router = Router();

// `/comm/me` découvre le contexte : une organisation mémorisée périmée est ignorée
// (l'appelant reçoit son organisation active réelle et doit l'adopter).
router.get('/', authenticate, resolveTenantDecouverte, asyncHandler(async (req, res) =>
  success(res, {
    user: projectionUtilisateur(req.user),
    activeOrganizationId: req.tenant.organizationId,
    requestedOrganizationIgnored: req.tenant.requestedOrganizationIgnored,
    permissions: permissionsCommunication(req.tenant),
    devOpenAccess: Boolean(req.user.devOpenAccess),
  })));

export default router;
