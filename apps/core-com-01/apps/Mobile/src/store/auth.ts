import { create } from 'zustand';

import { sessionApi } from '@/services/api/endpoints';
import { setSessionLostHandler } from '@/services/api/http';
import { marquerAccesOuvert } from '@/services/api/identite';
import { profileStorage, sessionStore } from '@/services/api/session';
import type { SessionUser } from '@/services/api/types';
import { getActiveOrganizationId } from '@/lib/redirects';
import { choisirOrganisationActive, restaurerOrganisationActive } from '@/services/organisationActive';

/**
 * Contexte utilisateur — ACCÈS OUVERT, SANS ÉCRAN DE CONNEXION.
 *
 * L'application ne propose ni connexion, ni inscription, ni déconnexion : ces
 * écrans appartenaient au module d'authentification V1, retiré. L'identité est
 * résolue par le SERVEUR via `GET /me` :
 *  - jeton Supabase V1 fourni de l'extérieur (SecureStore, s'il existe) ;
 *  - sinon, profil de développement local (`EXPO_PUBLIC_DEV_USER_ID` ou
 *    `DEV_USER_ID` du serveur avec `DEV_OPEN_ACCESS=true`, boucle locale).
 *
 * Hors ligne : le dernier profil connu (SecureStore) est repris, pour que la
 * file d'écritures hors ligne, l'historique local et la synchronisation
 * démarrent quand même (OfflineSyncEngine). Le serveur revérifie tout au rejeu.
 *
 * `status` : `booting` → écran de démarrage ; `authenticated` → écrans de
 * communication ; `anonymous` → contexte indisponible (les écrans l'expliquent).
 */

export type AuthStatus = 'booting' | 'authenticated' | 'anonymous';

interface AuthState {
  status: AuthStatus;
  user: SessionUser | null;
  permissions: string[];
  /** true : identité fournie par le mode développement local du serveur. */
  devOpenAccess: boolean;
  /** Dernière erreur de résolution du contexte (affichée par les écrans). */
  error: string | null;
  /** true : profil repris du cache faute de réseau (contexte non revérifié). */
  horsLigne: boolean;

  init: () => Promise<void>;
  can: (permission: string) => boolean;
}

/** Erreur réseau (statut 0) : on reste sur le profil mis en cache. */
const estErreurReseau = (erreur: unknown) => (erreur as { status?: number })?.status === 0;

export const useAuthStore = create<AuthState>((set, get) => {
  // Contexte refusé par le serveur (401 sans refresh possible) : aucune
  // redirection vers un écran de connexion ; les écrans affichent l'état.
  setSessionLostHandler(() => {
    void profileStorage.clear();
    set({ status: 'anonymous', user: null, permissions: [], error: 'Identité refusée par le serveur (401).' });
  });

  return {
    status: 'booting',
    user: null,
    permissions: [],
    devOpenAccess: false,
    error: null,
    horsLigne: false,

    async init() {
      // Organisation active choisie avant le redémarrage (comptes multi-organisations).
      await restaurerOrganisationActive();
      // Jeton externe éventuel (aucun n'est émis par cette application).
      const { accessToken: jetonRestaure } = await sessionStore.restore();
      try {
        let data;
        try {
          ({ data } = await sessionApi.me());
        } catch (erreur) {
          // Jeton restauré refusé (401) puis effacé par le client HTTP : une
          // seule nouvelle tentative, sans jeton (identité de développement).
          const status = (erreur as { status?: number })?.status;
          if (status !== 401 || !jetonRestaure || sessionStore.accessToken) throw erreur;
          ({ data } = await sessionApi.me());
        }
        marquerAccesOuvert(Boolean(data.devOpenAccess));
        await profileStorage.save(data.user);
        const memorisee = getActiveOrganizationId();
        if (!memorisee || !data.user.organizations.some((o) => o.id === memorisee)) {
          await choisirOrganisationActive(data.activeOrganizationId ?? null);
        }
        set({
          status: 'authenticated',
          user: data.user,
          permissions: data.permissions ?? [],
          devOpenAccess: Boolean(data.devOpenAccess),
          error: null,
          horsLigne: false,
        });
      } catch (erreur) {
        if (estErreurReseau(erreur)) {
          const cache = await profileStorage.load();
          if (cache) {
            set({ status: 'authenticated', user: cache, permissions: [], error: null, horsLigne: true });
            return;
          }
        }
        set({
          status: 'anonymous',
          user: null,
          permissions: [],
          devOpenAccess: false,
          horsLigne: false,
          error: (erreur as { message?: string })?.message ?? 'Contexte utilisateur indisponible.',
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
