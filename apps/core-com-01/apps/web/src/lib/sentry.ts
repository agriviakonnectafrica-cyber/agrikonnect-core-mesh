import * as Sentry from '@sentry/react';

import { API_BASE_URL } from './config';

/**
 * Supervision des erreurs (Sentry) — application Web.
 *
 * Activation conditionnelle : sans `VITE_SENTRY_DSN` (variable lue AU BUILD),
 * Sentry n'est pas initialisé et aucune requête n'est émise vers Sentry.
 *
 * Confidentialité : collecte RESTRICTIVE explicite (`dataCollection`, Sentry v11,
 * dont les valeurs par défaut collectent utilisateur, cookies, en-têtes, corps et
 * paramètres d'URL ; `sendDefaultPii` n'existe plus) — ni corps HTTP, ni cookies,
 * ni utilisateur automatique ; en-têtes d'authentification et paramètres
 * sensibles masqués ; utilisateur réduit à son identifiant technique. Les en-têtes de traçage
 * (`sentry-trace`, `baggage`) ne partent QUE vers l'API AgriKonnect.
 */

export const MASQUE = '[masqué]';

const ENTETES_SENSIBLES = new Set(['authorization', 'cookie', 'x-mfa-proof', 'x-api-key', 'x-service-token']);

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

/** Base commune des événements d'erreur et des transactions. */
type EvenementSentry = Sentry.Event;
type FilAriane = Sentry.Breadcrumb;

export const nettoyerEvenement = <T extends EvenementSentry>(evenement: T): T => {
  const e = { ...evenement };
  if (e.request) {
    const headers = Object.fromEntries(
      Object.entries(e.request.headers ?? {}).map(([k, v]) => [k, ENTETES_SENSIBLES.has(k.toLowerCase()) ? MASQUE : v]),
    );
    e.request = {
      ...e.request,
      headers,
      cookies: undefined,
      url: e.request.url ? masquerUrl(e.request.url) : e.request.url,
      query_string: typeof e.request.query_string === 'string' ? masquerUrl(`?${e.request.query_string}`).slice(1) : e.request.query_string,
      data: masquerProfond(e.request.data),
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
    if (typeof data.url === 'string') data.url = masquerUrl(data.url);
    if (typeof data.from === 'string') data.from = masquerUrl(data.from);
    if (typeof data.to === 'string') data.to = masquerUrl(data.to);
    f.data = data;
  }
  if (typeof f.message === 'string') f.message = masquerUrl(f.message);
  return f;
};

const origineApi = (): string | null => {
  try {
    return new URL(API_BASE_URL).origin;
  } catch {
    return null;
  }
};

export const SENTRY_DSN = (import.meta.env.VITE_SENTRY_DSN ?? '').trim();

export function initialiserSentry(): boolean {
  if (!SENTRY_DSN) return false;
  const api = origineApi();
  Sentry.init({
    dsn: SENTRY_DSN,
    environment: import.meta.env.MODE,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: { request: { deny: [...ENTETES_SENSIBLES] }, response: false },
      httpBodies: [],
      urlQueryParams: true,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    },
    integrations: [Sentry.browserTracingIntegration()],
    tracesSampleRate: import.meta.env.PROD ? 0.1 : 1.0,
    // En-têtes de traçage uniquement vers l'API AgriKonnect (jamais vers des tiers).
    tracePropagationTargets: api ? [api] : [],
    beforeSend: nettoyerEvenement,
    beforeSendTransaction: nettoyerEvenement,
    beforeBreadcrumb: nettoyerFilAriane,
  });
  return true;
}
