import { create } from 'zustand';

import { deconnecterTempsReel } from '@/features/calls/realtime';
import { getActiveOrganizationId, setActiveOrganizationId } from '@/lib/redirects';
import { sessionApi } from '@/services/endpoints';
import { setSessionLostHandler } from '@/services/http';
import { marquerAccesOuvert } from '@/services/identite';
import { queryClient } from '@/services/query';
import { realtime } from '@/services/realtime';
import type { SessionUser } from '@/services/types';

/**
 * Contexte utilisateur — SANS écran de connexion.
 *
 * L'application ne connecte, n'inscrit ni ne déconnecte personne : l'identité
 * V1 est résolue par le serveur (`GET /me`) à partir d'un jeton fourni de
 * l'extérieur ou, en développement local, d'un profil de test
 * (`DEV_OPEN_ACCESS` côté API, `VITE_DEV_USER_ID` côté Web).
 *
 * - `booting`       : premier chargement de `/comm/me` ;
 * - `authenticated` : contexte disponible, les écrans s'ouvrent directement ;
 * - `anonymous`     : aucun contexte (serveur injoignable ou identité absente) :
 *                     les écrans affichent l'erreur, sans redirection.
 */
export type AuthStatus = 'booting' | 'authenticated' | 'anonymous';

interface AuthState {
  status: AuthStatus;
  user: SessionUser | null;
  permissions: string[];
  /** Le serveur a rattaché la requête à un profil de développement local. */
  devOpenAccess: boolean;
  /** Dernière erreur de chargement du contexte (affichée, jamais redirigée). */
  error: string | null;

  init: () => Promise<void>;
  can: (permission: string) => boolean;
}

/** Purge locale (contexte perdu) : cache, organisation active, sockets. */
export async function purgerSessionLocale(): Promise<void> {
  realtime.disconnect();
  deconnecterTempsReel();
  queryClient.clear();
  setActiveOrganizationId(null);
}

export const useAuthStore = create<AuthState>((set, get) => {
  setSessionLostHandler(() => {
    marquerAccesOuvert(false);
    void purgerSessionLocale();
    set({ status: 'anonymous', user: null, permissions: [], error: 'Identité refusée par le serveur (401).' });
  });

  return {
    status: 'booting',
    user: null,
    permissions: [],
    devOpenAccess: false,
    error: null,

    async init() {
      try {
        const { data } = await sessionApi.me();
        marquerAccesOuvert(Boolean(data.devOpenAccess));
        // Organisation active : celle mémorisée si elle appartient au compte, sinon celle du serveur.
        const memorisee = getActiveOrganizationId();
        if (!memorisee || !data.user.organizations.some((o) => o.id === memorisee)) {
          setActiveOrganizationId(data.activeOrganizationId);
        }
        set({
          status: 'authenticated',
          user: data.user,
          permissions: data.permissions ?? [],
          devOpenAccess: Boolean(data.devOpenAccess),
          error: null,
        });
      } catch (error) {
        marquerAccesOuvert(false);
        set({
          status: 'anonymous',
          user: null,
          permissions: [],
          devOpenAccess: false,
          error: error instanceof Error ? error.message : 'Contexte utilisateur indisponible.',
        });
      }
    },

    can(permission) {
      const list = get().permissions;
      return list.includes(permission) || list.includes('*');
    },
  };
});

/** Sélecteurs stables (évite les re-rendus sur tout le store). */
export const selectUser = (state: AuthState) => state.user;
export const selectStatus = (state: AuthState) => state.status;
export const selectIsAuthenticated = (state: AuthState) => state.status === 'authenticated';
