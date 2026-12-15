/**
 * Exigences CDC couvertes : I18N-01.
 *
 * Chaque identifiant renvoie à la règle appliquée dans ce fichier ; la preuve
 * exécutable correspondante est référencée dans `tests/` (voir docs/TRACEABILITY.md).
 */
import 'dotenv/config';
import { z } from 'zod';

import { verifierConfigMessagerie } from './messagingConfig.js';
import { verifierUrlWebPublique } from './publicWebUrl.js';
import { verifierUrlBase } from './databaseUrl.js';
import { verifierSecuriteProduction } from './securiteProduction.js';

/** Variable facultative laissée vide = « non configurée », pas « mal configurée ». */
const emptyToUndefined = (value) => (value === '' ? undefined : value);

/**
 * Validation stricte des variables d'environnement.
 * Refus de démarrer si une variable critique manque (SEC-08 : pas de secret par défaut).
 */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),

  // Base de données Supabase (Postgres)
  DATABASE_URL: z
    .string()
    .min(1, 'DATABASE_URL est requis')
    .refine((v) => v.startsWith('postgres'), 'DATABASE_URL doit être une URL PostgreSQL'),
  DIRECT_URL: z.string().min(1).optional(),
  /**
   * Base visée par `prisma migrate` / `db push` (directUrl du schéma). Vide par
   * défaut : la CLI de migration refuse alors de s'exécuter, ce qui empêche de
   * viser par mégarde la base partagée avec V1. Jamais lue par l'API.
   */
  COMM_MIGRATION_DATABASE_URL: z.string().optional(),
  /**
   * Interrupteurs d'exploitation de la communication (remplacent les
   * paramètres `settings` de l'ancienne administration V1) :
   *  - COMM_MODULES_DISABLED : liste séparée par des virgules parmi
   *    `sms`, `appels`, `statuts` → 403 `module_disabled` ;
   *  - COMM_MAINTENANCE=true : écritures refusées (403 `maintenance_mode`).
   */
  COMM_MODULES_DISABLED: z.string().default(''),
  COMM_MAINTENANCE: z.enum(['true', 'false']).default('false'),

  // Supabase
  SUPABASE_URL: z.string().url('SUPABASE_URL doit être une URL valide'),
  SUPABASE_ANON_KEY: z.string().min(1, 'SUPABASE_ANON_KEY est requis'),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
  /** Bucket de stockage objet pour les médias publics (photos d'exploitation) */
  SUPABASE_BUCKET_MEDIA: z.string().default('media'),
  /** Bucket privé pour les documents de vérification (SEC-07) */
  SUPABASE_BUCKET_PRIVATE: z.string().default('private-documents'),

  CORS_ORIGIN: z.string().default('http://localhost:5173'),

  /*
   * Accès ouvert de DÉVELOPPEMENT LOCAL (stabilisation autonome, sans écran de
   * connexion). Ce n'est PAS une authentification : quand une requête arrive
   * SANS jeton `Authorization`, depuis le poste ou le Wi-Fi local privé, elle
   * est rattachée à l'identité de développement `DEV_USER_ID` (ou à l'en-tête
   * `X-Dev-User-Id`), décrite dans `DEV_IDENTITIES_FILE` ou déjà présente dans
   * l'annuaire de communication — jamais lue dans les tables V1. Un jeton
   * Supabase fourni reste vérifié normalement.
   * Refusé en production : le démarrage échoue (voir plus bas).
   */
  DEV_OPEN_ACCESS: z.enum(['true', 'false']).default('false'),
  /**
   * Portée réseau de l'accès ouvert : `lan` (défaut : poste + adresses PRIVÉES
   * du Wi-Fi local 10.x / 172.16-31.x / 192.168.x, pour un téléphone physique)
   * ou `loopback` (127.0.0.1 / ::1 seulement). Jamais d'adresse publique ;
   * jamais derrière un proxy ; jamais en production.
   */
  DEV_OPEN_ACCESS_SCOPE: z.enum(['loopback', 'lan']).default('lan'),
  DEV_USER_ID: z.preprocess(emptyToUndefined, z.string().uuid('DEV_USER_ID doit être un UUID').optional()),
  /**
   * Identités de développement (accès ouvert) : fichier JSON local, chemin
   * relatif au dossier `backend/`. Modèle : `dev/identites.example.json`.
   */
  DEV_IDENTITIES_FILE: z.string().default('dev/identites.local.json'),
  /**
   * IdentityContextPort (src/ports/identityPort.js) — source de l'identité V1 :
   *  - `local_dev` : jeton Supabase vérifié par Supabase Auth ; contexte lu
   *    dans l'annuaire de communication (jamais dans les tables V1) ou dans les
   *    identités de développement ; accès ouvert possible. Interdit en production ;
   *  - `v1_http`   : identité résolue par HTTP auprès de V1 (`GET /api/v1/me`),
   *    aucun SQL sur les tables d'identité V1 ;
   *  - `core_mesh` : même contrat, via la passerelle CORE-MESH.
   * Défaut : `local_dev` hors production, `v1_http` en production.
   */
  IDENTITY_PROVIDER: z.preprocess(emptyToUndefined, z.enum(['local_dev', 'v1_http', 'core_mesh']).optional()),
  V1_IDENTITY_BASE_URL: z.preprocess(emptyToUndefined, z.string().url('V1_IDENTITY_BASE_URL doit être une URL').optional()),
  V1_IDENTITY_ME_PATH: z.string().startsWith('/').default('/api/v1/me'),
  CORE_MESH_GATEWAY_URL: z.preprocess(emptyToUndefined, z.string().url('CORE_MESH_GATEWAY_URL doit être une URL').optional()),
  CORE_MESH_IDENTITY_PATH: z.string().startsWith('/').default('/api/v1/me'),
  IDENTITY_HTTP_TIMEOUT_MS: z.coerce.number().int().min(200).max(30000).default(3000),
  IDENTITY_CACHE_TTL_MS: z.coerce.number().int().min(0).max(300000).default(30000),
  /**
   * EventPublisherPort (src/ports/eventPublisherPort.js) — publication des
   * événements `domain.entity.action.v1` : `outbox` (table propre comm_outbox_events, dans
   * la transaction métier), `http` (relais CORE-EVT-02, après validation),
   * `log` (journal seulement) ou `none`.
   */
  EVENT_PUBLISHER: z.enum(['outbox', 'http', 'log', 'none']).default('outbox'),
  /**
   * OfflineSyncPort (src/ports/offlineSyncPort.js) — journal du mécanisme
   * hors-ligne COMP-05 : `none` (défaut, idempotence métier seule) ou
   * `core_offline_sync` (schéma de AGRIKONNECT_DB_02, rôle runtime EXECUTE seul).
   */
  OFFLINE_SYNC_PROVIDER: z.enum(['none', 'core_offline_sync']).default('none'),
  OFFLINE_SYNC_DATABASE_URL: z.preprocess(emptyToUndefined, z.string().url('OFFLINE_SYNC_DATABASE_URL doit être une URL').optional()),
  /**
   * Liens serveur COMP-05 (paquet @agrikonnect/core-com-links) :
   *  - SECRETS_PROVIDER=vault : secrets d'exécution lus dans Vault KV v2 au
   *    démarrage (src/demarrage.js), avant la lecture de cette configuration ;
   *  - CORE_AUDIT_PROVIDER=core_obs_01 : origine (Bloc, version) validée sur
   *    chaque requête et audit local relayé, signé, vers COMP-01 (CORE-OBS-01).
   * Les deux exigent CORE_COM_LINKS_RUNTIME (fichier de réglages SANS secret).
   */
  SECRETS_PROVIDER: z.enum(['env', 'vault']).default('env'),
  CORE_AUDIT_PROVIDER: z.enum(['none', 'core_obs_01']).default('none'),
  CORE_COM_LINKS_RUNTIME: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  CORE_EVT_RELAY_URL: z.preprocess(emptyToUndefined, z.string().url('CORE_EVT_RELAY_URL doit être une URL').optional()),
  CORE_EVT_RELAY_TOKEN: z.preprocess(emptyToUndefined, z.string().min(32, 'CORE_EVT_RELAY_TOKEN : 32 caractères minimum').optional()),
  /** Jetons des services consommateurs (V1→V10) : `nom:jeton` séparés par des virgules (≥ 32 car.). */
  INTEGRATION_SERVICE_TOKENS: z.string().default(''),
  /** Opérations accordées par service : `nom:conversations|notifications|sms|directory,…` (refus par défaut ; `directory` = V1 seulement). */
  INTEGRATION_SERVICE_SCOPES: z.string().default(''),
  /**
   * Magasin du limiteur d'écritures : `postgres` (partagé entre instances,
   * défaut en production) ou `memory` (défaut hors production).
   */
  RATE_LIMIT_STORE: z.preprocess(emptyToUndefined, z.enum(['memory', 'postgres']).optional()),
  /** Temps réel Socket.IO (V2 §8.7) — désactivable pour les tests et scripts */
  REALTIME_ENABLED: z.enum(['true', 'false']).default('true'),
  /** W11/W12 : intervalle du filet de révocation des sockets (délai maximal hors API). */
  REALTIME_RECHECK_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
  /** Tâches planifiées internes — désactivables pour les scripts et les tests */
  JOBS_ENABLED: z.enum(['true', 'false']).default('true'),

  /*
   * Appels audio (LiveKit Cloud). DÉSACTIVÉS par défaut.
   * Interrupteur d'infrastructure : `CALLS_ENABLED=false` coupe le module quel
   * que soit le réglage d'administration `modules.appels` (voir
   * src/modules/calls/callsConfig.js pour la règle de priorité complète).
   * Les trois variables LIVEKIT_* sont des secrets/adresses de déploiement :
   * vides = module indisponible (jamais de valeur par défaut).
   */
  CALLS_ENABLED: z.enum(['true', 'false']).default('false'),
  LIVEKIT_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  LIVEKIT_API_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  LIVEKIT_API_SECRET: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  /** Durée de vie d'un jeton LiveKit (s) : courte, le client en redemande un pour rejoindre. */
  CALL_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(300),
  /** Délai de sonnerie avant « appel manqué » (s). */
  CALL_RING_TIMEOUT_SECONDS: z.coerce.number().int().min(10).max(300).default(45),
  /** Plafond de participants d'une conférence, hôte compris. */
  CALL_MAX_PARTICIPANTS: z.coerce.number().int().min(2).max(50).default(8),

  /*
   * Notifications push. DÉSACTIVÉES par défaut (`PUSH_ENABLED=false`).
   * Un fournisseur n'est utilisé que si PUSH_ENABLED=true ET ses variables
   * sont toutes présentes (src/integrations/push.js). Secrets : jamais dans le
   * dépôt, jamais journalisés ; clés privées au format PEM (\n échappés acceptés).
   */
  PUSH_ENABLED: z.enum(['true', 'false']).default('false'),
  /** Android — Firebase Cloud Messaging, API HTTP v1 (compte de service). */
  FCM_PROJECT_ID: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  FCM_CLIENT_EMAIL: z.preprocess(emptyToUndefined, z.string().email().optional()),
  FCM_PRIVATE_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  /**
   * Alternative aux trois variables FCM_* : chemin du fichier JSON du compte de
   * service Firebase Admin (relatif à `backend/` ou absolu). Voir src/config/firebase.js.
   */
  FIREBASE_SERVICE_ACCOUNT_PATH: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  /** iOS — APNs, authentification par jeton (clé .p8). */
  APNS_TEAM_ID: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  APNS_KEY_ID: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  APNS_PRIVATE_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  /** Identifiant de l'application iOS ; le sujet VoIP est `<bundle>.voip`. */
  APNS_BUNDLE_ID: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  /** `sandbox` (builds de développement) ou `production` (TestFlight / App Store). */
  APNS_ENVIRONMENT: z.enum(['sandbox', 'production']).default('sandbox'),
  /**
   * Supervision des erreurs (Sentry) — FACULTATIVE. Sans `SENTRY_DSN`, Sentry
   * n'est pas initialisé : aucun appel réseau (tests, développement local).
   * La lecture effective se fait dans `src/instrument.js`, chargé en premier.
   */
  SENTRY_DSN: z.preprocess(emptyToUndefined, z.string().url('SENTRY_DSN doit être une URL').optional()),
  SENTRY_ENVIRONMENT: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(64).optional()),
  PUBLIC_WEB_URL: z.string().default('http://localhost:5173'),

  // Intégrations (non bloquantes en dev : providers "console" par défaut)
  SMS_PROVIDER: z.enum(['console', 'twilio', 'africastalking', 'webhook']).default('console'),
  /** Fournisseur générique (passerelle locale, agrégateur multi-pays, test) */
  /*
     * Une variable optionnelle laissée vide n'est pas une erreur : « non
     * configuré » et « mal configuré » sont deux états différents, seul le second
     * doit empêcher le démarrage. Même convention que SATELLITE_API_URL plus bas —
     * sans elle, copier `.env.example` tel quel casse le démarrage, ce qui pousse
     * l'exploitant à inventer une URL factice.
     */
  SMS_WEBHOOK_URL: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().url().optional(),
  ),
  SMS_API_KEY: z.string().optional(),
  SMS_SENDER: z.string().default('AGRIKONNECT'),

  /**
   * Twilio (étape E). **Secrets uniquement ici, jamais dans le code ni les
   * journaux** : `TWILIO_AUTH_TOKEN` est aussi la clé de signature des
   * webhooks, sa fuite permettrait de forger des accusés de remise.
   */
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  /**
   * Identifiant d'expéditeur **alphanumérique**.
   *
   * En RDC, l'alphanumérique est pris en charge dynamiquement et l'identifiant
   * est préservé ; l'identifiant **numérique n'est pas remis par le réseau
   * Airtel**. 11 caractères au plus, au moins une lettre, identifiant générique
   * déconseillé. Vérifié par `validateSenderId()`.
   */
  TWILIO_SENDER_ID: z.string().default('AGRIKONNECT'),

  /**
   * Numéro expéditeur de **repli**, volontairement optionnel.
   *
   * S'il est vide — le défaut —, un refus de l'identifiant alphanumérique reste
   * un refus, et la raison est journalisée. Aucune bascule silencieuse :
   * l'agriculteur reconnaît l'expéditeur, et en RDC les identifiants
   * **numériques ne sont pas remis par Airtel**. Renseigner cette variable est
   * donc une décision explicite, pas un réglage par défaut.
   */
  TWILIO_FALLBACK_FROM: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().optional(),
  ),
  /**
   * URL de base de l'API. Séparée pour que les tests visent un faux serveur
   * HTTP : c'est la seule façon d'exercer l'envoi sans compte réel.
   */
  TWILIO_API_BASE_URL: z.string().url().default('https://api.twilio.com'),
  /** URL d'accusé de remise, déclarée dans la console Twilio. */
  /*
     * Une variable optionnelle laissée vide n'est pas une erreur : « non
     * configuré » et « mal configuré » sont deux états différents, seul le second
     * doit empêcher le démarrage. Même convention que SATELLITE_API_URL plus bas —
     * sans elle, copier `.env.example` tel quel casse le démarrage, ce qui pousse
     * l'exploitant à inventer une URL factice.
     */
  TWILIO_STATUS_CALLBACK_URL: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().url().optional(),
  ),
  /**
   * URL publique du webhook, **telle que déclarée chez Twilio**.
   *
   * L'URL fait partie du matériel signé : derrière un mandataire qui termine le
   * TLS, la reconstruire depuis la requête peut échouer. La fixer ici lève
   * l'ambiguïté. Vide = reconstruction depuis les en-têtes `X-Forwarded-*`.
   */
  /*
     * Une variable optionnelle laissée vide n'est pas une erreur : « non
     * configuré » et « mal configuré » sont deux états différents, seul le second
     * doit empêcher le démarrage. Même convention que SATELLITE_API_URL plus bas —
     * sans elle, copier `.env.example` tel quel casse le démarrage, ce qui pousse
     * l'exploitant à inventer une URL factice.
     */
  TWILIO_WEBHOOK_BASE_URL: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().url().optional(),
  ),
  TWILIO_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),

  /**
   * Garde-fous de coût. Le SMS est payant et c'est le canal primaire : un lot
   * d'alertes mal réglé se traduit directement en facture.
   */
  SMS_DAILY_LIMIT_PER_FARMER: z.coerce.number().int().min(0).default(5),
  /** Plafond par organisation et par jour. `0` = illimité. */
  SMS_DAILY_LIMIT_PER_ORGANIZATION: z.coerce.number().int().min(0).default(500),
  /** Usage couvert par le consentement et le plafond. */
  SMS_ALERT_PURPOSE: z.string().default('ALERT'),
  /*
   * Fenêtre de silence : pas d'alerte SMS la nuit.
   *
   * La recommandation de conformité Twilio pour la RDC impose des envois en
   * heures diurnes. Une alerte agronomique à 3 h du matin réveille sans
   * informer : rien dans le cycle d'une culture ne se joue à cette heure, et un
   * canal qui réveille inutilement finit par être ignoré — ou bloqué.
   *
   * Le fuseau est celui du destinataire, pas celui du serveur : un backend
   * hébergé en Europe qui appliquerait son heure locale enverrait en pleine
   * nuit à Kinshasa.
   */
  SMS_QUIET_HOURS_ENABLED: z.enum(['true', 'false']).default('true'),
  /** Début de la fenêtre de silence, `HH:MM` en heure locale du destinataire. */
  SMS_QUIET_START: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'SMS_QUIET_START attend HH:MM').default('21:00'),
  /** Fin de la fenêtre de silence. Une fin antérieure au début traverse minuit. */
  SMS_QUIET_END: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'SMS_QUIET_END attend HH:MM').default('06:00'),
  /** Fuseau appliqué quand le destinataire n'en déclare pas. */
  SMS_DEFAULT_TIMEZONE: z.string().default('Africa/Kinshasa'),
  EMAIL_PROVIDER: z.enum(['console', 'resend', 'sendgrid', 'webhook']).default('console'),
  /*
     * Une variable optionnelle laissée vide n'est pas une erreur : « non
     * configuré » et « mal configuré » sont deux états différents, seul le second
     * doit empêcher le démarrage. Même convention que SATELLITE_API_URL plus bas —
     * sans elle, copier `.env.example` tel quel casse le démarrage, ce qui pousse
     * l'exploitant à inventer une URL factice.
     */
  EMAIL_WEBHOOK_URL: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().url().optional(),
  ),
  EMAIL_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default('no-reply@agrikonnect.africa'),
  /**
   * Domaines vérifiés chez le fournisseur, séparés par des virgules.
   *
   * Vide = aucun contrôle : on ne peut pas deviner la liste, et refuser de
   * démarrer sur un domaine inconnu bloquerait un déploiement légitime. Un
   * domaine d'exemple (`example.com`, `localhost`) est toujours refusé.
   */
  /**
   * URL de base des API e-mail.
   *
   * Séparées pour la même raison que `TWILIO_API_BASE_URL` : c'est le seul moyen
   * d'exercer l'envoi contre un faux serveur HTTP, donc de le tester sans compte
   * réel ni envoi véritable.
   */
  RESEND_API_BASE_URL: z.string().url().default('https://api.resend.com'),
  SENDGRID_API_BASE_URL: z.string().url().default('https://api.sendgrid.com'),
  /** Délai maximal d'un appel fournisseur e-mail. */
  EMAIL_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  EMAIL_VERIFIED_DOMAINS: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().optional(),
  ),
  // Règles métier paramétrables (aucune valeur en dur dans le code)
  OTP_TTL_MINUTES: z.coerce.number().int().positive().default(10),
  SIGNED_URL_TTL_SECONDS: z.coerce.number().int().positive().default(300),

  NOTIFICATION_RETENTION_DAYS: z.coerce.number().int().positive().default(90),
  /**
   * Délai minimal entre deux notifications d'une même alerte encore ouverte,
   * en heures (CDC §8 : une alerte par paramètre et par épisode, avec rappel).
   *
   * Réglage d'exploitation, pas une caractéristique matérielle : il dépend du
   * coût du SMS et de la tolérance de l'agriculteur, pas d'une fiche technique.
   * `0` désactive la relance — l'alerte reste visible dans l'application.
   *
   * **Provisoire** : 24 h par défaut, à ajuster avec les coopératives pilotes.
   */
  ALERT_RENOTIFY_HOURS: z.coerce.number().min(0).default(24),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  console.error('\n❌ Variables d\'environnement invalides :\n');
  for (const issue of parsed.error.issues) {
    console.error(`   • ${issue.path.join('.')} — ${issue.message}`);
  }
  console.error('\n👉 Copie .env.example vers .env et complète les valeurs.\n');
  process.exit(1);
}

