/**
 * Barre de navigation basse Mobile — logique pure, testée par
 * tests/barre-onglets.test.mts. Rendu : components/navigation/TabBar.tsx.
 */

/**
 * Onglet actif (palette naturelle, theme/comm.ts) : icône et libellé sauge
 * profonde #3B5839 (7,38:1 sur blanc naturel), indicateur sauge #A8C4A5 au-dessus.
 * Valeurs littérales : ce module pur est importé tel quel par les tests.
 */
export const COULEUR_ACTIVE = '#3B5839';
export const COULEUR_INDICATEUR = '#A8C4A5';

/** Hauteur de la barre, hors marge de sécurité basse (SafeArea) de l'appareil. */
export const HAUTEUR_BARRE_BASSE = 64;

/** Largeur maximale de la rangée d'onglets (tablette : onglets centrés). */
export const LARGEUR_MAX_BARRE = 560;

/** Marge basse sous les onglets : zone de gestes Android / barre d'accueil iOS, 6 px minimum. */
export const margeSecuriteBarre = (insetBas: number) => Math.max(insetBas, 6);

/**
 * Espace total occupé par la barre en bas de l'écran. La barre est dans le flux
 * de mise en page (jamais en position absolue) : le contenu défilant s'arrête
 * au-dessus d'elle et n'est jamais masqué.
 */
export const margeBasseContenu = (insetBas: number) => HAUTEUR_BARRE_BASSE + Math.max(0, insetBas);

/** Pastille de non-lus : « 99+ » au-delà de 99, rien à zéro. */
export const texteBadge = (n: number | undefined) => (!n || n <= 0 ? null : n > 99 ? '99+' : String(n));

/** Icône pleine de l'onglet actif à partir de l'icône contour (`home-outline` → `home`). */
export const iconePleine = (icone: string) => icone.replace(/-outline$/, '');

/**
 * Les QUATRE onglets de l'application de communication — ni plus, ni moins.
 * « Profil » est le profil de COMMUNICATION (`/comm-profile`), jamais le profil
 * métier V1. Parité Web : apps/web/src/lib/barreOnglets.ts.
 */
export type CleOnglet = 'discussions' | 'statuts' | 'appels' | 'profil';

export interface OngletBarre {
  cle: CleOnglet;
  route: '/messages' | '/status' | '/calls' | '/comm-profile';
  libelle: { fr: string; en: string };
  icone: string;
}

export const ONGLETS_BARRE: readonly OngletBarre[] = [
  { cle: 'discussions', route: '/messages', libelle: { fr: 'Discussions', en: 'Chats' }, icone: 'chatbubbles-outline' },
  { cle: 'statuts', route: '/status', libelle: { fr: 'Statuts', en: 'Status' }, icone: 'aperture-outline' },
  { cle: 'appels', route: '/calls', libelle: { fr: 'Appels', en: 'Calls' }, icone: 'call-outline' },
  { cle: 'profil', route: '/comm-profile', libelle: { fr: 'Profil', en: 'Profile' }, icone: 'person-circle-outline' },
];

/** Onglet actif pour un chemin (`null` hors des quatre espaces, ex. /notifications). */
export const ongletActif = (chemin: string): CleOnglet | null => {
  const onglet = ONGLETS_BARRE.find((o) => chemin === o.route || chemin.startsWith(`${o.route}/`));
  return onglet?.cle ?? null;
};

/**
 * La barre basse est-elle masquée sur ce chemin ? Écrans plein écran où le bas
 * est occupé :
 * - `/messages/…` : fil de discussion ouvert (zone de saisie), nouvelle discussion, fiche ;
 * - `/status/view…` : visionneuse plein écran ;
 * - `/status/new…` : composition d'un statut (clavier, enregistreur).
 * Partout ailleurs (listes Discussions, Statuts, Appels, Profil, Notifications),
 * elle s'affiche.
 */
export const barreEspaceMasquee = (chemin: string) =>
  chemin.startsWith('/messages/') || chemin.startsWith('/status/view') || chemin.startsWith('/status/new');
