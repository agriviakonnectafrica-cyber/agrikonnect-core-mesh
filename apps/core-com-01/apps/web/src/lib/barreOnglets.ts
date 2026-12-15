/**
 * Barre de navigation basse Web — logique pure (testée par
 * tests/barre-onglets.test.ts). Parité Mobile :
 * apps/Mobile/src/components/navigation/barreBasse.ts.
 *
 * EXACTEMENT 4 onglets : Discussions, Statuts, Appels (audio), Profil — le
 * profil de COMMUNICATION (`/comm-profile`), jamais le profil métier V1.
 * Les chemins courts `/messages` et `/calls` redirigent vers les routes
 * historiques `/app/messages` et `/app/calls` (liens existants conservés).
 */
export type CleOnglet = 'discussions' | 'statuts' | 'appels' | 'profil';

export interface OngletBarre {
  cle: CleOnglet;
  route: string;
  /** Autres chemins rattachés à l'onglet (alias courts). */
  alias: readonly string[];
  libelle: { fr: string; en: string };
  icone: string;
}

export const ONGLETS_BARRE: readonly OngletBarre[] = [
  { cle: 'discussions', route: '/app/messages', alias: ['/messages'], libelle: { fr: 'Discussions', en: 'Chats' }, icone: 'message' },
  { cle: 'statuts', route: '/status', alias: [], libelle: { fr: 'Statuts', en: 'Status' }, icone: 'cible' },
  { cle: 'appels', route: '/app/calls', alias: ['/calls'], libelle: { fr: 'Appels', en: 'Calls' }, icone: 'appel' },
  { cle: 'profil', route: '/comm-profile', alias: [], libelle: { fr: 'Profil', en: 'Profile' }, icone: 'personne' },
];

const sous = (chemin: string, base: string) => chemin === base || chemin.startsWith(`${base}/`);

export const ongletActif = (chemin: string): CleOnglet | null =>
  ONGLETS_BARRE.find((o) => [o.route, ...o.alias].some((b) => sous(chemin, b)))?.cle ?? null;

/** Masquée quand un fil est ouvert (la zone de saisie occupe le bas sur téléphone). */
export const barreMasquee = (chemin: string) => /^\/app\/messages\/[^/]+/.test(chemin);

/** Pastille : « 99+ » au-delà de 99, rien à zéro. */
export const texteBadge = (n: number | undefined) => (!n || n <= 0 ? null : n > 99 ? '99+' : String(n));

/** Hauteur de la barre (hors zone de sécurité iOS). */
export const HAUTEUR_BARRE = 64;
