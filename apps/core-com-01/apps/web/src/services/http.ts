import axios, {
  AxiosError,
  type AxiosRequestConfig,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
  type Method,
} from 'axios';

import { API_BASE_URL, APP, TIMEOUTS } from '@/lib/config';
import { lireCorpsErreur } from '@/lib/corps-erreur';
import { messagePourUtilisateur } from '@/lib/message-utilisateur';
import { getActiveOrganizationId } from '@/lib/redirects';
import { ulid } from '@/lib/ulid';
import { tr, useI18nStore } from '@/i18n';

import { entetesIdentite } from './identite';
import { sessionStore } from './session';
import { RequestError, type ApiEnvelope, type ApiMeta } from './types';

/**
 * Client HTTP unique de l'application.
 *
 * Contrat serveur (CDC §13.1) :
 * - succès : `{ success, message?, data, meta? }` — on ne remonte que `data`/`meta` ;
 * - erreur : `{ success:false, message, requestId, errors?, details? }` → `RequestError`.
 *
 * Deux comportements transverses sont gérés ici plutôt qu'à chaque appel :
 * 1. le 401 déclenche UN refresh rotatif puis rejoue la requête ;
 * 2. `idempotent: true` pose un `Idempotency-Key` (ULID) pour les POST sensibles.
 */

export type ExtraConfig = {
  /** Pose un `Idempotency-Key` généré côté client (POST sensibles). */
  idempotent?: boolean;
  /** Force un timeout différent (upload 60 s). */
  timeoutMs?: number;
  /** N'attache pas le jeton (endpoints publics). */
  anonymous?: boolean;
  /** Ne tente pas de refresh sur 401 (login, register). */
  skipAuthRefresh?: boolean;
  /**
   * P-02 / P02-W-02 (ARB-01) — n'ajoute PAS l'en-tête `X-Organization-Id` :
   * la liste personnelle des blocages ne dépend d'aucune organisation active.
   */
  sansOrganisation?: boolean;
};

type ClientRequestConfig = AxiosRequestConfig & ExtraConfig;
type InterceptedConfig = InternalAxiosRequestConfig & ExtraConfig & { _retried?: boolean };

export const http = axios.create({
  baseURL: API_BASE_URL,
  timeout: TIMEOUTS.request,
  // Audit WM-F3 — le site s'identifie comme client Web (journaux, quotas).
  headers: { 'X-Client': `web/${APP.version}` },
});

/** Callback posé par le store d'authentification : purge l'écran connecté. */
let onSessionLost: (() => void) | null = null;
export function setSessionLostHandler(handler: (() => void) | null) {
  onSessionLost = handler;
}

http.interceptors.request.use((raw) => {
  const config = raw as InterceptedConfig;
  if (config.timeoutMs) config.timeout = config.timeoutMs;

  if (!config.anonymous) {
    // Jeton externe, sinon identité de développement local (aucun écran de connexion).
    for (const [nom, valeur] of Object.entries(entetesIdentite())) config.headers.set(nom, valeur);
    const activeOrgId = config.sansOrganisation ? null : getActiveOrganizationId();
    if (activeOrgId && !config.headers.get('X-Organization-Id')) {
      config.headers.set('X-Organization-Id', activeOrgId);
    }
  }

  const locale = useI18nStore.getState().locale;
  config.headers.set('Accept-Language', locale);

  if (config.idempotent && !config.headers.get('Idempotency-Key')) {
    config.headers.set('Idempotency-Key', ulid());
  }

  return config;
});

/** Transforme n'importe quelle erreur axios en `RequestError` typée. */
function toRequestError(error: AxiosError): RequestError {
  const response = error.response;
  if (!response) {
    // Timeout, DNS coupé, mode avion : statut 0 = famille `network`.
    // Message traduit (langue courante) : le texte technique d'axios (« Network Error ») n'est pas destiné à l'utilisateur.
    return new RequestError(0, tr('errors.network'));
  }
  // R8 : un corps d'erreur JSON reçu en texte (exports CSV) est relu comme objet.
  const body = lireCorpsErreur(response.data);
  // Aucun nom de variable serveur ni de clé n'est montré (CORE-MESH-PREPROD-FINISH-001).
  return new RequestError(response.status, messagePourUtilisateur(body.message ?? error.message, tr('errors.serviceUnavailable')), {
    errors: body.errors as never,
    details: body.details as never,
    requestId: (body.requestId as string) ?? null,
  });
}

/**
 * Rejoue une requête après refresh, en conservant méthode, corps et options.
 *
 * Audit W-H1 — renvoie la RÉPONSE axios complète, comme le chemin normal de
 * l'intercepteur : `request()` lit ensuite `response.data` (l'enveloppe) puis
 * `.data`. Renvoyer `response.data` faisait lire `enveloppe.data.data` →
 * `undefined` pour toute requête rejouée après expiration du jeton (15 min).
 * Aligné sur apps/Mobile/src/services/api/http.ts.
 *
 * Audit WM-F4 — une erreur au rejeu (403, 422…) est normalisée en
 * `RequestError`, comme toute autre erreur du client.
 */
export async function replay(config: InterceptedConfig): Promise<AxiosResponse> {
  const headers = { ...(config.headers as object), ...entetesIdentite() } as Record<string, unknown>;
  try {
    return await axios.request({
      ...config,
      headers: headers as InternalAxiosRequestConfig['headers'],
      baseURL: config.baseURL,
      transformRequest: undefined,
      transformResponse: undefined,
    });
  } catch (error) {
    throw error instanceof AxiosError ? toRequestError(error) : error;
  }
}

http.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const config = error.config as InterceptedConfig | undefined;
    const status = error.response?.status;

    if (status === 401 && config && !config._retried && !config.skipAuthRefresh && !config.anonymous) {
      config._retried = true;
      // Jeton externe éventuellement renouvelable ; sinon l'identité est perdue.
      const token = await sessionStore.refresh();
      if (token) return replay(config);
      onSessionLost?.();
    }

    throw toRequestError(error);
  },
);

export interface RequestResult<T> {
  data: T;
  meta?: ApiMeta;
  message?: string;
}

async function request<T>(method: Method, url: string, options?: ClientRequestConfig): Promise<RequestResult<T>> {
  const response = await http.request<ApiEnvelope<T>>({
    ...options,
    url,
    method,
  });
  const body = response.data;
  return { data: body.data, meta: body.meta, message: body.message };
}

export const api = {
  get: <T>(url: string, options?: ClientRequestConfig) => request<T>('GET', url, options),
  post: <T>(url: string, body?: unknown, options?: ClientRequestConfig) =>
    request<T>('POST', url, { ...options, data: body }),
  patch: <T>(url: string, body?: unknown, options?: ClientRequestConfig) =>
    request<T>('PATCH', url, { ...options, data: body }),
  put: <T>(url: string, body?: unknown, options?: ClientRequestConfig) =>
    request<T>('PUT', url, { ...options, data: body }),
  delete: <T>(url: string, options?: ClientRequestConfig) =>
    request<T>('DELETE', url, options),
};

/** Retire les clés vides d'un objet de query (axios les sérialiserait en "undefined"). */
export function cleanQuery<T extends object>(query: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') {
      out[key as keyof T] = value as T[keyof T];
    }
  }
  return out;
}
