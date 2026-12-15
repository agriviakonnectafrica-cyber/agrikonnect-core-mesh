/**
 * Statuts éphémères 24 h — logique PURE (testée sous Node, sans React Native).
 * Partagée par l'écran, le cache SQLite et la file hors ligne.
 * Parité Mobile : apps/Mobile/src/features/status/logiqueStatuts.ts (même contenu).
 */

export type GenreStatut = 'TEXT' | 'IMAGE' | 'AUDIO';
export type ConfidentialiteStatut = 'ALL_CONTACTS' | 'SELECTED';
export type PoliceStatut = 'SANS' | 'SERIF' | 'MONO' | 'MANUSCRITE';

export interface Statut {
  id: string;
  userId: string;
  organizationId: string;
  kind: GenreStatut;
  text: string | null;
  backgroundColor: string | null;
  font: PoliceStatut | null;
  mediaMimeType: string | null;
  mediaUrl: string | null;
  durationMs: number | null;
  caption: string | null;
  privacy: ConfidentialiteStatut;
  createdAt: string;
  expiresAt: string;
  viewed: boolean;
  viewCount?: number;
  /** Statut créé hors ligne, pas encore accepté par le serveur. */
  pending?: boolean;
  /** Fichier local d'un statut en attente (aperçu hors ligne). */
  localUri?: string | null;
}

export interface Auteur {
  userId: string;
  organizationId: string | null;
  displayName: string;
  organizationName?: string | null;
  avatarUrl: string | null;
  mood: string | null;
}

export interface GroupeAuteur {
  author: Auteur;
  statuses: Statut[];
  lastAt: string;
  unseenCount: number;
}

export interface ListeStatuts {
  mine: { author: Auteur; statuses: Statut[] };
  recent: GroupeAuteur[];
  viewed: GroupeAuteur[];
  serverTime?: string;
}

export const DUREE_STATUT_MS = 24 * 3600 * 1000;
export const DUREE_MAX_NOTE_VOCALE_MS = 60 * 1000;
export const TEXTE_MAX = 700;
export const LEGENDE_MAX = 300;
/** Durée d'affichage d'un statut texte ou photo dans la visionneuse. */
export const DUREE_AFFICHAGE_MS = 6000;

export const COULEURS_FOND: readonly string[] = ['#1B4332', '#2D6A4F', '#40916C', '#D6A64F', '#9C6644', '#3A5A8C', '#7B2D5B', '#264653'];
export const POLICES: readonly PoliceStatut[] = ['SANS', 'SERIF', 'MONO', 'MANUSCRITE'];
export const LIBELLES_POLICES: Readonly<Record<PoliceStatut, string>> = { SANS: 'Simple', SERIF: 'Élégante', MONO: 'Machine', MANUSCRITE: 'Manuscrite' };

export const estExpire = (s: Pick<Statut, 'expiresAt'>, maintenant = Date.now()) => new Date(s.expiresAt).getTime() <= maintenant;

/**
 * Retire tout statut expiré d'une liste (cache hors ligne compris) : un statut
 * expiré n'est JAMAIS affiché, même sans réseau. Les groupes vidés disparaissent
 * et un groupe dont il ne reste que des statuts vus passe dans « Vues ».
 */
export function filtrerExpires(liste: ListeStatuts, maintenant = Date.now()): ListeStatuts {
  const groupes = [...liste.recent, ...liste.viewed]
    .map((g) => {
      const statuses = g.statuses.filter((s) => !estExpire(s, maintenant));
      return { ...g, statuses, unseenCount: statuses.filter((s) => !s.viewed).length, lastAt: statuses[statuses.length - 1]?.createdAt ?? g.lastAt };
    })
    .filter((g) => g.statuses.length > 0)
    .sort((a, b) => new Date(b.lastAt).getTime() - new Date(a.lastAt).getTime());
  return {
    ...liste,
    mine: { ...liste.mine, statuses: liste.mine.statuses.filter((s) => !estExpire(s, maintenant)) },
    recent: groupes.filter((g) => g.unseenCount > 0),
    viewed: groupes.filter((g) => g.unseenCount === 0),
  };
}

/** Marque un statut vu localement (affichage immédiat, avant la réponse serveur). */
export function marquerVuLocalement(liste: ListeStatuts, statusId: string): ListeStatuts {
  const maj = (g: GroupeAuteur) => ({ ...g, statuses: g.statuses.map((s) => (s.id === statusId ? { ...s, viewed: true } : s)) });
  return filtrerExpires({ ...liste, recent: liste.recent.map(maj), viewed: liste.viewed.map(maj) }, 0);
}

