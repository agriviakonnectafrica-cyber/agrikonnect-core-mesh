import type { ConfigContext, ExpoConfig } from 'expo/config';

/**
 * Configuration Expo = app.json + options natives activées par drapeaux de BUILD.
 *
 * - `EXPO_PUBLIC_PUSH=true` : notifications push Firebase Cloud Messaging
 *   (plugins Firebase, expo-notifications, permission POST_NOTIFICATIONS,
 *   mode d'arrière-plan `remote-notification`).
 * - `EXPO_PUBLIC_NATIVE_CALLS=true` : APPELS AUDIO natifs (WebRTC/LiveKit,
 *   CallKit/ConnectionService) ; inclut aussi les push (sonnerie).
 *
 * Sans drapeau, la configuration est exactement celle d'app.json (Expo Go reste
 * utilisable). Avec un drapeau, il faut un build de développement
 * (`npx expo run:android` ou EAS), pas Expo Go.
 *
 * Aucun secret ici. Les fichiers Firebase (google-services.json,
 * GoogleService-Info.plist) sont ignorés par Git : fournis localement (chemins
 * dans .env) ou par EAS (variables de type fichier).
 */

// Évalué par Node (Expo CLI) : `require` existe ; le projet n'embarque pas les types Node.
declare const require: (id: string) => { existsSync: (chemin: string) => boolean };

/**
 * Premier chemin défini parmi les variables, sinon le fichier par défaut s'il
 * existe à la racine du projet (répertoire courant d'Expo CLI).
 */
const fichierFirebase = (variables: string[], parDefaut: string): string | undefined => {
  for (const nom of variables) {
    if (process.env[nom]) return process.env[nom];
  }
  return require('fs').existsSync(`./${parDefaut}`) ? `./${parDefaut}` : undefined;
};

/** Profils EAS distribués : jamais construits sans API https (audit WM-M6). */
export const PROFILS_DISTRIBUES = ['preview', 'production'] as const;

/**
 * Audit WM-M6 — un APK `preview` ou un AAB `production` construit sans
 * `EXPO_PUBLIC_API_BASE_URL` démarrait sur le repli `http://localhost:4000`
 * (src/lib/config.ts) : application installable mais incapable d'atteindre
 * un serveur. Le build échoue désormais tout de suite, avec la cause.
 *
 * L'URL vient de l'environnement EAS (tableau de bord Expo, « Environment
 * variables ») : eas.json ne la fixe plus, pour ne pas écraser cette valeur.
 * Elle doit être l'adresse COMPLÈTE du Core API, chemin `/api/v1` compris
 * (ex. `https://<service>.onrender.com/api/v1`) : une adresse d'hébergeur nue
 * (`https://onrender.com`) donnait un APK qui répondait 405/404 à la connexion.
 */
export function verifierUrlApiDistribuee(env: Record<string, string | undefined> = process.env): void {
  const profil = env.EAS_BUILD_PROFILE ?? '';
  if (!(PROFILS_DISTRIBUES as readonly string[]).includes(profil)) return;
  const url = (env.EXPO_PUBLIC_API_BASE_URL ?? '').trim();
  let valide = false;
  try {
    const analyse = new URL(url);
    valide = analyse.protocol === 'https:' && analyse.hostname.length > 0 && /\/api\/v1\/?$/.test(analyse.pathname);
  } catch {
    valide = false;
  }
  if (!valide) {
    throw new Error(
      `Build EAS « ${profil} » refusé : EXPO_PUBLIC_API_BASE_URL doit être l'URL https:// complète du Core API, `
        + `terminée par /api/v1 (valeur reçue : ${url ? `« ${url} »` : 'absente'}). `
        + `Corrige-la dans l'environnement EAS « ${profil} » (tableau de bord Expo → Environment variables).`,
    );
  }
}

type Plugin = NonNullable<ExpoConfig['plugins']>[number];
type OptionsBuild = { ios?: Record<string, unknown>; android?: Record<string, unknown> };

/**
 * Fusionne des options dans l'entrée `expo-build-properties` d'app.json
 * (minSdk 24 ; compileSdk 37 et targetSdk 36 = valeurs de React Native 0.88,
 * node_modules/react-native/gradle/libs.versions.toml ; ABI armeabi-v7a +
 * arm64-v8a) au lieu d'en ajouter une seconde : deux entrées du même plugin
 * s'écraseraient au prebuild.
 */
