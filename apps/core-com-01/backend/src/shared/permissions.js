/**
 * Permissions de COMMUNICATION — matrice locale de repli.
 *
 * V1 reste propriétaire du RBAC (charte § 2.1, § 6.5). Quand l'IdentityContext
 * transmet les permissions de l'organisation active (`permissions`), ce sont
 * elles qui font foi (voir `middleware/authorize.js`). Cette matrice ne sert
 * qu'en l'absence de permissions transmises (développement local, source V1
 * qui ne fournit que des rôles) et ne couvre QUE la communication : aucune
 * permission métier V1 (exploitations, cultures, marché, gouvernance…).
 *
 * Les rôles cités sont ceux de V1 ; ils ne sont pas définis ici.
 */

/** Acteurs de la messagerie, des statuts et des appels (décision V1 du 2026-12-01). */
const COMMUNICATION = Object.freeze([
  'FARMER', 'COOPERATIVE_ADMIN', 'COOPERATIVE_MEMBER', 'AGRICULTURAL_COMPANY',
  'SUPPORT_AGENT', 'BUYER', 'SUPPLIER', 'TRANSPORTER', 'AGRONOMIST', 'LAB_PARTNER',
  'MODERATOR', 'ADMIN', 'SUPER_ADMIN',
]);
const ADMINISTRATION = Object.freeze(['ADMIN', 'SUPER_ADMIN']);
const MODERATION = Object.freeze(['MODERATOR', ...ADMINISTRATION]);
/** Lecteurs du suivi de remise SMS (exploitants et agronomes). */
const SUIVI_SMS = Object.freeze(['FARMER', 'COOPERATIVE_ADMIN', 'COOPERATIVE_MEMBER', 'AGRICULTURAL_COMPANY', 'AGRONOMIST', 'VERIFIER', ...ADMINISTRATION]);
const TOUS = Object.freeze(['*']);

export const PERMISSIONS = Object.freeze({
  'messages.read': COMMUNICATION,
  'messages.write': COMMUNICATION,
  'messages.moderate': MODERATION,
  'calls.start': COMMUNICATION,
  'calls.join': COMMUNICATION,
  'notifications.read': TOUS,
  'notifications.write': TOUS,
  /** Chacun gère SON consentement SMS. */
  'sms.consent': TOUS,
  'sms.read': SUIVI_SMS,
  /** Envoi SMS manuel : administrateurs seulement (coût par message). */
  'sms.send': ADMINISTRATION,
});

/** Liste exposée par `GET /me` (ordre stable). */
export const PERMISSIONS_COMMUNICATION = Object.freeze(Object.keys(PERMISSIONS));

/**
 * Vérifie si l'un des rôles possède la permission (matrice locale).
 * @param {string[]} roles rôles effectifs (organisation active + rôles de plateforme)
 * @param {string} permission ex. "messages.write"
 */
export const can = (roles = [], permission) => {
  const allowed = PERMISSIONS[permission];
  if (!allowed) return false;
  if (allowed.includes('*')) return true;
  return roles.some((role) => allowed.includes(role));
};

/**
 * Décision pour une adhésion : permissions transmises par la source
 * d'identité si présentes, sinon matrice locale sur les rôles.
 * @param {{ roles?: string[], permissions?: string[] }} adhesion
 */
export const peut = (adhesion, permission) => {
  const fournies = adhesion?.permissions;
  if (Array.isArray(fournies) && fournies.length > 0) return fournies.includes(permission);
  return can(adhesion?.roles ?? [], permission);
};

/**
 * Rôles « de plateforme » de V1 : ils valent quelle que soit l'organisation
 * active (gouvernance, vérification, expertise transverse). Les autres rôles
 * ne valent que dans l'organisation qui les porte.
 */
export const PLATFORM_ROLES = Object.freeze([
  'ADMIN', 'SUPER_ADMIN', 'MODERATOR', 'COUNTRY_ADMIN', 'DATA_STEWARD', 'VERIFIER', 'LAB_PARTNER', 'ACADEMIA_ADMIN', 'AGRONOMIST',
]);
