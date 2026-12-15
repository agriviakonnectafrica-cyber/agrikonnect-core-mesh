/**
 * Lecture des données de tableau de bord — fonctions PURES (testées sous Node).
 *
 * `GET /dashboard` (backend/src/modules/dashboard/dashboard.service.js) renvoie
 * chaque tuile sous forme d'OBJET traçable : `{ value, unit, source, note }`.
 * Lire `Number(tile)` donnait NaN, ramené à 0 : surface, cultures, production et
 * vues s'affichaient toujours à 0. Même règle que `tileNumber` du Web
 * (apps/web/src/pages/farmer/index.tsx).
 */
export type TuileBrute = number | { value?: unknown } | null | undefined;

export function valeurTuile(tuile: unknown): number {
  const brute = typeof tuile === 'object' && tuile !== null ? (tuile as { value?: unknown }).value : tuile;
  return typeof brute === 'number' && Number.isFinite(brute) ? brute : 0;
}

export interface PointMensuel {
  label: string;
  value: number;
}

/**
 * Série mensuelle (AAAA-MM, 8 derniers mois présents) — miroir de
 * `buildMonthlySeries` du Web (design-system/components/HorizonDashboard.tsx),
 * série principale : chaque élément compte 1 dans le mois (UTC) de sa date.
 */
export function serieMensuelle<T>(
  elements: readonly T[],
  date: (e: T) => string | Date | null | undefined,
): PointMensuel[] {
  const mois = new Map<string, number>();
  for (const e of elements) {
    const brute = date(e);
    if (!brute) continue;
    const d = brute instanceof Date ? brute : new Date(brute);
    if (Number.isNaN(d.getTime())) continue;
    const cle = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    mois.set(cle, (mois.get(cle) ?? 0) + 1);
  }
  return [...mois.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-8)
    .map(([label, value]) => ({ label, value }));
}

/**
 * Raccourci de tableau de bord affiché seulement s'il mène à un écran que le
 * compte peut réellement ouvrir (le Web menait un acheteur vers /app/plots,
 * refusé par le serveur : `plots.read` manquant).
 */
export function raccourciAutorise(permission: string | undefined, permissions: readonly string[]): boolean {
  return !permission || permissions.includes('*') || permissions.includes(permission);
}

/* ───────── Carte géographique (miroir de HorizonGeoMapCard du Web) ───────── */

export type TonCarte = 'green' | 'amber' | 'red' | 'blue' | 'neutral';

export interface MarqueurCarte {
  id: string;
  code: string;
  label: string;
  tone: TonCarte;
  lat?: number | null;
  lng?: number | null;
  countryCode?: string | null;
  isHub?: boolean;
  onPress?: () => void;
}

/** Positions relatives des pays sur le canevas 600 × 245 — même table que le Web. */
export const ANCRES_PAYS: Readonly<Record<string, { x: number; y: number }>> = {
  CD: { x: 345, y: 162 }, CG: { x: 312, y: 154 }, GA: { x: 290, y: 152 }, CM: { x: 288, y: 128 },
  NG: { x: 262, y: 116 }, BJ: { x: 242, y: 118 }, TG: { x: 234, y: 120 }, GH: { x: 220, y: 122 },
  CI: { x: 198, y: 124 }, BF: { x: 215, y: 102 }, ML: { x: 196, y: 88 }, SN: { x: 154, y: 94 },
  GN: { x: 172, y: 110 }, MA: { x: 185, y: 44 }, DZ: { x: 245, y: 48 }, TN: { x: 282, y: 42 },
  KE: { x: 418, y: 150 }, RW: { x: 382, y: 162 }, BI: { x: 382, y: 170 }, TZ: { x: 408, y: 178 },
};

const gps = (m: MarqueurCarte) =>
  typeof m.lat === 'number' && Number.isFinite(m.lat) && typeof m.lng === 'number' && Number.isFinite(m.lng);

/**
 * Placement des marqueurs — MÊME calcul que le Web : coordonnées GPS ramenées
 * au cadre des points (≥ 2 points), sinon ancre du pays (avec décalage), sinon
 * grille. 12 marqueurs au plus, comme le Web sans recherche.
 */
export function placerMarqueurs(marqueurs: readonly MarqueurCarte[]): Array<MarqueurCarte & { x: number; y: number }> {
  const visibles = marqueurs.slice(0, 12);
  const avecGps = visibles.filter(gps);
  let minLat = -12;
  let maxLat = 16;
  let minLng = -16;
  let maxLng = 32;
  if (avecGps.length >= 2) {
    minLat = Math.min(...avecGps.map((m) => m.lat!)) - 0.5;
    maxLat = Math.max(...avecGps.map((m) => m.lat!)) + 0.5;
    minLng = Math.min(...avecGps.map((m) => m.lng!)) - 0.5;
    maxLng = Math.max(...avecGps.map((m) => m.lng!)) + 0.5;
  }
  return visibles.map((m, idx) => {
    if (gps(m)) {
      const rx = (m.lng! - minLng) / Math.max(0.001, maxLng - minLng);
      const ry = 1 - (m.lat! - minLat) / Math.max(0.001, maxLat - minLat);
      return { ...m, x: 75 + Math.min(0.92, Math.max(0.08, rx)) * 450, y: 44 + Math.min(0.86, Math.max(0.12, ry)) * 165 };
    }
    const ancre = m.countryCode ? ANCRES_PAYS[m.countryCode.toUpperCase()] : undefined;
    if (ancre) {
      const angle = (idx * 2.1) % (Math.PI * 2);
      const rayon = idx === 0 ? 0 : 18 + (idx % 3) * 12;
      return {
        ...m,
        x: Math.min(535, Math.max(65, ancre.x + Math.cos(angle) * rayon)),
        y: Math.min(208, Math.max(44, ancre.y + Math.sin(angle) * rayon)),
      };
    }
    const col = idx % 4;
    const ligne = Math.floor(idx / 4);
    return { ...m, x: 105 + col * 125 + (ligne % 2) * 24, y: 66 + ligne * 62 };
  });
}
