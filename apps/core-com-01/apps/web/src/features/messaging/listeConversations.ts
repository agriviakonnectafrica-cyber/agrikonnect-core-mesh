/**
 * Liste des discussions et repères temporels de la messagerie Web — REPRISE
 * de la logique déjà implantée dans l'application Mobile V1 (référence) :
 *  - heureListe, drapeau, libelleTypeOrg, initiales, apercuMessage :
 *    apps/Mobile/src/features/messaging/ui/ListeUi.tsx ;
 *  - libelleJour, heureCourte, cleJour, ordre du fil :
 *    apps/Mobile/src/features/messaging/conversation/timeline.ts ;
 *  - recherche, classement, libellé de sous-titre :
 *    apps/Mobile/src/app/messages/index.tsx.
 *
 * Les corps des fonctions sont recopiés À L'IDENTIQUE (parité vérifiée par
 * tests/messagerie-liste-parite.test.ts) : aucune règle nouvelle côté Web.
 * En particulier, Mobile n'a pas de libellé « Avant-hier » : la liste affiche
 * le jour de la semaine abrégé (2 à 6 jours), le fil la date complète.
 */

/* ───────── ListeUi.tsx (Mobile) ───────── */

/**
 * Paires fond / texte : nuances de la palette naturelle uniquement (directive
 * UI/UX communication) — plus de violet, orange ni bleu. Contrastes AA :
 * sauge profonde #3B5839 ≥ 6,1:1 sur chaque fond, encre #17231D 8,58:1 sur la sauge.
 */
export const TEINTES = [
  { fond: '#E5EFE5', texte: '#3B5839' },
  { fond: '#DCE4DC', texte: '#3B5839' },
  { fond: '#A8C4A5', texte: '#17231D' },
  { fond: '#EEF3EC', texte: '#3B5839' },
] as const;

export const teinte = (cle: string) => {
  let h = 0;
  for (let i = 0; i < cle.length; i += 1) h = (h * 31 + cle.charCodeAt(i)) >>> 0;
  return TEINTES[h % TEINTES.length];
};

