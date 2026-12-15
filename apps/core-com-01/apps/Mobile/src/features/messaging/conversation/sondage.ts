/**
 * Audit R10 (Lot C, Phase 2 V1) — actualisation d'une conversation OUVERTE sans
 * temps réel.
 *
 * En production le temps réel est désactivé (DM-5, `EXPO_PUBLIC_REALTIME_ENABLED=false`) :
 * l'écran ne recevait aucun `message:new` et un message entrant n'apparaissait
 * qu'en quittant puis rouvrant la conversation. L'écran interroge donc la page
 * serveur la plus récente à intervalle fixe, aligné sur le Web (`Messages.tsx` :
 * 4 à 5 s), uniquement quand c'est utile.
 *
 * Module pur, sans dépendance React Native : testable avec `node --test`.
 */

/** Cadence d'interrogation de la conversation ouverte (ms). */
export const INTERVALLE_SONDAGE_CONVERSATION_MS = 5_000;

export interface ContexteSondage {
  /** Socket temps réel connecté : les événements suffisent, pas d'interrogation. */
  tempsReelConnecte: boolean;
  /** `AppState.currentState` : seule une application au premier plan interroge. */
  etatApplication: string | null | undefined;
  /** Une interrogation précédente n'est pas terminée : on n'en empile pas une autre. */
  requeteEnCours: boolean;
}

/** Faut-il tirer la page serveur à ce tour de minuterie ? */
export function doitSonderConversation({ tempsReelConnecte, etatApplication, requeteEnCours }: ContexteSondage): boolean {
  return !tempsReelConnecte && etatApplication === 'active' && !requeteEnCours;
}
