import { useEffect, useRef } from 'react';

import { useI18nStore } from '@/i18n';
import { useAuthStore } from '@/store/auth';

/**
 * Aligne la langue d'interface sur le profil serveur (`Profile.locale`, lu via
 * `GET /me`) au premier chargement de chaque utilisateur.
 *
 * Lecture seule : la persistance du choix de langue (`PATCH /me`) relevait du
 * module de compte V1, retiré de cette application. Un changement de langue à
 * l'écran reste local à l'appareil ; les notifications serveur restent
 * rédigées dans la langue enregistrée sur le profil.
 *
 * Même règle que l'application web (apps/web/src/hooks/useLocaleSync.ts).
 */
export function useLocaleSync(): void {
  const hydrated = useI18nStore((state) => state.hydrated);
  const setLocale = useI18nStore((state) => state.setLocale);
  const status = useAuthStore((state) => state.status);
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const profileLocale = useAuthStore((state) => state.user?.locale ?? null);
  const hydratedUserId = useRef<string | null>(null);

  useEffect(() => {
    if (!hydrated || status !== 'authenticated' || !userId) return;
    if (hydratedUserId.current === userId) return;
    hydratedUserId.current = userId;
    if (profileLocale === 'fr' || profileLocale === 'en') setLocale(profileLocale);
  }, [hydrated, status, userId, profileLocale, setLocale]);
}
