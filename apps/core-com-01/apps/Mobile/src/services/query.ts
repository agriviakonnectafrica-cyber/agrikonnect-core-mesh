import { QueryClient } from '@tanstack/react-query';

import { IS_WEB } from '@/lib/config';
import { RequestError } from '@/services/api/types';

/**
 * Cache serveur.
 *
 * Règles choisies pour une connexion africaine réelle (3G/4G instable) :
 * - `staleTime` long sur les données publiques (elles bougent peu) ;
 * - aucun retry sur un 4xx : rejouer un 401/422 ne ferait que saturer le
 *   rate-limit du serveur ;
 * - `gcTime` conservé pour garder l'affichage pendant une coupure réseau ;
 * - `refetchOnWindowFocus` désactivé sur mobile (l'app est mise en arrière-plan
 *   en permanence, ce qui provoquerait des rafales de requêtes).
 */

const shouldRetry = (failureCount: number, error: unknown): boolean => {
  if (error instanceof RequestError) {
    if (error.status === 0) return failureCount < 2; // réseau : 2 tentatives
    if (error.status >= 400 && error.status < 500) return false;
  }
  return failureCount < 1;
};

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      // 24 h : le cache restauré hors ligne n'est pas jeté au bout de 10 min.
      gcTime: 24 * 3600_000,
      retry: shouldRetry,
      refetchOnWindowFocus: IS_WEB,
      refetchOnReconnect: true,
    },
    mutations: {
      retry: false,
    },
  },
});

/**
 * Fabrique de clés. Toute requête passe par ici : les invalidations sont alors
 * précises (`queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all })`).
 */
export const queryKeys = {
  messaging: {
    conversations: ['messaging', 'conversations'] as const,
    messages: (conversationId: string) => ['messaging', 'conversations', conversationId, 'messages'] as const,
  },
  notifications: {
    all: ['notifications'] as const,
    list: (params: unknown) => ['notifications', 'list', params] as const,
    preferences: ['notifications', 'preferences'] as const,
  },
  /** Statuts éphémères 24 h et profil de communication. */
  statuses: ['statuses'] as const,
  commProfile: ['comm-profile'] as const,
  /** Consentement SMS (opt-in) et réglages du canal. */
  sms: {
    all: ['sms'] as const,
    consent: ['sms', 'consent'] as const,
  },
} as const;
