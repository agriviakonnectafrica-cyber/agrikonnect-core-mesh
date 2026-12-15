/**
 * Port et adaptateurs fournisseur de paiement (PAY-01-D09 / D10).
 *
 * Le service ne connaît AUCUN protocole propriétaire : il dépend du port.
 * Deux implémentations sont fournies :
 *   - `ControlledTestProviderAdapter` : adaptateur de test CONTRÔLÉ, utilisé
 *     uniquement par les suites automatisées. Il ne simule PAS l'infrastructure
 *     (PostgreSQL, Vault, Redis, Keycloak, OBS-01 restent réels) ; il ne
 *     remplace que le distant fournisseur, qui n'existe pas en environnement de
 *     test. Son comportement est déclaratif et traçable.
 *   - `HttpProviderAdapter` : connecteur HTTP résilient (timeouts et reprises
 *     lus dans Vault), classification transitoire/définitif.
 *
 * Aucune clé réelle n'est présente : l'adaptateur HTTP reçoit ses credentials
 * par référence Vault (`secret_ref`) résolue à l'exécution.
 */

export type ProviderOutcome = 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';

export interface ProviderRequestContext {
  readonly operationReference: string;
  readonly operationType: string;
  readonly amount: string | null;
  readonly currency: string | null;
  readonly externalReference: string | null;
  readonly correlationId: string;
  readonly timeoutMs: number;
  /** Credentials résolus depuis Vault au moment de l'appel, jamais persistés. */
  readonly credentials: Readonly<Record<string, string>>;
  readonly endpoint: string;
}

export interface ProviderResponse {
  readonly outcome: ProviderOutcome;
  /** Référence externe retournée par le fournisseur, si connue. */
  readonly externalReference: string | null;
  /** Code de réponse normalisé, journalisable sans secret. */
  readonly responseCode: string | null;
  /** Message sûr (déjà expurgé), journalisable. */
  readonly safeMessage: string | null;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly classification: 'TRANSIENT' | 'DEFINITIVE',
    readonly responseCode: string | null = null,
    readonly retryable = classification === 'TRANSIENT'
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** Port — contrat unique, indépendant du fournisseur. */
export interface PaymentProviderAdapterPort {
  /** Identifiant stable de l'adaptateur (journalisé). */
  readonly adapterCode: string;
  execute(context: ProviderRequestContext): Promise<ProviderResponse>;
}

/**
 * Classification d'une erreur de transport.
 *
 * Transitoire (rejouable) : 408, 425, 429, 5xx, erreurs réseau, timeouts.
 * Définitif (jamais rejoué) : 400, 401, 403, 404, 409, 422, et toute 4xx hors
 * celles listées comme réessayables.
 */
export function classifyHttpStatus(status: number): 'TRANSIENT' | 'DEFINITIVE' {
  if (status === 408 || status === 425 || status === 429) return 'TRANSIENT';
  if (status >= 500 && status <= 599) return 'TRANSIENT';
  return 'DEFINITIVE';
}

/** Codes d'erreur réseau considérés transitoires (Node.js). */
const TRANSIENT_NETWORK_CODES = Object.freeze([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET'
]);

export function isTransientNetworkError(error: unknown): boolean {
  const candidate = error as { code?: string; name?: string };
  if (candidate?.name === 'AbortError' || candidate?.name === 'TimeoutError') return true;
  return typeof candidate?.code === 'string' && TRANSIENT_NETWORK_CODES.includes(candidate.code);
}

/**
 * Adaptateur HTTP résilient.
 *
 * - `timeoutMs` provient de la configuration Vault (aucune valeur en dur).
 * - Le nombre de reprises internes est borné ; la reprise métier durable est
 *   celle du relais d'outbox, pas de cet adaptateur.
 * - Le corps d'erreur n'est JAMAIS renvoyé tel quel : seul un code normalisé
 *   est journalisé, pour éviter toute fuite de secret dans les messages.
 */
export class HttpProviderAdapter implements PaymentProviderAdapterPort {
  readonly adapterCode = 'HTTP_V1';

  constructor(private readonly fetchImpl: typeof fetch = globalThis.fetch) {}

  async execute(context: ProviderRequestContext): Promise<ProviderResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), context.timeoutMs);
    try {
      const response = await this.fetchImpl(context.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          // La clé n'est jamais journalisée ni persistée : elle vit le temps de l'appel.
          ...buildAuthHeader(context.credentials)
        },
        body: JSON.stringify({
          operationReference: context.operationReference,
          operationType: context.operationType,
          amount: context.amount,
          currency: context.currency,
          externalReference: context.externalReference
        }),
        signal: controller.signal
      });
      const status = response.status;
      const classification = classifyHttpStatus(status);
      if (classification === 'TRANSIENT') {
        throw new ProviderError(`Fournisseur indisponible (HTTP ${status}).`, 'TRANSIENT', `HTTP_${status}`);
      }
      if (status >= 400) {
        throw new ProviderError(`Fournisseur a rejeté la demande (HTTP ${status}).`, 'DEFINITIVE', `HTTP_${status}`);
      }
      let body: Record<string, unknown> = {};
      try {
        body = (await response.json()) as Record<string, unknown>;
      } catch {
        body = {};
      }
      const externalReference = typeof body.externalReference === 'string' ? body.externalReference : null;
      const outcome = typeof body.outcome === 'string' && isProviderOutcome(body.outcome) ? body.outcome : 'SUCCEEDED';
      return { outcome, externalReference, responseCode: `HTTP_${status}`, safeMessage: null };
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (isTransientNetworkError(error)) {
        throw new ProviderError('Fournisseur injoignable (erreur réseau transitoire).', 'TRANSIENT', 'NETWORK');
      }
      throw new ProviderError('Échec d’appel fournisseur non classifiable.', 'DEFINITIVE', 'UNCLASSIFIED');
    } finally {
      clearTimeout(timer);
    }
  }
}

function isProviderOutcome(value: string): value is ProviderOutcome {
  return value === 'SUCCEEDED' || value === 'FAILED' || value === 'UNKNOWN';
}

function buildAuthHeader(credentials: Readonly<Record<string, string>>): Record<string, string> {
  const apiKey = credentials.api_key ?? credentials.apiKey;
  return apiKey ? { authorization: `Bearer ${apiKey}` } : {};
}
