/**
 * Message d'erreur montré à l'utilisateur : jamais de détail technique.
 *
 * RCA 2026-12-16 (CORE-MESH-PREPROD-FINISH-001) : une note vocale envoyée sans
 * stockage média configuré affichait « SUPABASE_SERVICE_ROLE_KEY absente ».
 * Le serveur ne renvoie plus ce texte, et son gestionnaire d'erreurs le masque.
 * Ce module est la DEUXIÈME barrière, côté client : un message reçu qui
 * contient un nom de variable serveur, de clé ou de jeton est remplacé par
 * un texte neutre traduit.
 *
 * Module PUR (aucun import) : testable sans application.
 * Parité : apps/Mobile/src/lib/message-utilisateur.ts (même contenu) et
 * backend/src/shared/http/messagePublic.js (mêmes motifs).
 */

/**
 * Motifs d'un détail technique :
 *  1. identifiant en MAJUSCULES_SOULIGNÉES finissant par un mot de secret ou
 *     d'adresse (…_KEY, …_SECRET, …_TOKEN, …_PASSWORD, …_DSN, …_URL…) ;
 *  2. variable préfixée par un fournisseur ou un composant d'infrastructure ;
 *  3. le rôle Supabase `service_role` et la lecture `process.env`.
 * Un rôle métier affichable comme SUPER_ADMIN n'est pas visé.
 */
export const MOTIFS_TECHNIQUES: readonly RegExp[] = Object.freeze([
  /\b(?:[A-Z][A-Z0-9]*_)+(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|DSN|CREDENTIALS?|URL|URI)\b/,
  /\b(?:SUPABASE|DATABASE|DIRECT|VAULT|LIVEKIT|FIREBASE|FCM|APNS|EXPO_PUBLIC|VITE|COREMESH|CORE_MESH|CORE_COM|JWT|SENTRY|REDIS|KEYCLOAK|POSTGRES|PG|OFFLINE_SYNC|EVENT_PUBLISHER|SECRETS_PROVIDER)_[A-Z0-9_]+\b/,
  /service_role/i,
  /process\.env/,
]);

/** Vrai si le texte contient un nom de variable serveur, de clé ou de jeton. */
/**
 * Valeurs MÉTIER qui ressemblent à un nom de variable mais n'en sont pas :
 * `APNS_VOIP` est le canal push d'Apple pour les appels (type d'appareil),
 * affichable et comparé dans les écrans. Elles sont retirées avant l'examen ;
 * une vraie variable `APNS_…` (APNS_KEY_ID, APNS_PRIVATE_KEY…) reste détectée.
 */
const VALEURS_METIER = /\bAPNS_VOIP\b/g;

export function estMessageTechnique(message: unknown): boolean {
  if (typeof message !== 'string') return false;
  const examine = message.replace(VALEURS_METIER, '');
  return MOTIFS_TECHNIQUES.some((motif) => motif.test(examine));
}

/**
 * Texte à afficher : le message reçu s'il est propre, sinon `repli`
 * (traduction de `errors.serviceUnavailable`, fournie par l'appelant).
 */
export function messagePourUtilisateur(message: unknown, repli: string): string {
  if (typeof message !== 'string' || message.trim() === '') return repli;
  return estMessageTechnique(message) ? repli : message;
}