const raw = parsed.data;

/*
 * Accès ouvert de développement : interdit en production, sans exception. Contrôle PREMIER :
 * il ne dépend d’aucune autre variable de production.
 * Une API publique qui rattache des requêtes anonymes à un profil réel serait
 * une prise de compte ouverte à tous.
 */
if (raw.DEV_OPEN_ACCESS === 'true' && raw.NODE_ENV === 'production') {
  console.error('\n❌ DEV_OPEN_ACCESS=true est interdit en production.\n');
  process.exit(1);
}

/*
 * IdentityContextPort : `local_dev` est réservé au développement ; en production,
 * l'identité vient de V1 (ou de la passerelle CORE-MESH) par HTTP, jamais d'une
 * lecture SQL locale. Les messages citent les variables, jamais leur valeur.
 */
const fournisseurIdentite = raw.IDENTITY_PROVIDER ?? (raw.NODE_ENV === 'production' ? 'v1_http' : 'local_dev');
const erreursIdentite = [];
if (fournisseurIdentite === 'local_dev' && raw.NODE_ENV === 'production') {
  erreursIdentite.push('IDENTITY_PROVIDER=local_dev est interdit en production (v1_http ou core_mesh).');
}
if (fournisseurIdentite === 'v1_http' && !raw.V1_IDENTITY_BASE_URL) {
  erreursIdentite.push('IDENTITY_PROVIDER=v1_http exige V1_IDENTITY_BASE_URL.');
}
if (fournisseurIdentite === 'core_mesh' && !raw.CORE_MESH_GATEWAY_URL) {
  erreursIdentite.push('IDENTITY_PROVIDER=core_mesh exige CORE_MESH_GATEWAY_URL.');
}
if (raw.EVENT_PUBLISHER === 'http' && !(raw.CORE_EVT_RELAY_URL && raw.CORE_EVT_RELAY_TOKEN)) {
  erreursIdentite.push('EVENT_PUBLISHER=http exige CORE_EVT_RELAY_URL et CORE_EVT_RELAY_TOKEN.');
}
if (raw.OFFLINE_SYNC_PROVIDER === 'core_offline_sync' && !raw.OFFLINE_SYNC_DATABASE_URL) {
  erreursIdentite.push('OFFLINE_SYNC_PROVIDER=core_offline_sync exige OFFLINE_SYNC_DATABASE_URL.');
}
if ((raw.SECRETS_PROVIDER === 'vault' || raw.CORE_AUDIT_PROVIDER === 'core_obs_01') && !raw.CORE_COM_LINKS_RUNTIME) {
  erreursIdentite.push('SECRETS_PROVIDER=vault ou CORE_AUDIT_PROVIDER=core_obs_01 exige CORE_COM_LINKS_RUNTIME.');
}
if (erreursIdentite.length > 0) {
  console.error('\n❌ Configuration d\'identité / d\'événements invalide :\n');
  for (const erreur of erreursIdentite) console.error(`   • ${erreur}`);
  process.exit(1);
}

