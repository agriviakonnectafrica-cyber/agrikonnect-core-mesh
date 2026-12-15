import { Platform } from 'react-native';

import { urlRetourEspace } from './retourEspace';

/**
 * Ordre de priorité : variable d'environnement EXPO_PUBLIC_* (build CI),
 * puis repli local. Les métadonnées sont fixées ici afin que l'application
 * fonctionne aussi dans une version d'Expo Go sans `expo-constants`.
 */
function pick(envValue: string | undefined, fallback: string): string {
  return envValue?.trim() || fallback;
}

export const API_BASE_URL = pick(
  process.env.EXPO_PUBLIC_API_BASE_URL,
  'http://localhost:4000/api/v1',
);

export const REALTIME_URL = pick(
  process.env.EXPO_PUBLIC_REALTIME_URL,
  API_BASE_URL.replace(/\/api\/v1\/?$/, ''),
);

/**
 * Audit WM-F9 — miroir de `VITE_REALTIME_ENABLED` (Web) et de `REALTIME_ENABLED`
 * (backend, render.yaml) : quand Socket.IO n'est pas monté côté serveur, toute
 * tentative de connexion finit en 404 et en boucle de reconnexions (batterie,
 * données mobiles). Absent ⇒ actif ; seule la valeur "false" désactive.
 */
export const REALTIME_ENABLED = process.env.EXPO_PUBLIC_REALTIME_ENABLED?.trim() !== 'false';

/**
 * Développement local SANS écran de connexion : identifiant (UUID) d'un profil
 * V1 existant, envoyé en `X-Dev-User-Id` quand aucun jeton n'est fourni. Le
 * serveur ne l'accepte qu'avec DEV_OPEN_ACCESS=true, hors production, depuis la
 * boucle locale (émulateur Android 10.0.2.2, `adb reverse`, Expo Web).
 */
export const DEV_USER_ID = process.env.EXPO_PUBLIC_DEV_USER_ID?.trim() || null;

/** Adresse de l'espace métier pour le lien « ← Espace » (absent = lien masqué). */
export const URL_RETOUR_ESPACE: string | null = urlRetourEspace(process.env.EXPO_PUBLIC_ESPACE_URL);

export const IS_WEB = Platform.OS === 'web';
export const IS_IOS = Platform.OS === 'ios';
export const IS_ANDROID = Platform.OS === 'android';

export const APP = {
  name: 'AGRIKONNECT AFRICA',
  version: '1.0.0',
  scheme: 'agrikonnect',
  slug: 'agrikonnect-africa',
} as const;

/** Les médias arrivent en URL signées (300 s) ; les chemins relatifs sont rebasés ici. */
export function resolveMediaUrl(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  if (/^https?:\/\//i.test(url) || url.startsWith('data:')) return url;
  const origin = API_BASE_URL.replace(/\/api\/v1\/?$/, '');
  return `${origin}${url.startsWith('/') ? '' : '/'}${url}`;
}

/** Délais réseau alignés sur le contrat backend (requêtes 15 s, téléversements 60 s). */
export const TIMEOUTS = {
  request: 15_000,
  upload: 60_000,
} as const;
