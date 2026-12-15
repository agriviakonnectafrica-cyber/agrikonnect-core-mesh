/**
 * Appels audio coupés côté serveur (pilote) : le backend répond 503 avec le
 * code `CALLS_UNAVAILABLE` (CALLS_ENABLED=false, LiveKit non configuré ou
 * module « appels » coupé dans l'administration — calls.service.js). Le code
 * `CALLS_DISABLED` est accepté aussi. Dans ce cas l'écran affiche un encart
 * informatif neutre avec « Réessayer », et non un bloc d'erreur technique.
 *
 * Fonction pure (sans React Native) : testée par tests/appels-indisponibles.test.mts.
 */
export const CODES_APPELS_INDISPONIBLES: readonly string[] = ['CALLS_UNAVAILABLE', 'CALLS_DISABLED'];

export function appelsIndisponibles(erreur: unknown): boolean {
  const code = (erreur as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && CODES_APPELS_INDISPONIBLES.includes(code);
}

/** Textes de l'encart (français par défaut, anglais si la langue est `en`). */
export function texteAppelsIndisponibles(locale: string): { titre: string; description: string; action: string } {
  return locale === 'en'
    ? {
        titre: 'Audio calls are temporarily unavailable',
        description: 'Your chats keep working. Please try again in a few moments.',
        action: 'Retry',
      }
    : {
        titre: 'Les appels audio sont temporairement indisponibles',
        description: 'Vos discussions restent accessibles. Réessayez dans quelques instants.',
        action: 'Réessayer',
      };
}