/*
 * Configuration de messagerie : une configuration qui ne peut pas fonctionner
 * **empêche le démarrage**. Sans ce contrôle, `SMS_PROVIDER=twilio` avec un
 * secret manquant démarre sans bruit et l'échec n'apparaît qu'au premier envoi —
 * c'est-à-dire au moment où l'on voulait joindre un agriculteur.
 *
 * Les messages citent le nom des variables, jamais leur valeur.
 */
const rapportMessagerie = verifierConfigMessagerie(raw);
for (const avertissement of rapportMessagerie.avertissements) {
  console.warn(`⚠️  Messagerie : ${avertissement}`);
}
if (rapportMessagerie.erreurs.length > 0) {
  console.error('\n❌ Configuration de messagerie incomplète :\n');
  for (const erreur of rapportMessagerie.erreurs) console.error(`   • ${erreur}`);
  console.error(
    '\n👉 Complète .env, ou reviens à SMS_PROVIDER=console / EMAIL_PROVIDER=console '
    + 'pour un démarrage local sans fournisseur.\n',
  );
  process.exit(1);
}

/*
 * Adresse du site web : en production, une valeur locale ou absente enverrait
 * les liens de confirmation d'e-mail vers `localhost`. Le démarrage est refusé
 * plutôt que d'émettre un seul lien inutilisable (voir `publicWebUrl.js`).
 */
