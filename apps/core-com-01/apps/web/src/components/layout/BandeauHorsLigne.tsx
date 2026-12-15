import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { useI18n } from '@/i18n';

/** État réseau du navigateur (`online` / `offline`), relu à chaque changement. */
export function useEnLigne(): boolean {
  const [enLigne, setEnLigne] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  useEffect(() => {
    const maj = () => setEnLigne(navigator.onLine);
    window.addEventListener('online', maj);
    window.addEventListener('offline', maj);
    return () => {
      window.removeEventListener('online', maj);
      window.removeEventListener('offline', maj);
    };
  }, []);
  return enLigne;
}

/**
 * Bandeau « Hors ligne » du Web (parité avec `BandeauSynchro` du Mobile).
 * Le Web n'a pas de file d'envoi locale : il le dit, plutôt que de laisser
 * croire qu'un message tapé hors ligne partira seul. Au retour du réseau,
 * toutes les données affichées sont relues.
 */
export function BandeauHorsLigne() {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const enLigne = useEnLigne();
  const queryClient = useQueryClient();
  const [vientDeRevenir, setVientDeRevenir] = useState(false);
  const precedent = useRef(enLigne);

  useEffect(() => {
    const etaitHorsLigne = !precedent.current;
    precedent.current = enLigne;
    // Seulement au RETOUR du réseau (jamais au premier affichage).
    if (!enLigne || !etaitHorsLigne) return undefined;
    void queryClient.invalidateQueries();
    setVientDeRevenir(true);
    const t = setTimeout(() => setVientDeRevenir(false), 3000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enLigne]);

  if (enLigne && !vientDeRevenir) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="bandeau-hors-ligne"
      className={`mx-4 mt-2 rounded-xl px-4 py-2 text-sm border ${enLigne ? 'border-[var(--comm-gris-vegetal)] bg-[var(--comm-sauge-claire)]' : 'border-[var(--comm-gris-vegetal)] bg-[var(--comm-gris-vegetal)]'} text-[var(--comm-texte)]`}
    >
      {enLigne
        ? fr ? 'Connexion rétablie — synchronisation des messages…' : 'Back online — syncing messages…'
        : fr
          ? 'Hors ligne — la lecture reste possible ; l’envoi de messages et les appels reprendront au retour de la connexion.'
          : 'Offline — reading still works; sending messages and calls resume when the connection is back.'}
    </div>
  );
}
