/**
 * Messages d'erreur montrés à l'utilisateur : jamais de détail technique.
 *
 * RCA 2026-12-16 (CORE-MESH-PREPROD-FINISH-001) : l'envoi d'une note vocale sans
 * stockage média configuré affichait « SUPABASE_SERVICE_ROLE_KEY absente » sur le
 * téléphone. Un nom de variable d'environnement, de clé ou de jeton est une
 * information d'infrastructure : il reste dans le journal du serveur, jamais
 * dans la réponse HTTP.
 *
 * Ce module est le FILET DE SÉCURITÉ du gestionnaire d'erreurs : même si un
 * futur message est mal rédigé, la réponse n'expose pas le nom technique.
 * Mêmes motifs que les clients (apps/Mobile et apps/web : `lib/message-utilisateur.ts`).
 */

/**
 * Motifs d'un détail technique :
 *  1. un identifiant en MAJUSCULES_SOULIGNÉES qui se termine par un mot de secret
 *     ou d'adresse (…_KEY, …_SECRET, …_TOKEN, …_PASSWORD, …_DSN, …_URL…) ;
 *  2. une variable préfixée par un fournisseur ou un composant d'infrastructure
 *     (SUPABASE_…, DATABASE_…, VAULT_…, LIVEKIT_…, EXPO_PUBLIC_…, VITE_…) ;
 *  3. le rôle Supabase `service_role` et la lecture `process.env`.
 * Un rôle métier affichable comme SUPER_ADMIN n'est PAS visé.
 */
export const MOTIFS_TECHNIQUES = Object.freeze([
  /\b(?:[A-Z][A-Z0-9]*_)+(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|DSN|CREDENTIALS?|URL|URI)\b/,
  /\b(?:SUPABASE|DATABASE|DIRECT|VAULT|LIVEKIT|FIREBASE|FCM|APNS|EXPO_PUBLIC|VITE|COREMESH|CORE_MESH|CORE_COM|JWT|SENTRY|REDIS|KEYCLOAK|POSTGRES|PG|OFFLINE_SYNC|EVENT_PUBLISHER|SECRETS_PROVIDER)_[A-Z0-9_]+\b/,
  /service_role/i,
  /process\.env/,
]);

/** Message neutre de remplacement (présent dans le catalogue anglais). */
export const MESSAGE_SERVICE_INDISPONIBLE = 'Service momentanément indisponible, réessaie dans quelques instants';

/** Vrai si le texte contient un nom de variable serveur, de clé ou de jeton. */
/**
 * Valeurs MÉTIER qui ressemblent à un nom de variable mais n'en sont pas :
 * `APNS_VOIP` est le canal push d'Apple pour les appels (type d'appareil),
 * affichable côté clients. Elles sont retirées avant l'examen ;
 * une vraie variable `APNS_…` (APNS_KEY_ID, APNS_PRIVATE_KEY…) reste détectée.
 */
const VALEURS_METIER = /\bAPNS_VOIP\b/g;

export const estMessageTechnique = (message) =>
  typeof message === 'string' && MOTIFS_TECHNIQUES.some((motif) => motif.test(message.replace(VALEURS_METIER, '')));

/**
 * Renvoie le message à montrer à l'utilisateur : le message d'origine s'il est
 * propre, sinon le message neutre. Le texte d'origine doit être journalisé par
 * l'appelant (le gestionnaire d'erreurs le fait pour tout 5xx).
 */
export const messagePublic = (message) => (estMessageTechnique(message) ? MESSAGE_SERVICE_INDISPONIBLE : message);