const rapportUrlWeb = verifierUrlWebPublique(raw);
if (rapportUrlWeb.erreurs.length > 0) {
  console.error('\n❌ Adresse publique du site invalide pour la production :\n');
  for (const erreur of rapportUrlWeb.erreurs) console.error(`   • ${erreur}`);
  console.error('\n👉 Renseigne PUBLIC_WEB_URL avec l\'adresse https du site web.\n');
  process.exit(1);
}

// Audit F-01 : liste CORS sans « * » en production (voir `securiteProduction.js`).
const rapportCleParametres = {
  erreurs: verifierSecuriteProduction(process.env).erreurs,
};
if (rapportCleParametres.erreurs.length > 0) {
  console.error('\n❌ Configuration de sécurité incomplète pour la production :\n');
  for (const erreur of rapportCleParametres.erreurs) console.error(`   • ${erreur}`);
  console.error('\n👉 Corrige ces variables dans l\'environnement (Render → Environment).\n');
  process.exit(1);
}

// Avertissement seulement : une URL en mode session fonctionne, mais sature vite.
for (const avertissement of verifierUrlBase(raw).avertissements) {
  console.warn(`⚠️  ${avertissement} Voir backend/docs/SUPABASE_CONNEXIONS.md.`);
}

export const env = Object.freeze({
  ...raw,
  isProd: raw.NODE_ENV === 'production',
  isDev: raw.NODE_ENV === 'development',
  rateLimitStore: raw.RATE_LIMIT_STORE ?? (raw.NODE_ENV === 'production' ? 'postgres' : 'memory'),
  devOpenAccess: raw.DEV_OPEN_ACCESS === 'true' && raw.NODE_ENV !== 'production',
  identityProvider: fournisseurIdentite,
  commModulesDisabled: raw.COMM_MODULES_DISABLED.split(',').map((m) => m.trim()).filter(Boolean),
  commMaintenance: raw.COMM_MAINTENANCE === 'true',
  isTest: raw.NODE_ENV === 'test',
  corsOrigins: raw.CORS_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean),
  apiPrefix: '/api/v1',
});
