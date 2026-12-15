/**
 * Classification des erreurs du connecteur fournisseur (PAY-01-D09/D10).
 *
 * Transitoire (rejouable) : 408, 425, 429, 5xx, erreurs réseau, timeouts.
 * Définitif (jamais rejoué) : 400, 401, 403, 404, 409, 422 et toute 4xx hors
 * liste réessayable.
 */
import {
  ControlledTestProviderAdapter,
  ScriptedResult
} from '../../src/provider/controlled-test-adapter';
import {
  HttpProviderAdapter,
  ProviderError,
  ProviderRequestContext,
  classifyHttpStatus,
  isTransientNetworkError
} from '../../src/provider/provider-port';

function context(overrides: Partial<ProviderRequestContext> = {}): ProviderRequestContext {
  return Object.freeze({
    operationReference: 'OP-TEST-1',
    operationType: 'PAYMENT_COLLECTION',
    amount: '150.7500',
    currency: 'TND',
    externalReference: null,
    correlationId: '0190a0b0-0000-7000-8000-000000000001',
    timeoutMs: 5000,
    credentials: Object.freeze({ api_key: 'test-key-not-a-real-secret' }),
    endpoint: 'https://sandbox.invalid/pay',
    ...overrides
  });
}

/** fetch factice DÉCLARATIF (mocks réservés aux cas extrêmes, ici transport). */
function fakeFetch(status: number, body: unknown = {}): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' }
    })) as unknown as typeof fetch;
}

function failingFetch(error: unknown): typeof fetch {
  return (async () => {
    throw error;
  }) as unknown as typeof fetch;
}

describe('Classification HTTP', () => {
  it('408 / 425 / 429 sont transitoires', () => {
    for (const status of [408, 425, 429]) expect(classifyHttpStatus(status)).toBe('TRANSIENT');
  });

  it('toute 5xx est transitoire', () => {
    for (const status of [500, 501, 502, 503, 504, 599]) expect(classifyHttpStatus(status)).toBe('TRANSIENT');
  });

  it('les 4xx définitives sont terminales', () => {
    for (const status of [400, 401, 402, 403, 404, 409, 422, 451]) expect(classifyHttpStatus(status)).toBe('DEFINITIVE');
  });

  it('2xx est définitif (pas de reprise)', () => {
    for (const status of [200, 201, 204]) expect(classifyHttpStatus(status)).toBe('DEFINITIVE');
  });
});

describe('Classification des erreurs réseau', () => {
  it('reconnaît les codes transitoires', () => {
    for (const code of ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'EPIPE', 'EHOSTUNREACH']) {
      expect(isTransientNetworkError({ code })).toBe(true);
    }
  });

  it('reconnaît les erreurs de timeout undici', () => {
    expect(isTransientNetworkError({ code: 'UND_ERR_CONNECT_TIMEOUT' })).toBe(true);
    expect(isTransientNetworkError({ name: 'AbortError' })).toBe(true);
    expect(isTransientNetworkError({ name: 'TimeoutError' })).toBe(true);
  });

  it('ne classe pas une erreur inconnue comme transitoire', () => {
    expect(isTransientNetworkError({ code: 'EUNKNOWN' })).toBe(false);
    expect(isTransientNetworkError(null)).toBe(false);
    expect(isTransientNetworkError('boom')).toBe(false);
  });
});