export const initiales = (nom: string) =>
  nom
    .replace(/[^A-Za-zÀ-ÖØ-öø-ÿ0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((m) => m[0]!.toUpperCase())
    .join('') || '?';

/** Heure de liste : « 14:32 », « Hier », « lun. », « 03/11/26 ». */
export function heureListe(iso: string | null | undefined, locale: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const maintenant = new Date();
  const jour = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const ecart = Math.round((jour(maintenant) - jour(d)) / 86_400_000);
  const fr = locale !== 'en';
  if (ecart === 0) return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (ecart === 1) return fr ? 'Hier' : 'Yesterday';
  if (ecart > 1 && ecart < 7) return d.toLocaleDateString(fr ? 'fr-FR' : 'en-GB', { weekday: 'short' });
  return d.toLocaleDateString(fr ? 'fr-FR' : 'en-GB', { day: '2-digit', month: '2-digit', year: '2-digit' });
}

/** Drapeau emoji d'un code pays ISO (« CD » → 🇨🇩). */
export function drapeau(code: string | null | undefined): string {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) return '';
  return String.fromCodePoint(...code.toUpperCase().split('').map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

const TYPES_ORG: Record<string, [string, string]> = {
  INDIVIDUAL: ['Individuel', 'Individual'],
  COOPERATIVE: ['Coopérative', 'Cooperative'],
  COMPANY: ['Entreprise', 'Company'],
  // MSG-01 levée : espace de communication personnel (conversation entre personnes).
  PERSONAL: ['Personnel', 'Personal'],
};

export const libelleTypeOrg = (type: string | null | undefined, locale: string) =>
  type ? TYPES_ORG[type]?.[locale === 'en' ? 1 : 0] ?? null : null;

/** Pictogrammes de l'aperçu (Mobile : icônes Ionicons ; Web : équivalent texte). */
export type IconeApercu = 'mic' | 'camera' | 'document-text' | 'location' | 'leaf';

/** Aperçu du dernier message : pictogramme selon le contenu (note vocale, photo, document, position…). */
export function apercuMessage(corps: string | null | undefined): { icone: IconeApercu | null; texte: string } {
  const t = (corps ?? '').trim();
  if (t.startsWith('🎤')) return { icone: 'mic', texte: t.replace(/^🎤\s*/, '') };
  if (t.startsWith('📷')) return { icone: 'camera', texte: t.replace(/^📷\s*/, '') };
  if (t.startsWith('📄')) return { icone: 'document-text', texte: t.replace(/^📄\s*/, '') };
  if (t.startsWith('📍')) return { icone: 'location', texte: t.split('\n')[0].replace(/^📍\s*/, '') };
  if (t.startsWith('🌱')) return { icone: 'leaf', texte: t.split('\n')[0].replace(/^🌱\s*/, '') };
  return { icone: null, texte: t.replace(/\s+/g, ' ') };
}

/** Équivalent Web des icônes Mobile de l'aperçu. */
export const PICTO_APERCU: Record<IconeApercu, string> = {
  mic: '🎤',
  camera: '📷',
  'document-text': '📄',
  location: '📍',
  leaf: '🌱',
};

/* ───────── timeline.ts (Mobile) ───────── */

export const cleJour = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function libelleJour(t: number, maintenant: number, locale: 'fr' | 'en' = 'fr'): string {
  const jour = cleJour(t);
  if (jour === cleJour(maintenant)) return locale === 'fr' ? "Aujourd'hui" : 'Today';
  const hier = new Date(maintenant);
  hier.setDate(hier.getDate() - 1);
  if (jour === cleJour(hier.getTime())) return locale === 'fr' ? 'Hier' : 'Yesterday';
  const d = new Date(t);
  const memeAnnee = d.getFullYear() === new Date(maintenant).getFullYear();
  return d.toLocaleDateString(locale === 'fr' ? 'fr-FR' : 'en-GB', {
    weekday: memeAnnee ? 'long' : undefined,
    day: 'numeric',
    month: 'long',
    year: memeAnnee ? undefined : 'numeric',
  });
}

export const heureCourte = (t: number) => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/**
 * Fil d'une discussion, comme `construireFil` (Mobile) : ordre croissant
 * stable (date, puis identifiant), séparateur de jour à chaque changement de
 * jour, heure courte sur chaque message. Le Web affiche le fil de haut en bas
 * (le plus récent en bas) : la liste n'est pas inversée comme sur Mobile,
 * dont la FlatList est inversée.
 */
export type ElementFilWeb<M> =
  | { kind: 'jour'; key: string; libelle: string }
  | { kind: 'message'; key: string; message: M; heure: string };

export function construireFilWeb<M extends { id: string; createdAt: string }>(
  messages: readonly M[],
  { maintenant, locale = 'fr' }: { maintenant: number; locale?: 'fr' | 'en' },
): ElementFilWeb<M>[] {
  const bruts = messages
    .map((m) => ({ t: Date.parse(m.createdAt), cle: m.id, m }))
    .filter((b) => Number.isFinite(b.t));
  bruts.sort((x, y) => x.t - y.t || (x.cle < y.cle ? -1 : x.cle > y.cle ? 1 : 0));
  const fil: ElementFilWeb<M>[] = [];
  let precedent: (typeof bruts)[number] | null = null;
  for (const b of bruts) {
    if (!precedent || cleJour(precedent.t) !== cleJour(b.t)) {
      fil.push({ kind: 'jour', key: `jour-${cleJour(b.t)}`, libelle: libelleJour(b.t, maintenant, locale) });
    }
    fil.push({ kind: 'message', key: b.cle, message: b.m, heure: heureCourte(b.t) });
    precedent = b;
  }
  return fil;
}

/* ───────── app/messages/index.tsx (Mobile) ───────── */

export interface ConversationListe {
  id: string;
  subjectType?: string | null;
  title?: string;
  subtitle?: string;
  unread?: number;
  status?: string;
  updatedAt: string;
  lastMessage?: { body?: string; createdAt?: string } | null;
}

/** Classement : dernière activité (`updatedAt`) la plus récente en premier. */
export const trierConversations = <C extends { updatedAt: string }>(items: readonly C[]): C[] =>
  [...items].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

/** Recherche locale (aucun appel serveur) : titre, sous-titre, dernier message. */
export function filtrerConversations<C extends ConversationListe>(items: readonly C[], recherche: string): C[] {
  const q = recherche.trim().toLowerCase();
  return items.filter(
    (c) => !q || [c.title ?? '', c.subtitle ?? '', c.lastMessage?.body ?? ''].join(' ').toLowerCase().includes(q),
  );
}

/** Recherche dans l'onglet Appels : nom de l'appelant. */
export function filtrerAppels<A extends { initiator?: { firstName?: string; lastName?: string } | null }>(appels: readonly A[], recherche: string): A[] {
  const q = recherche.trim().toLowerCase();
  return appels.filter((call) => {
    const who = call.initiator ? `${call.initiator.firstName ?? ''} ${call.initiator.lastName ?? ''}` : '';
    return !q || who.toLowerCase().includes(q);
  });
}

/** Sous-titre « Coopérative · 🇨🇩 CD » (type d'organisation et pays). */
export function libelleSousTitre(subtitle: string | undefined, locale: string): string | null {
  if (!subtitle) return null;
  const [type, country] = subtitle.split(' · ');
  const typeLabel = libelleTypeOrg(type, locale);
  return typeLabel ? `${typeLabel}${country ? ` · ${drapeau(country)} ${country}` : ''}` : subtitle;
}

/** Heure affichée dans la liste : dernier message, sinon dernière activité. */
export const horodatageListe = (c: ConversationListe) => c.lastMessage?.createdAt ?? c.updatedAt;
