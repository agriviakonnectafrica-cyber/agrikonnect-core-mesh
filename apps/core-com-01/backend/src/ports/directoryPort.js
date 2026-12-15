/**
 * Annuaire de communication — projection PROPRE (`comm_directory_*`).
 *
 * Exigence : AUCUNE dépendance SQL aux tables V1 (`profiles`, `memberships`,
 * `organizations`). L'identité arrive comme un IdentityContext abstrait
 * (V1 `/me`, passerelle CORE-MESH ou identité de développement) ; ce module
 * en conserve la projection minimale nécessaire à la communication :
 *  - qui sont les membres ACTIFS d'une organisation (destinataires, invitables,
 *    rooms temps réel) ;
 *  - nom affiché, langue, téléphone (SMS) ;
 *  - organisations listables comme contacts.
 *
 * Sources d'alimentation (colonne `source`) :
 *  - `identity_context` : chaque contexte résolu (auto-enrôlement de l'appelant) ;
 *  - `integration` : fiches poussées par V1 (`POST /integration/directory`) ;
 *  - `dev` : identités de développement local (`dev/identites.local.json`).
 *
 * Cible CORE-MESH : modèle de lecture de CORE-COM-01 (COMP-05), alimenté par les
 * événements d'identité V1 relayés par CORE-EVT-02 (voir
 * COREMESH-DIRECT-IMPLANTATION-MAP.md). Ce module ne décide d'aucune règle
 * d'identité : il reflète ce que la source lui transmet.
 */
import { createHash } from 'node:crypto';

import { prisma } from '../config/prisma.js';
import { logger } from '../shared/http/logger.js';
import { estEspacePersonnel, idEspacePersonnel, organisationPersonnelle, permissionsPersonnelles, PERMISSIONS_INDEPENDANT, PREFIXE_ESPACE_PERSONNEL } from '../shared/espacesPersonnels.js';

export const SOURCES_ANNUAIRE = Object.freeze(['identity_context', 'integration', 'dev']);
export const ROLES_MODERATION = Object.freeze(['MODERATOR', 'ADMIN', 'SUPER_ADMIN']);

/** Intervalle minimal entre deux synchronisations identiques d'un même utilisateur. */
const INTERVALLE_SYNCHRO_MS = 5 * 60 * 1000;
const derniereSynchro = new Map();

const empreinte = (valeur) => createHash('sha256').update(JSON.stringify(valeur)).digest('hex');
const texte = (v, max = 200) => (v === undefined || v === null ? null : String(v).slice(0, max));
const liste = (v) => (Array.isArray(v) ? [...new Set(v.map(String))] : []);

/**
 * Forme normalisée d'un contexte d'identité (sortie des adaptateurs
 * IdentityContextPort) avant projection.
 */
export const ficheDepuisContexte = (contexte) => ({
  userId: String(contexte.id),
  firstName: texte(contexte.firstName, 100) ?? '',
  lastName: texte(contexte.lastName, 100) ?? '',
  phone: texte(contexte.phone, 32),
  phoneVerifiedAt: contexte.phoneVerifiedAt ? new Date(contexte.phoneVerifiedAt) : null,
  emailVerified: Boolean(contexte.emailVerifiedAt ?? contexte.emailVerified),
  locale: texte(contexte.locale, 10) ?? 'fr',
  avatarUrl: texte(contexte.avatarUrl, 500),
  status: ['ACTIVE', 'SUSPENDED', 'DELETED'].includes(contexte.status) ? contexte.status : 'ACTIVE',
  memberships: (contexte.memberships ?? []).map((m) => ({
    organizationId: String(m.organizationId),
    roles: liste(m.roles),
    permissions: liste(m.permissions),
    organization: {
      id: String(m.organizationId),
      name: texte(m.organization?.name, 200) ?? '',
      type: texte(m.organization?.type, 60),
      slug: texte(m.organization?.slug, 120),
      countryCode: texte(m.organization?.countryCode, 2),
      ...(typeof m.organization?.publicProfile === 'boolean' ? { publicProfile: m.organization.publicProfile } : {}),
    },
  })),
});

