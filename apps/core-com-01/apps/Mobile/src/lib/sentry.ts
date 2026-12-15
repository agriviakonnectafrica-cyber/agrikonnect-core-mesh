import * as Sentry from '@sentry/react-native';

/**
 * Supervision des erreurs (Sentry) — application Mobile (Expo).
 *
 * Activation conditionnelle : sans `EXPO_PUBLIC_SENTRY_DSN` (injectée dans le
 * bundle au build), Sentry n'est pas initialisé : aucun envoi.
 *
 * Confidentialité : `sendDefaultPii: false` (le SDK React Native n'expose pas
 * `dataCollection`), et `beforeSend` retire le corps des requêtes ; ni capture d'écran, ni hiérarchie de
 * vues (elles afficheraient noms, parcelles, téléphones), ni enregistrement de
 * session ; en-têtes d'authentification et paramètres sensibles masqués ;
 * utilisateur réduit à son identifiant technique.
 */

export const MASQUE = '[masqué]';

const ENTETES_SENSIBLES = ['authorization', 'cookie', 'x-mfa-proof', 'x-api-key', 'x-service-token'];

export const cleSensible = (cle: string): boolean =>
  /pass(word|wd)?|mot.?de.?passe|secret|token|authorization|cookie|otp|mfa|api[-_]?key|private[-_]?key/i.test(cle)
  || /^(code|pin)$/i.test(cle);

export const masquerProfond = (valeur: unknown, profondeur = 0): unknown => {
  if (profondeur > 8 || valeur === null || typeof valeur !== 'object') return valeur;
  if (Array.isArray(valeur)) return valeur.map((v) => masquerProfond(v, profondeur + 1));
  const sortie: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(valeur as Record<string, unknown>)) {
    sortie[k] = cleSensible(k) ? MASQUE : masquerProfond(v, profondeur + 1);
  }
  return sortie;
};

/** Masque les paramètres sensibles d'une URL (`?token=…`, `#access_token=…`). */
export const masquerUrl = (url: string): string =>
  url.replace(/([?&#])([^=&#]+)=([^&#]*)/g, (tout, sep: string, cle: string) =>
    (cleSensible(decodeURIComponent(cle)) ? `${sep}${cle}=${MASQUE}` : tout));

type EvenementSentry = Sentry.Event;
type FilAriane = Sentry.Breadcrumb;

export const nettoyerEvenement = <T extends EvenementSentry>(evenement: T): T => {
  const e = { ...evenement };
  if (e.request) {
    const headers = Object.fromEntries(
      Object.entries(e.request.headers ?? {}).map(([k, v]) => [k, ENTETES_SENSIBLES.includes(k.toLowerCase()) ? MASQUE : v]),
    );
    e.request = {
      ...e.request,
      headers,
      cookies: undefined,
      url: e.request.url ? masquerUrl(e.request.url) : e.request.url,
      data: undefined,
    };
  }
  if (e.user) e.user = e.user.id ? { id: e.user.id } : undefined;
  if (e.extra) e.extra = masquerProfond(e.extra) as typeof e.extra;
  if (Array.isArray(e.breadcrumbs)) e.breadcrumbs = e.breadcrumbs.map(nettoyerFilAriane);
  return e;
};

export const nettoyerFilAriane = (fil: FilAriane): FilAriane => {
  const f = { ...fil };
  if (f.data) {
    const data = masquerProfond(f.data) as Record<string, unknown>;
    for (const champ of ['url', 'from', 'to']) {
      if (typeof data[champ] === 'string') data[champ] = masquerUrl(data[champ] as string);
    }
    f.data = data;
  }
  if (typeof f.message === 'string') f.message = masquerUrl(f.message);
  return f;
};

export const SENTRY_DSN = (process.env.EXPO_PUBLIC_SENTRY_DSN ?? '').trim();

let initialise = false;

/** Initialise Sentry une seule fois, et seulement si un DSN est fourni. */
export function initialiserSentry(): boolean {
  if (!SENTRY_DSN || initialise) return initialise;
  Sentry.init({
    dsn: SENTRY_DSN,
    environment: __DEV__ ? 'development' : 'production',
    sendDefaultPii: false,
    attachScreenshot: false,
    attachViewHierarchy: false,
    tracesSampleRate: __DEV__ ? 1.0 : 0.1,
    beforeSend: nettoyerEvenement,
    beforeSendTransaction: nettoyerEvenement,
    beforeBreadcrumb: nettoyerFilAriane,
  });
  initialise = true;
  return true;
}

/** Erreurs de rendu interceptées par nos propres frontières d'erreur. */
export function signalerErreur(erreur: unknown, contexte?: Record<string, unknown>): void {
  if (!initialise) return;
  Sentry.captureException(erreur, contexte ? { extra: masquerProfond(contexte) as Record<string, unknown> } : undefined);
}