export function avecProprietesBuild(plugins: Plugin[], ajout: OptionsBuild): Plugin[] {
  const index = plugins.findIndex((p) => p === 'expo-build-properties' || (Array.isArray(p) && p[0] === 'expo-build-properties'));
  const existant = index >= 0 && Array.isArray(plugins[index]) ? ((plugins[index] as unknown[])[1] as OptionsBuild | undefined) : undefined;
  const actuel: OptionsBuild = existant ?? {};
  const fusion: Plugin = ['expo-build-properties', {
    ...actuel,
    ios: { ...(actuel.ios ?? {}), ...(ajout.ios ?? {}) },
    android: { ...(actuel.android ?? {}), ...(ajout.android ?? {}) },
  }];
  return index >= 0 ? plugins.map((p, i) => (i === index ? fusion : p)) : [...plugins, fusion];
}

export default ({ config }: ConfigContext): ExpoConfig => {
  verifierUrlApiDistribuee();
  const base = config as ExpoConfig;
  // HTTP en clair autorisé UNIQUEMENT si l'API configurée est en http://
  // (build de test vers un serveur local) ; jamais pour une API https.
  const enClair = (process.env.EXPO_PUBLIC_API_BASE_URL ?? '').startsWith('http://');
  const appels = process.env.EXPO_PUBLIC_NATIVE_CALLS === 'true';
  const push = appels || process.env.EXPO_PUBLIC_PUSH === 'true';
  if (!push) {
    return { ...base, plugins: avecProprietesBuild(base.plugins ?? [], { android: { usesCleartextTraffic: enClair } }) };
  }

  const micro = 'AgriKonnect utilise le micro uniquement pendant les appels audio que vous passez ou acceptez.';
  // Sonneries : VIBRATE (motifs des canaux messages / appels), WAKE_LOCK (réveil
  // en Doze), USE_FULL_SCREEN_INTENT (appel entrant plein écran, téléphone verrouillé).
  const permissionsPush = [
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.WAKE_LOCK',
    'android.permission.VIBRATE',
    'android.permission.USE_FULL_SCREEN_INTENT',
  ];
  const permissionsAppels = [
    'android.permission.RECORD_AUDIO',
    'android.permission.MODIFY_AUDIO_SETTINGS',
    'android.permission.BLUETOOTH_CONNECT',
    'android.permission.USE_FULL_SCREEN_INTENT',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_MICROPHONE',
    'android.permission.FOREGROUND_SERVICE_PHONE_CALL',
    'android.permission.MANAGE_OWN_CALLS',
    'android.permission.READ_PHONE_STATE',
    'android.permission.CALL_PHONE',
  ];

  return {
    ...base,
    ios: {
      ...base.ios,
      // GOOGLE_SERVICE_INFO_PLIST (.env local) ; GOOGLE_SERVICES_PLIST (nom historique / EAS).
      googleServicesFile: fichierFirebase(['GOOGLE_SERVICE_INFO_PLIST', 'GOOGLE_SERVICES_PLIST'], 'GoogleService-Info.plist'),
      entitlements: {
        ...(base.ios?.entitlements ?? {}),
        'aps-environment': process.env.APNS_ENVIRONMENT === 'production' ? 'production' : 'development',
      },
      infoPlist: {
        ...(base.ios?.infoPlist ?? {}),
        ...(appels ? { NSMicrophoneUsageDescription: micro } : {}),
        UIBackgroundModes: appels ? ['audio', 'voip', 'remote-notification'] : ['remote-notification'],
      },
    },
    android: {
      ...base.android,
      googleServicesFile: fichierFirebase(['GOOGLE_SERVICES_JSON'], 'google-services.json'),
      permissions: Array.from(
        new Set([...(base.android?.permissions ?? []), ...permissionsPush, ...(appels ? permissionsAppels : [])]),
      ),
    },
    plugins: [
      // React Native Firebase exige des frameworks statiques sur iOS ; options
      // fusionnées dans l'entrée unique `expo-build-properties` d'app.json.
      ...avecProprietesBuild(base.plugins ?? [], {
        ios: { useFrameworks: 'static' },
        android: { usesCleartextTraffic: enClair },
      }),
      'expo-dev-client',
      '@react-native-firebase/app',
      '@react-native-firebase/messaging',
      // Pas d'option `color` : expo-notifications déclarerait
      // com.google.firebase.messaging.default_notification_color, déjà déclaré par
      // @react-native-firebase/messaging → échec de fusion du manifeste (build EAS).
      // Icône de notification : silhouette blanche du logo (exigence Android), sans `color`.
      ['expo-notifications', { icon: './assets/notification-icon.png' }],
      ...(appels
        ? [
            '@livekit/react-native-expo-plugin',
            ['@config-plugins/react-native-webrtc', { microphonePermission: micro }],
            '@config-plugins/react-native-callkeep',
          ]
        : []),
    ] as ExpoConfig['plugins'],
  };
};