/**
 * Projette une fiche (utilisateur + adhésions + organisations). Les adhésions
 * absentes de la fiche passent INACTIVE : la source d'identité liste toutes
 * les adhésions ACTIVES de la personne.
 */
export const projeterFiche = async (fiche, { source, db = prisma, maintenant = new Date() }) => {
  const { memberships, ...utilisateur } = fiche;
  await db.$transaction(async (tx) => {
    await tx.commDirectoryUser.upsert({
      where: { userId: utilisateur.userId },
      create: { ...utilisateur, source, syncedAt: maintenant },
      update: { ...utilisateur, source, syncedAt: maintenant },
    });
    for (const m of memberships) {
      const { id, publicProfile, ...org } = m.organization;
      // Une valeur absente de la fiche n'efface jamais une valeur déjà projetée.
      const connus = Object.fromEntries(Object.entries(org).filter(([, v]) => v !== null && v !== ''));
      // eslint-disable-next-line no-await-in-loop
      await tx.commDirectoryOrganization.upsert({
        where: { id },
        create: { id, ...org, ...(publicProfile !== undefined ? { publicProfile } : {}), active: true, source, syncedAt: maintenant },
        // Un contexte d'utilisateur ne retire jamais la visibilité publique décidée par V1.
        update: { ...connus, ...(publicProfile !== undefined ? { publicProfile } : {}), active: true, syncedAt: maintenant },
      });
      // eslint-disable-next-line no-await-in-loop
      await tx.commDirectoryMembership.upsert({
        where: { userId_organizationId: { userId: utilisateur.userId, organizationId: id } },
        create: { userId: utilisateur.userId, organizationId: id, roles: m.roles, permissions: m.permissions, status: 'ACTIVE', syncedAt: maintenant },
        update: { roles: m.roles, permissions: m.permissions, status: 'ACTIVE', syncedAt: maintenant },
      });
    }
    await tx.commDirectoryMembership.updateMany({
      where: {
        userId: utilisateur.userId,
        status: 'ACTIVE',
        organizationId: { notIn: memberships.map((m) => m.organizationId) },
        // MSG-01 levée : une fiche V1 (import) ne liste pas l'espace personnel ; il n'est jamais désactivé ainsi.
        NOT: { organizationId: { startsWith: PREFIXE_ESPACE_PERSONNEL } },
      },
      data: { status: 'INACTIVE', syncedAt: maintenant },
    });
  });
};

/**
 * Auto-enrôlement : projette le contexte de l'appelant. Non bloquant (une
 * panne de projection n'empêche pas la requête de l'appelant lui-même) et
 * limité à une écriture par empreinte et par intervalle.
 */
export const synchroniserContexte = async (contexte, { source = 'identity_context', db = prisma, forcer = false } = {}) => {
  if (!contexte?.id) return false;
  const fiche = ficheDepuisContexte(contexte);
  const signature = empreinte(fiche);
  const precedente = derniereSynchro.get(fiche.userId);
  if (!forcer && precedente && precedente.signature === signature && Date.now() - precedente.at < INTERVALLE_SYNCHRO_MS) return false;
  try {
    await projeterFiche(fiche, { source, db });
    derniereSynchro.set(fiche.userId, { signature, at: Date.now() });
    if (derniereSynchro.size > 20_000) derniereSynchro.delete(derniereSynchro.keys().next().value);
    return true;
  } catch (erreur) {
    logger.warn('[annuaire] projection du contexte impossible :', erreur?.message ?? erreur);
    return false;
  }
};

/** Tests uniquement. */
export const oublierSynchronisations = () => derniereSynchro.clear();

/* ───────────────────────────── Lectures ───────────────────────────── */

const ADHESION_ACTIVE = { status: 'ACTIVE', organization: { active: true } };

