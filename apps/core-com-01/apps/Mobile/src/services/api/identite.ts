import { DEV_USER_ID } from '@/lib/config';

import { sessionStore } from './session';

/**
 * Identité transmise au serveur — SANS écran de connexion (parité Web :
 * apps/web/src/services/identite.ts).
 *
 * Ordre de priorité :
 *  1. jeton Supabase V1 fourni de l'extérieur (`sessionStore`) → `Authorization` ;
 *  2. sinon, développement local : profil `EXPO_PUBLIC_DEV_USER_ID` →
 *     `X-Dev-User-Id` (accepté seulement avec `DEV_OPEN_ACCESS=true`, hors
 *     production, depuis la boucle locale du serveur) ;
 *  3. sinon, rien : si le serveur a lui-même un `DEV_USER_ID`, `GET /me`
 *     réussit et `marquerAccesOuvert(true)` autorise le temps réel.
 *
 * Aucun jeton n'est jamais émis par cette application.
 */
let accesOuvertConfirme = false;

/** Appelé par le store après `GET /me` : `devOpenAccess` renvoyé par le serveur. */
export function marquerAccesOuvert(actif: boolean): void {
  accesOuvertConfirme = actif;
}

/** En-têtes d'identité HTTP à poser sur une requête authentifiée. */
export function entetesIdentite(): Record<string, string> {
  const token = sessionStore.accessToken;
  if (token) return { Authorization: `Bearer ${token}` };
  if (DEV_USER_ID) return { 'X-Dev-User-Id': DEV_USER_ID };
  return {};
}

/**
 * Charge `auth` du handshake Socket.IO, ou `null` si aucune identité n'est
 * disponible (aucune connexion n'est alors ouverte).
 */
export function authentificationSocket(): { token: string } | { devUserId: string } | Record<string, never> | null {
  const token = sessionStore.accessToken;
  if (token) return { token };
  if (DEV_USER_ID) return { devUserId: DEV_USER_ID };
  if (accesOuvertConfirme) return {};
  return null;
}
