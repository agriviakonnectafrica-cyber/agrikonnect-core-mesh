/**
 * Annuaire « Nouvelle discussion » — logique pure (testée par
 * tests/annuaire-contacts.test.mts), sans dépendance React Native.
 *
 * Source : `GET /messaging/contacts` → `items` (organisations, contrat
 * historique) + `users` (personnes joignables, ajout rétrocompatible).
 * Personnes d'abord ; une organisation sans membre connu reste proposée telle
 * quelle.
 *
 * MSG-01 LEVÉE (décision métier du 2026-12-09) : choisir une PERSONNE ouvre
 * une conversation directe avec ELLE (`targetUserId`), qu'elle soit
 * indépendante, de la même organisation ou d'une autre. Choisir une
 * organisation seule garde le contrat historique (`participantOrgIds`).
 */

/** Libellé affiché pour une personne sans organisation. */
export const LIBELLE_INDEPENDANT = 'Indépendant';

export interface OrganisationAnnuaire {
  id: string;
  name: string;
  type: string;
  countryCode: string;
  avatarUrl?: string | null;
}

export interface PersonneAnnuaire {
  id: string;
  userId: string;
  displayName: string;
  avatarUrl?: string | null;
  roles: string[];
  /** `null` : personne indépendante (aucune organisation). */
  organizationId: string | null;
  organizationName: string | null;
  organizationType?: string | null;
  countryCode: string;
  /** Espace de communication personnel (`perso-<userId>`), serveur ≥ levée MSG-01. */
  personalSpaceId?: string;
  independent?: boolean;
}

export interface ContactAnnuaire {
  /** Clé de liste : `userId:organizationId` pour une personne, id d'organisation sinon. */
  id: string;
  /** Organisation de la personne (groupes) ; `null` pour un indépendant. */
  orgId: string | null;
  /** Présent pour une personne (conversation directe avec ELLE), absent pour une organisation seule. */
  userId?: string;
  /** Personne sans organisation (affichée « Indépendant »). */
  independant?: boolean;
  name: string;
  agency?: string;
  role?: string;
  type: string;
  countryCode: string;
  avatarUrl?: string | null;
}

export function fusionnerContacts(items: readonly OrganisationAnnuaire[] = [], users: readonly PersonneAnnuaire[] = []): ContactAnnuaire[] {
  const orgsAvecMembres = new Set(users.map((u) => u.organizationId).filter(Boolean));
  const vus = new Set<string>();
  return [
    ...users
      .filter((u) => (vus.has(u.userId) ? false : (vus.add(u.userId), true)))
      .map((u) => ({
      id: u.userId,
      orgId: u.organizationId ?? null,
      userId: u.userId,
      independant: !u.organizationId,
      name: u.displayName?.trim() || u.organizationName || 'Utilisateur',
      agency: u.organizationName ?? LIBELLE_INDEPENDANT,
      role: u.roles?.[0] ?? u.organizationType ?? undefined,
      type: u.organizationType ?? (u.organizationId ? 'INDIVIDUAL' : 'PERSONAL'),
      countryCode: u.countryCode ?? '',
      avatarUrl: u.avatarUrl ?? null,
    })),
    ...items
      .filter((o) => !orgsAvecMembres.has(o.id))
      .map((o) => ({ id: o.id, orgId: o.id, name: o.name, agency: o.name, role: o.type, type: o.type, countryCode: o.countryCode, avatarUrl: o.avatarUrl ?? null })),
  ];
}

/**
 * Corps de `POST /messaging/conversations` pour un contact : personne →
 * `targetUserId` (MSG-01 levée) ; organisation seule → contrat historique.
 */
export function demandeDirecte(contact: Pick<ContactAnnuaire, 'userId' | 'orgId'>): {
  subjectType: 'DIRECT';
  subjectId: string;
  participantOrgIds: string[];
  targetUserId?: string;
} {
  if (contact.userId) {
    return { subjectType: 'DIRECT', subjectId: contact.userId, participantOrgIds: [], targetUserId: contact.userId };
  }
  const org = contact.orgId ?? '';
  return { subjectType: 'DIRECT', subjectId: org, participantOrgIds: [org] };
}

const normaliser = (texte: string) => texte.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Recherche instantanée : nom, organisation, rôle (libellé), pays — accents ignorés. */
export function filtrerContacts(contacts: readonly ContactAnnuaire[], recherche: string, libelleRole: (code: string) => string): ContactAnnuaire[] {
  const q = normaliser(recherche.trim());
  if (!q) return [...contacts];
  return contacts.filter((c) => normaliser([c.name, c.agency ?? '', libelleRole(c.role ?? c.type), c.countryCode, c.userId ?? ''].join(' ')).includes(q));
}