/** Contexte d'identité reconstruit depuis la projection (même forme que les adaptateurs). */
export const lireIdentite = async (userId, { db = prisma } = {}) => {
  const u = await db.commDirectoryUser.findUnique({
    where: { userId },
    include: { memberships: { where: ADHESION_ACTIVE, include: { organization: true } } },
  });
  if (!u) return null;
  return {
    id: u.userId,
    email: null,
    phone: u.phone,
    status: u.status,
    deletedAt: u.status === 'DELETED' ? u.syncedAt : null,
    emailVerifiedAt: u.emailVerified ? u.syncedAt : null,
    phoneVerifiedAt: u.phoneVerifiedAt,
    firstName: u.firstName,
    lastName: u.lastName,
    locale: u.locale,
    avatarUrl: u.avatarUrl,
    memberships: u.memberships.map((m) => ({
      organizationId: m.organizationId,
      roles: m.roles,
      permissions: m.permissions,
      status: m.status,
      organization: {
        id: m.organization.id, type: m.organization.type, name: m.organization.name,
        slug: m.organization.slug, countryCode: m.organization.countryCode, publicProfile: m.organization.publicProfile,
      },
    })),
  };
};

/** Personne connue et non supprimée (blocage, notification de test). */
export const utilisateurConnu = async (userId, { db = prisma } = {}) =>
  Boolean(await db.commDirectoryUser.findFirst({ where: { userId, status: { not: 'DELETED' } }, select: { userId: true } }));

/**
 * Membres ACTIFS (compte ACTIF, organisation active) des organisations
 * données. `exclure` : identifiants d'utilisateurs à écarter.
 */
export const membresActifs = async (organizationIds, { exclure = [], take = 500, db = prisma } = {}) => {
  if (!organizationIds?.length) return [];
  const lignes = await db.commDirectoryMembership.findMany({
    where: {
      organizationId: { in: organizationIds },
      ...ADHESION_ACTIVE,
      user: { status: 'ACTIVE' },
      ...(exclure.length ? { userId: { notIn: exclure } } : {}),
    },
    include: { user: { select: { firstName: true, lastName: true, avatarUrl: true } }, organization: { select: { name: true } } },
    orderBy: { joinedAt: 'asc' },
    take,
  });
  return lignes.map((m) => ({
    userId: m.userId,
    organizationId: m.organizationId,
    roles: m.roles,
    firstName: m.user.firstName,
    lastName: m.user.lastName,
    avatarUrl: m.user.avatarUrl,
    organizationName: m.organization.name,
  }));
};

/** Adhésions ACTIVES d'une personne parmi des organisations (compte ACTIF). */
export const adhesionsActives = async (userId, organizationIds, { db = prisma } = {}) => {
  if (!organizationIds?.length) return [];
  return db.commDirectoryMembership.findMany({
    where: { userId, organizationId: { in: organizationIds }, ...ADHESION_ACTIVE, user: { status: 'ACTIVE' } },
    select: { organizationId: true, roles: true },
  });
};

/** Organisations actives par identifiant (option : restreintes à un pays). */
export const organisations = async (ids, { pays = null, db = prisma } = {}) => {
  if (!ids?.length) return [];
  return db.commDirectoryOrganization.findMany({
    where: { id: { in: ids }, active: true, ...(pays ? { countryCode: pays } : {}) },
    select: { id: true, name: true, type: true, slug: true, countryCode: true, createdAt: true },
  });
};

/**
 * Organisations proposées comme contacts : profil public ACTIVÉ dans le pays
 * de l'organisation active ; toutes les organisations actives pour la
 * modération de la plateforme.
 */
export const organisationsListables = async ({ exclure, pays, toutes = false, take = 100, db = prisma }) =>
  db.commDirectoryOrganization.findMany({
    where: {
      active: true,
      // Les espaces personnels ne sont jamais proposés comme organisations.
      NOT: { id: { startsWith: PREFIXE_ESPACE_PERSONNEL } },
      ...(exclure ? { id: { not: exclure } } : {}),
      ...(toutes ? {} : { countryCode: pays ?? '', publicProfile: true }),
    },
    select: { id: true, name: true, type: true, countryCode: true },
    orderBy: { name: 'asc' },
    take,
  });