/** Ajoute les statuts en attente d'envoi à « Mon statut » (affichage hors ligne). */
export function avecStatutsEnAttente(liste: ListeStatuts, enAttente: Statut[]): ListeStatuts {
  const connus = new Set(liste.mine.statuses.map((s) => s.id));
  return { ...liste, mine: { ...liste.mine, statuses: [...liste.mine.statuses, ...enAttente.filter((s) => !connus.has(s.id))] } };
}

/** Progression (0 → 1) d'un statut dans la visionneuse. */
export const progression = (ecouleMs: number, dureeMs: number) => (dureeMs <= 0 ? 1 : Math.max(0, Math.min(1, ecouleMs / dureeMs)));

/** Durée d'affichage : la note vocale dure sa propre durée (bornée), le reste 6 s. */
export const dureeAffichage = (s: Pick<Statut, 'kind' | 'durationMs'>) =>
  s.kind === 'AUDIO' && s.durationMs ? Math.min(Math.max(s.durationMs, 1000), DUREE_MAX_NOTE_VOCALE_MS) : DUREE_AFFICHAGE_MS;

/** Premier statut non vu d'un groupe (ouverture de la visionneuse), sinon le premier. */
export const indexDepart = (statuts: Pick<Statut, 'viewed'>[]) => Math.max(0, statuts.findIndex((s) => !s.viewed));

/** Temps restant lisible (« 23 h », « 12 min »). */
export function tempsRestant(s: Pick<Statut, 'expiresAt'>, maintenant = Date.now()): string {
  const ms = new Date(s.expiresAt).getTime() - maintenant;
  if (ms <= 0) return 'expiré';
  const h = Math.floor(ms / 3600_000);
  return h >= 1 ? `${h} h` : `${Math.max(1, Math.floor(ms / 60_000))} min`;
}

/** Contrôle côté client (le serveur revérifie) : message d'erreur ou `null`. */
export function erreurBrouillon(b: { kind: GenreStatut; text?: string; localUri?: string | null; durationMs?: number | null; caption?: string; privacy?: ConfidentialiteStatut; audienceOrgIds?: string[] }): string | null {
  if (b.kind === 'TEXT') {
    const t = (b.text ?? '').trim();
    if (!t) return 'Écris un texte.';
    if (t.length > TEXTE_MAX) return `${TEXTE_MAX} caractères au maximum.`;
  } else {
    if (!b.localUri) return b.kind === 'IMAGE' ? 'Choisis une photo.' : 'Enregistre une note vocale.';
    if (b.kind === 'AUDIO' && (!b.durationMs || b.durationMs > DUREE_MAX_NOTE_VOCALE_MS)) return 'Note vocale de 60 s au maximum.';
  }
  if ((b.caption ?? '').length > LEGENDE_MAX) return `Légende : ${LEGENDE_MAX} caractères au maximum.`;
  if (b.privacy === 'SELECTED' && !(b.audienceOrgIds ?? []).length) return 'Choisis au moins un contact.';
  return null;
}

/** Erreur définitive (validation) : ne plus rejouer ; sinon nouvel essai plus tard. */
export const refusDefinitif = (statutHttp: number) => statutHttp >= 400 && statutHttp < 500 && statutHttp !== 408 && statutHttp !== 429;

export const delaiNouvelEssai = (tentatives: number) => Math.min(2000 * 2 ** Math.min(tentatives, 5), 60_000);

/**
 * Contacts proposés pour l'audience « contacts choisis » : organisations des
 * conversations DIRECTES ouvertes (le serveur n'accepte que des contacts de
 * conversation). Une organisation n'apparaît qu'une fois.
 */
export function contactsDepuisConversations(
  conversations: Array<{ subjectType?: string | null; status?: string; title?: string; otherParticipants?: string[] }>,
): Array<{ organizationId: string; nom: string }> {
  const vus = new Map<string, string>();
  for (const c of conversations) {
    if (c.subjectType === 'GROUP' || (c.status && c.status !== 'OPEN')) continue;
    const org = c.otherParticipants?.[0];
    if (org && !vus.has(org)) vus.set(org, c.title?.trim() || 'Contact');
  }
  return [...vus.entries()].map(([organizationId, nom]) => ({ organizationId, nom })).sort((a, b) => a.nom.localeCompare(b.nom));
}