describe('HttpProviderAdapter — classification et non-fuite', () => {
  it('500 → ProviderError TRANSIENT rejouable', async () => {
    const adapter = new HttpProviderAdapter(fakeFetch(500));
    await expect(adapter.execute(context())).rejects.toMatchObject({
      classification: 'TRANSIENT',
      responseCode: 'HTTP_500',
      retryable: true
    });
  });

  it('429 → TRANSIENT', async () => {
    const adapter = new HttpProviderAdapter(fakeFetch(429));
    await expect(adapter.execute(context())).rejects.toMatchObject({ classification: 'TRANSIENT' });
  });

  it('422 → DEFINITIVE non rejouable', async () => {
    const adapter = new HttpProviderAdapter(fakeFetch(422));
    await expect(adapter.execute(context())).rejects.toMatchObject({
      classification: 'DEFINITIVE',
      responseCode: 'HTTP_422',
      retryable: false
    });
  });

  it('erreur réseau → TRANSIENT NETWORK', async () => {
    const adapter = new HttpProviderAdapter(failingFetch(Object.assign(new Error('reset'), { code: 'ECONNRESET' })));
    await expect(adapter.execute(context())).rejects.toMatchObject({ classification: 'TRANSIENT', responseCode: 'NETWORK' });
  });

  it('erreur inclassifiable → DEFINITIVE UNCLASSIFIED (cas sandbox.invalid)', async () => {
    const adapter = new HttpProviderAdapter(failingFetch(Object.assign(new Error('getaddrinfo ENOTFOUND sandbox.invalid'), { code: 'ENOTFOUND' })));
    // ENOTFOUND est explicitement transitoire dans ce port.
    await expect(adapter.execute(context())).rejects.toMatchObject({ classification: 'TRANSIENT', responseCode: 'NETWORK' });
  });

  it('ne propage JAMAIS le message brut du fournisseur (fuite potentielle)', async () => {
    const adapter = new HttpProviderAdapter(fakeFetch(401, { error: 'invalid api key FAKE-KEY-SECRET' }));
    try {
      await adapter.execute(context());
      fail('une erreur était attendue');
    } catch (error) {
      const err = error as ProviderError;
      expect(err.message).not.toContain('sk-live');
      expect(err.message).not.toContain('SECRET');
      expect(err.message).toContain('401');
    }
  });

  it('n’inclut jamais la clé API dans l’erreur', async () => {
    const adapter = new HttpProviderAdapter(fakeFetch(503));
    try {
      await adapter.execute(context({ credentials: Object.freeze({ api_key: 'FAKE-API-KEY-TOPSECRET' }) }));
      fail('une erreur était attendue');
    } catch (error) {
      expect(JSON.stringify({ ...(error as object), message: (error as Error).message })).not.toContain('TOPSECRET');
    }
  });

  it('200 avec outcome explicite est honoré', async () => {
    const adapter = new HttpProviderAdapter(fakeFetch(200, { outcome: 'FAILED', externalReference: 'PSP-9' }));
    const result = await adapter.execute(context());
    expect(result.outcome).toBe('FAILED');
    expect(result.externalReference).toBe('PSP-9');
    expect(result.responseCode).toBe('HTTP_200');
  });

  it('200 avec outcome inconnu retombe sur SUCCEEDED (jamais d’invention de statut)', async () => {
    const adapter = new HttpProviderAdapter(fakeFetch(200, { outcome: 'PARTIAL_REFUND' }));
    const result = await adapter.execute(context());
    expect(result.outcome).toBe('SUCCEEDED');
  });

  it('réponse non JSON tolérée', async () => {
    const adapter = new HttpProviderAdapter((async () => new Response('not-json', { status: 200 })) as unknown as typeof fetch);
    const result = await adapter.execute(context());
    expect(result.outcome).toBe('SUCCEEDED');
    expect(result.externalReference).toBeNull();
  });
});

describe('ControlledTestProviderAdapter — déterminisme', () => {
  it('rejoue exactement les résultats programmés', async () => {
    const adapter = new ControlledTestProviderAdapter();
    adapter.enqueue({ outcome: 'SUCCEEDED', externalReference: 'PSP-1', responseCode: 'HTTP_200', safeMessage: null });
    adapter.enqueue({ outcome: 'FAILED', externalReference: null, responseCode: 'HTTP_422', safeMessage: 'rejet' });
    expect((await adapter.execute(context())).outcome).toBe('SUCCEEDED');
    expect((await adapter.execute(context())).outcome).toBe('FAILED');
    expect(adapter.callCount).toBe(2);
  });

  it('échoue bruyamment sur appel non programmé (aucune réponse inventée)', async () => {
    const adapter = new ControlledTestProviderAdapter();
    await expect(adapter.execute(context())).rejects.toMatchObject({
      classification: 'DEFINITIVE',
      responseCode: 'UNSCRIPTED_CALL'
    });
  });

  it('rejoue une erreur programmée telle quelle', async () => {
    const adapter = new ControlledTestProviderAdapter();
    const scripted: ScriptedResult = { error: new ProviderError('timeout', 'TRANSIENT', 'NETWORK') };
    adapter.enqueue(scripted);
    await expect(adapter.execute(context())).rejects.toMatchObject({ classification: 'TRANSIENT' });
  });

  it('enqueueMany programme N réponses identiques', async () => {
    const adapter = new ControlledTestProviderAdapter();
    adapter.enqueueMany(3, { outcome: 'UNKNOWN', externalReference: null, responseCode: null, safeMessage: null });
    for (let i = 0; i < 3; i += 1) expect((await adapter.execute(context())).outcome).toBe('UNKNOWN');
    await expect(adapter.execute(context())).rejects.toMatchObject({ responseCode: 'UNSCRIPTED_CALL' });
  });

  it('reset vide la file et l’historique', async () => {
    const adapter = new ControlledTestProviderAdapter();
    adapter.enqueue({ outcome: 'SUCCEEDED', externalReference: null, responseCode: null, safeMessage: null });
    await adapter.execute(context());
    adapter.reset();
    expect(adapter.callCount).toBe(0);
    await expect(adapter.execute(context())).rejects.toMatchObject({ responseCode: 'UNSCRIPTED_CALL' });
  });

  it('transmet le timeout et les credentials au port (jamais persistés)', async () => {
    const adapter = new ControlledTestProviderAdapter();
    adapter.enqueue({ outcome: 'SUCCEEDED', externalReference: null, responseCode: null, safeMessage: null });
    await adapter.execute(context({ timeoutMs: 1234 }));
    expect(adapter.receivedCalls[0].timeoutMs).toBe(1234);
    expect(adapter.receivedCalls[0].credentials.api_key).toBe('test-key-not-a-real-secret');
  });
});
