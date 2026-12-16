/**
 * Levée de MSG-01 (décision métier validée le 2026-12-09) — ESPACE PERSONNEL.
 *
 * Une conversation directe et un appel audio sont désormais possibles entre
 * deux utilisateurs actifs quelconques : indépendant ↔ indépendant,
 * indépendant ↔ membre, membres d'une même organisation ou d'organisations
 * différentes.
 *
 * La messagerie reste indexée par « espaces » (`participantOrgIds`,
 * `senderOrgId`, clés de stockage, rooms temps réel) : chaque personne reçoit
 * un espace de communication PERSONNEL, `perso-<userId>`, dont elle est le
 * seul membre. Ce n'est PAS une organisation V1 : il n'existe que dans
 * l'annuaire de communication (projection propre CORE-COM-01), n'est jamais
 * listé comme organisation, ne porte aucun rôle et aucune permission métier.
 * V1 reste propriétaire de l'identité, des organisations et du RBAC.
 *
 * Permissions de l'espace personnel : celles de communication que la
 * personne détient déjà dans au moins une de ses organisations (hors
 * modération), ou le socle « personne » si elle n'a aucune
 * organisation (indépendant). Un compte sans droit de messagerie nulle part
 * n'en obtient donc pas par ce biais.
 */
import { peut } from './permissions.js';

export const PREFIXE_ESPACE_PERSONNEL = 'perso-';
export const TYPE_ESPACE_PERSONNEL = 'PERSONAL';

/** Socle d'un utilisateur indépendant (aucune organisation). */
export const PERMISSIONS_INDEPENDANT = Object.freeze([
  'messages.read', 'messages.write', 'calls.start', 'calls.join',
  'notifications.read', 'notifications.write',
]);

/** Permissions reportables d'une organisation vers l'espace personnel. */
const REPORTABLES = PERMISSIONS_INDEPENDANT;

export const idEspacePersonnel = (userId) => `${PREFIXE_ESPACE_PERSONNEL}${userId}`;
export const estEspacePersonnel = (id) => typeof id === 'string' && id.startsWith(PREFIXE_ESPACE_PERSONNEL);
export const userIdDeLEspace = (id) => (estEspacePersonnel(id) ? id.slice(PREFIXE_ESPACE_PERSONNEL.length) : null);

/** Permissions de l'espace personnel déduites des adhésions réelles. */
export const permissionsPersonnelles = (adhesions = []) => {
  const reelles = adhesions.filter((m) => !estEspacePersonnel(m.organizationId));
  if (reelles.length === 0) return [...PERMISSIONS_INDEPENDANT];
  return REPORTABLES.filter((p) => reelles.some((m) => peut(m, p)));
};

const nomComplet = (profil) => `${profil?.firstName ?? ''} ${profil?.lastName ?? ''}`.trim();

/** Organisation (annuaire) représentant l'espace personnel d'un profil. */
export const organisationPersonnelle = (profil, pays = null) => ({
  id: idEspacePersonnel(profil.id ?? profil.userId),
  name: nomComplet(profil) || 'Espace personnel',
  type: TYPE_ESPACE_PERSONNEL,
  slug: null,
  countryCode: pays,
  publicProfile: false,
});

/**
 * Ajoute (idempotent) l'adhésion à l'espace personnel d'un contexte
 * d'identité. Placée en DERNIER : l'organisation par défaut d'un membre ne
 * change pas ; un indépendant retombe sur son espace personnel (aucun
 * `X-Organization-Id` requis).
 */
export const avecEspacePersonnel = (profil) => {
  if (!profil?.id) return profil;
  const reelles = (profil.memberships ?? []).filter((m) => !estEspacePersonnel(m.organizationId));
  const pays = reelles.map((m) => m.organization?.countryCode).find(Boolean) ?? null;
  const organisation = organisationPersonnelle(profil, pays);
  return {
    ...profil,
    memberships: [
      ...reelles,
      {
        organizationId: organisation.id,
        roles: [],
        permissions: permissionsPersonnelles(reelles),
        status: 'ACTIVE',
        organization: organisation,
      },
    ],
  };
};

/** Espaces depuis lesquels la requête agit : organisation active + espace personnel. */
export const espacesDe = (req) =>
  [...new Set([req?.tenant?.organizationId, req?.user?.id ? idEspacePersonnel(req.user.id) : null].filter(Boolean))];

/**
 * Espace de l'appelant dans une conversation : l'organisation active si elle
 * participe, sinon son espace personnel s'il participe, sinon `null`.
 */
export const espaceDansConversation = (participantOrgIds, req) => {
  const participants = participantOrgIds ?? [];
  return espacesDe(req).find((id) => participants.includes(id)) ?? null;
};

/** Paire triée d'utilisateurs → sujet d'une conversation directe entre personnes. */
export const sujetDirectPersonnes = (a, b) => `USR:${[String(a), String(b)].sort().join(':')}`;
