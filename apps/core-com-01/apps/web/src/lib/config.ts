import { urlRetourEspace } from './retourEspace';

/**
 * Configuration applicative.
 *
 * Priorité : variable d'environnement `VITE_*` (build CI), puis repli local.
 * Aucune valeur codée en dur ailleurs : tout passe par ce module.
 */

function pick(envValue: string | undefined, fallback: string): string {
  return envValue?.trim() || fallback;
}

export const API_BASE_URL = pick(
  import.meta.env.VITE_API_BASE_URL,
  'http://localhost:4000/api/v1',
);

/**
 * Serveur temps réel (Socket.IO, chemin `/realtime`) : par défaut l'ORIGINE de
 * l'API — sans `VITE_REALTIME_URL`, viser `localhost` en production casserait
 * la sonnerie des appels.
 */
function origineDe(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return 'http://localhost:4000';
  }
}

/**
 * Doit refléter `REALTIME_ENABLED` du backend : quand Socket.IO n'est pas
 * monté côté serveur, toute tentative finit en 404 (boucle de reconnexions).
 */
/**
 * Développement local SANS écran de connexion : profil V1 existant utilisé
 * quand aucun jeton n'est fourni (en-tête `X-Dev-User-Id`). Le serveur ne
 * l'accepte qu'avec `DEV_OPEN_ACCESS=true`, hors production, en local.
 */
export const DEV_USER_ID: string | null = import.meta.env.VITE_DEV_USER_ID?.trim() || null;

/** Adresse de l'espace métier pour le lien « ← Espace » (absent = lien masqué). */
export const URL_RETOUR_ESPACE: string | null = urlRetourEspace(import.meta.env.VITE_ESPACE_URL);

export const REALTIME_ENABLED = import.meta.env.VITE_REALTIME_ENABLED?.trim() !== 'false';

export const REALTIME_URL = pick(
  import.meta.env.VITE_REALTIME_URL,
  origineDe(API_BASE_URL),
);

export const APP = {
  name: 'AGRIKONNECT AFRICA',
  shortName: 'AGRIKONNECT',
  tagline: 'Messages · Appels audio · Notifications · Synchronisation hors ligne',
  version: '1.0.0',
} as const;

export const IS_WEB = true;
export const IS_NATIVE = false;

export const TIMEOUTS = {
  request: 20_000,
  upload: 60_000,
  refresh: 10_000,
} as const;

export const REALTIME_PATH = '/realtime';
