/**
 * Profil de COMMUNICATION — logique PURE du formulaire (testée sous Node).
 * Parité Mobile : apps/Mobile/src/features/commProfile/logiqueProfil.ts.
 */

export type VisibiliteVuA = 'EVERYONE' | 'CONTACTS' | 'NOBODY';
export type Audience = 'ALL_CONTACTS' | 'SELECTED';

/** Sous-ensemble du profil serveur lu par le formulaire. */
export interface ProfilServeur {
  displayName: string | null;
  mood: string | null;
  visibility: { lastSeen: VisibiliteVuA; readReceipts: boolean; statusPrivacy: Audience; statusAudienceOrgIds: string[] };
  quietHours: { enabled: boolean; start: string; end: string; timezone: string };
}

export interface BrouillonProfil {
  displayName: string;
  mood: string;
  lastSeen: VisibiliteVuA;
  readReceipts: boolean;
  statusPrivacy: Audience;
  statusAudienceOrgIds: string[];
  quietEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  timezone: string;
}

export const heureValide = (v: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

export const brouillonDepuisProfil = (p: ProfilServeur): BrouillonProfil => ({
  displayName: p.displayName ?? '',
  mood: p.mood ?? '',
  lastSeen: p.visibility.lastSeen,
  readReceipts: p.visibility.readReceipts,
  statusPrivacy: p.visibility.statusPrivacy,
  statusAudienceOrgIds: [...p.visibility.statusAudienceOrgIds],
  quietEnabled: p.quietHours.enabled,
  quietStart: p.quietHours.start,
  quietEnd: p.quietHours.end,
  timezone: p.quietHours.timezone,
});

const memesListes = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');

/**
 * Corps minimal de `PUT /comm-profile` : seuls les champs modifiés partent.
 * Un texte vidé devient `null` (retour au nom du compte / aucune humeur).
 */
export function differencesProfil(p: ProfilServeur, b: BrouillonProfil): Record<string, unknown> {
  const corps: Record<string, unknown> = {};
  const nom = b.displayName.trim();
  if (nom !== (p.displayName ?? '')) corps.displayName = nom || null;
  const humeur = b.mood.trim();
  if (humeur !== (p.mood ?? '')) corps.mood = humeur || null;
  const visibility: Record<string, unknown> = {};
  if (b.lastSeen !== p.visibility.lastSeen) visibility.lastSeen = b.lastSeen;
  if (b.readReceipts !== p.visibility.readReceipts) visibility.readReceipts = b.readReceipts;
  if (b.statusPrivacy !== p.visibility.statusPrivacy) visibility.statusPrivacy = b.statusPrivacy;
  if (!memesListes(b.statusAudienceOrgIds, p.visibility.statusAudienceOrgIds)) visibility.statusAudienceOrgIds = b.statusAudienceOrgIds;
  if (Object.keys(visibility).length) corps.visibility = visibility;
  const quietHours: Record<string, unknown> = {};
  if (b.quietEnabled !== p.quietHours.enabled) quietHours.enabled = b.quietEnabled;
  if (b.quietStart !== p.quietHours.start) quietHours.start = b.quietStart;
  if (b.quietEnd !== p.quietHours.end) quietHours.end = b.quietEnd;
  if (b.timezone.trim() !== p.quietHours.timezone) quietHours.timezone = b.timezone.trim();
  if (Object.keys(quietHours).length) corps.quietHours = quietHours;
  return corps;
}