/**
 * MSG-01 levée — personnes joignables : TOUS les comptes ACTIFS de l'annuaire
 * (avec ou sans organisation), sauf `exclure`. `recherche` : prénom, nom ou
 * identifiant (insensible à la casse). Chaque personne porte ses
 * organisations réelles actives (jamais son espace personnel).
 */
const MOTIF_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const personnesJoignables = async ({ exclure = [], recherche = '', take = 300, db = prisma } = {}) => {
  const q = String(recherche ?? '').trim().slice(0, 100);
  const lignes = await db.commDirectoryUser.findMany({
    where: {
      status: 'ACTIVE',
      ...(exclure.length ? { userId: { notIn: exclure } } : {}),
      ...(q ? { OR: [
        { firstName: { contains: q, mode: 'insensitive' } },
        { lastName: { contains: q, mode: 'insensitive' } },
        ...(MOTIF_UUID.test(q) ? [{ userId: q.toLowerCase() }] : []),
      ] } : {}),
    },
    select: {
      userId: true, firstName: true, lastName: true, avatarUrl: true,
      memberships: { where: { ...ADHESION_ACTIVE, NOT: { organizationId: { startsWith: PREFIXE_ESPACE_PERSONNEL } } }, select: { organizationId: true, roles: true, organization: { select: { name: true, type: true, countryCode: true } } } },
    },
    orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    take,
  });
  return lignes.map((u) => ({
    userId: u.userId,
    firstName: u.firstName,
    lastName: u.lastName,
    avatarUrl: u.avatarUrl,
    organisations: u.memberships.map((m) => ({ id: m.organizationId, roles: m.roles, ...m.organization })),
  }));
};

/**
 * MSG-01 levée — garantit l'espace personnel (organisation + adhésion ACTIVE)
 * d'une personne ACTIVE de l'annuaire, même si elle ne s'est pas reconnectée
 * depuis la décision. Renvoie l'identifiant de l'espace, ou `null` si la
 * personne n'est pas un compte actif connu.
 */
export const assurerEspacePersonnel = async (userId, { db = prisma } = {}) => {
  const u = await db.commDirectoryUser.findUnique({
    where: { userId },
    select: { userId: true, firstName: true, lastName: true, status: true, memberships: { where: ADHESION_ACTIVE, select: { organizationId: true, roles: true, permissions: true, organization: { select: { countryCode: true } } } } },
  });
  if (!u || u.status !== 'ACTIVE') return null;
  const id = idEspacePersonnel(u.userId);
  if (u.memberships.some((m) => m.organizationId === id)) return id;
  const reelles = u.memberships.filter((m) => !estEspacePersonnel(m.organizationId));
  const { id: _id, publicProfile, ...org } = organisationPersonnelle(u, reelles.map((m) => m.organization?.countryCode).find(Boolean) ?? null);
  const permissions = reelles.length ? permissionsPersonnelles(reelles) : [...PERMISSIONS_INDEPENDANT];
  const maintenant = new Date();
  await db.commDirectoryOrganization.upsert({
    where: { id },
    create: { id, ...org, publicProfile, active: true, source: 'identity_context', syncedAt: maintenant },
    update: { active: true, syncedAt: maintenant },
  });
  await db.commDirectoryMembership.upsert({
    where: { userId_organizationId: { userId: u.userId, organizationId: id } },
    create: { userId: u.userId, organizationId: id, roles: [], permissions, status: 'ACTIVE', syncedAt: maintenant },
    update: { status: 'ACTIVE', syncedAt: maintenant },
  });
  return id;
};

/** Langue de chaque destinataire (repli : absent de la Map). */
export const langues = async (userIds, { db = prisma } = {}) => {
  if (!userIds?.length) return new Map();
  const lignes = await db.commDirectoryUser.findMany({ where: { userId: { in: userIds } }, select: { userId: true, locale: true } });
  return new Map(lignes.map((l) => [l.userId, l.locale]));
};

/** Noms affichés (prénom, nom) par utilisateur. */
export const noms = async (userIds, { db = prisma } = {}) => {
  if (!userIds?.length) return new Map();
  const lignes = await db.commDirectoryUser.findMany({ where: { userId: { in: userIds } }, select: { userId: true, firstName: true, lastName: true } });
  return new Map(lignes.map((l) => [l.userId, { firstName: l.firstName, lastName: l.lastName }]));
};

/**
 * Coordonnées SMS : numéro, vérification, et une adhésion ACTIVE imputable
 * (parmi `organizationIds` si l'appelant les connaît).
 */
export const coordonneesSms = async (userId, { organizationIds = null, db = prisma } = {}) => {
  const u = await db.commDirectoryUser.findUnique({
    where: { userId },
    select: {
      phone: true,
      phoneVerifiedAt: true,
      memberships: {
        where: { ...ADHESION_ACTIVE, ...(organizationIds?.length ? { organizationId: { in: organizationIds } } : {}) },
        select: { organizationId: true },
        take: 1,
      },
    },
  });
  if (!u) return null;
  return { phone: u.phone, phoneVerifiedAt: u.phoneVerifiedAt, organizationId: u.memberships[0]?.organizationId ?? null };
};

/** Utilisateurs portant un rôle de modération actif (alertes de supervision). */
export const moderateurs = async ({ take = 50, db = prisma } = {}) => {
  const lignes = await db.commDirectoryMembership.findMany({
    where: { ...ADHESION_ACTIVE, roles: { hasSome: [...ROLES_MODERATION] }, user: { status: 'ACTIVE' } },
    select: { userId: true },
    take,
  });
  return [...new Set(lignes.map((l) => l.userId))];
};

/** États et adhésions actives (droits temps réel) — forme `{ id, status, memberships }`. */
export const etatsUtilisateurs = async (userIds, { db = prisma } = {}) => {
  if (!userIds?.length) return [];
  const lignes = await db.commDirectoryUser.findMany({
    where: { userId: { in: userIds } },
    select: { userId: true, status: true, memberships: { where: ADHESION_ACTIVE, select: { organizationId: true, roles: true, permissions: true } } },
  });
  return lignes.map((l) => ({ id: l.userId, status: l.status, memberships: l.memberships }));
};

/* ─────────────────────── Import de fiches (intégration V1) ─────────────────────── */

/**
 * Fiches poussées par un service autorisé (V1). Organisations d'abord (avec
 * `publicProfile`), puis personnes et leurs adhésions. Idempotent : rejouer
 * la même fiche ne change rien.
 */
export const importerFiches = async ({ organizations = [], users = [] }, { db = prisma } = {}) => {
  const maintenant = new Date();
  for (const o of organizations) {
    const donnees = {
      name: texte(o.name, 200) ?? '',
      type: texte(o.type, 60),
      slug: texte(o.slug, 120),
      countryCode: texte(o.countryCode, 2),
      ...(typeof o.publicProfile === 'boolean' ? { publicProfile: o.publicProfile } : {}),
      active: o.active !== false,
    };
    // eslint-disable-next-line no-await-in-loop
    await db.commDirectoryOrganization.upsert({
      where: { id: String(o.id) },
      create: { id: String(o.id), ...donnees, source: 'integration', syncedAt: maintenant },
      update: { ...donnees, syncedAt: maintenant },
    });
  }
  for (const u of users) {
    const fiche = ficheDepuisContexte({
      ...u,
      memberships: (u.memberships ?? []).map((m) => ({ ...m, organization: { id: m.organizationId, ...(organizations.find((o) => String(o.id) === String(m.organizationId)) ?? {}) } })),
    });
    // Les noms d'organisation déjà projetés ne sont pas écrasés par une fiche sans nom.
    for (const m of fiche.memberships) {
      if (!m.organization.name) {
        // eslint-disable-next-line no-await-in-loop
        const existante = await db.commDirectoryOrganization.findUnique({ where: { id: m.organizationId }, select: { name: true, type: true, slug: true, countryCode: true } });
        if (existante) Object.assign(m.organization, existante);
      }
    }
    // eslint-disable-next-line no-await-in-loop
    await projeterFiche(fiche, { source: 'integration', db, maintenant });
    derniereSynchro.delete(fiche.userId);
  }
  return { organizations: organizations.length, users: users.length };
};
