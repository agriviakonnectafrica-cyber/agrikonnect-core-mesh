import { CoreMeshClient, OptionsClient, TOPOLOGIE, assertTopologie, attenteGigue, lireRetryAfter, normaliserProbleme } from '../../src';

/**
 * SDK CORE-MESH — tests unitaires.
 *
 * Seul le transport HTTP est remplacé par un serveur scripté (file de réponses) :
 * toute la logique du SDK (en-têtes, reprises, gigue, coupe-circuit, idempotence,
 * normalisation RFC 9457, absence de fuite de secret) s'exécute réellement.
 */
type Reponse = { status: number; corps?: unknown; entetes?: Record<string, string> } | 'RESEAU' | 'DELAI';

interface Appel { url: string; methode: string; entetes: Record<string, string>; corps: string | undefined }

/** Serveur scripté : consomme une réponse par appel, enregistre chaque requête reçue. */
function serveur(reponses: Reponse[]) {
  const appels: Appel[] = [];
  const fetchFactice = (async (url: string, init: RequestInit) => {
    appels.push({ url, methode: String(init.method), entetes: { ...(init.headers as Record<string, string>) }, corps: init.body as string | undefined });
    const suivante = reponses.shift();
    if (suivante === undefined) throw new Error('réponse non scriptée');
    if (suivante === 'RESEAU') throw new TypeError('fetch failed');
    if (suivante === 'DELAI') { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
    const texte = suivante.corps === undefined ? '' : typeof suivante.corps === 'string' ? suivante.corps : JSON.stringify(suivante.corps);
    return {
      ok: suivante.status >= 200 && suivante.status < 300,
      status: suivante.status,
      headers: { get: (nom: string) => suivante.entetes?.[nom.toLowerCase()] ?? null },
      text: async () => texte
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return { fetchFactice, appels };
}

let horloge = 1_000_000;
const attentes: number[] = [];
let compteurId = 0;

function client(reponses: Reponse[], options: Partial<OptionsClient> = {}) {
  const { fetchFactice, appels } = serveur(reponses);
  const journal: unknown[] = [];
  const sdk = new CoreMeshClient({
    baseUrl: 'https://core.agrikonnect.test',
    sourceBloc: 'BLOC1',
    sourceVersion: 'V1',
    jeton: 'jwt-SECRET-ne-pas-fuiter',
    cleApiService: 'cle-SECRETE-service',
    organisationId: 'org-1',
    fetch: fetchFactice,
    genererId: () => `id-${++compteurId}`,
    maintenant: () => horloge,
    attendre: async (ms) => { attentes.push(ms); horloge += ms; },
    aleatoire: () => 0.5,
    journal: (entree) => journal.push(entree),
    ...options
  });
  return { sdk, appels, journal };
}

beforeEach(() => { horloge = 1_000_000; attentes.length = 0; compteurId = 0; });

describe('Topologie 3 Blocs × 10 versions', () => {
  it('couvre exactement les 10 versions, sans doublon', () => {
    const toutes = Object.values(TOPOLOGIE).flat();
    expect(toutes).toHaveLength(10);
    expect(new Set(toutes).size).toBe(10);
  });

  it('accepte chaque couple officiel et refuse les couples croisés', () => {
    for (const [bloc, versions] of Object.entries(TOPOLOGIE)) for (const v of versions) expect(() => assertTopologie(bloc, v)).not.toThrow();
    expect(() => assertTopologie('BLOC1', 'V3')).toThrow(/V3 appartient à BLOC2/);
    expect(() => assertTopologie('BLOC4', 'V1')).toThrow(/sourceBloc inconnu/);
    expect(() => assertTopologie('BLOC3', 'V11')).toThrow(/inconnue/);
  });

  it('refuse un client mal configuré dès la construction', () => {
    expect(() => client([], { sourceBloc: 'BLOC2', sourceVersion: 'V9' })).toThrow(/V9 appartient à BLOC3/);
    expect(() => client([], { baseUrl: 'http://core.example.com' })).toThrow(/HTTPS/);
    expect(() => client([], { baseUrl: 'http://localhost:8080' })).not.toThrow();
  });
});

describe('Appel nominal et en-têtes standard', () => {
  it('renvoie OK avec les données et pose les 7 en-têtes', async () => {
    const { sdk, appels } = client([{ status: 200, corps: { items: [1] } }]);
    const r = await sdk.get<{ items: number[] }>('/api/v1/payment-providers', { query: { limit: 5 } });
    expect(r).toEqual({ status: 'OK', data: { items: [1] }, httpStatus: 200, correlationId: 'id-1' });
    expect(appels[0]!.url).toBe('https://core.agrikonnect.test/api/v1/payment-providers?limit=5');
    expect(appels[0]!.entetes).toMatchObject({
      Authorization: 'Bearer jwt-SECRET-ne-pas-fuiter',
      'X-Service-Api-Key': 'cle-SECRETE-service',
      'X-Organization-Id': 'org-1',
      'X-Correlation-Id': 'id-1',
      'X-Source-Bloc': 'BLOC1',
      'X-Source-Version': 'V1',
      Accept: 'application/json, application/problem+json'
    });
    expect(appels[0]!.entetes['Idempotency-Key']).toBeUndefined(); // lecture : pas de clé
  });

  it('pose une clé d’idempotence sur les écritures et la garde CONSTANTE entre reprises', async () => {
    const { sdk, appels } = client([{ status: 503 }, 'RESEAU', { status: 201, corps: { id: 'x' } }]);
    const r = await sdk.post('/api/v1/comm/messages', { texte: 'bonjour' });
    expect(r.status).toBe('OK');
    expect(appels).toHaveLength(3);
    const cles = new Set(appels.map((a) => a.entetes['Idempotency-Key']));
    expect(cles.size).toBe(1);
    expect([...cles][0]).toBeTruthy();
    expect(appels[0]!.corps).toBe(JSON.stringify({ texte: 'bonjour' }));
  });

  it('utilise la clé d’idempotence fournie (clientOpId hors ligne)', async () => {
    const { sdk, appels } = client([{ status: 202, corps: {} }]);
    await sdk.post('/api/v1/comm/messages', {}, { cleIdempotence: 'op-locale-42', organisationId: 'org-9' });
    expect(appels[0]!.entetes['Idempotency-Key']).toBe('op-locale-42');
    expect(appels[0]!.entetes['X-Organization-Id']).toBe('org-9');
  });

  it('accepte une réponse 204 sans corps', async () => {
    const { sdk } = client([{ status: 204 }]);
    expect(await sdk.appeler({ methode: 'DELETE', chemin: '/api/v1/x/1' })).toMatchObject({ status: 'OK', data: null, httpStatus: 204 });
  });
});

describe('Interrupteur et configuration', () => {
  it('active=false : NON_DISPONIBLE/DESACTIVE sans aucun appel réseau', async () => {
    const { sdk, appels } = client([], { active: false });
    expect(await sdk.get('/api/v1/x')).toMatchObject({ status: 'NON_DISPONIBLE', reason: 'DESACTIVE', tentatives: 0 });
    expect(appels).toHaveLength(0);
    expect(sdk.estActif()).toBe(false);
  });

  it('sans jeton ni clé : NON_CONFIGURE', async () => {
    const { sdk, appels } = client([], { jeton: () => '', cleApiService: '' });
    expect(await sdk.get('/api/v1/x')).toMatchObject({ reason: 'NON_CONFIGURE' });
    expect(appels).toHaveLength(0);
  });

  it('une source de jeton qui échoue ne fait pas lever le SDK', async () => {
    const { sdk } = client([], { jeton: () => { throw new Error('coffre indisponible'); } });
    expect(await sdk.get('/api/v1/x')).toMatchObject({ status: 'NON_DISPONIBLE', reason: 'NON_CONFIGURE' });
  });

  it('refuse un chemin absolu externe (pas de détournement d’hôte)', async () => {
    const { sdk, appels } = client([]);
    expect(await sdk.get('//evil.example/x')).toMatchObject({ reason: 'NON_CONFIGURE' });
    expect(await sdk.get('https://evil.example/x')).toMatchObject({ reason: 'NON_CONFIGURE' });
    expect(appels).toHaveLength(0);
  });
});

describe('Reprises, gigue et Retry-After', () => {
  it('ne rejoue jamais un refus 4xx et renvoie le problème RFC 9457', async () => {
    const { sdk, appels } = client([{ status: 409, corps: { code: 'CONFLICT', message: 'Conflit.', retryable: false, correlationId: 'c' } }]);
    const r = await sdk.post('/api/v1/x', {});
    expect(appels).toHaveLength(1);
    expect(r).toMatchObject({
      status: 'NON_DISPONIBLE', reason: 'REFUSE', httpStatus: 409, tentatives: 1,
      problem: { type: 'urn:agrikonnect:core-mesh:error:CONFLICT', title: 'CONFLICT', status: 409, detail: 'Conflit.', code: 'CONFLICT', retryable: false }
    });
  });

  it('rejoue réseau/délai/5xx puis abandonne avec la dernière raison', async () => {
    const { sdk, appels } = client(['RESEAU', 'DELAI', 'DELAI']);
    expect(await sdk.get('/api/v1/x')).toMatchObject({ status: 'NON_DISPONIBLE', reason: 'DELAI', tentatives: 3 });
    expect(appels).toHaveLength(3);
    // Gigue complète avec aléa 0,5 : 0,5×200 puis 0,5×400.
    expect(attentes).toEqual([100, 200]);
  });

  it('respecte Retry-After (secondes) en le bornant au plafond', async () => {
    const { sdk } = client([{ status: 429, entetes: { 'retry-after': '2' } }, { status: 429, entetes: { 'retry-after': '3600' } }, { status: 200, corps: {} }]);
    expect((await sdk.get('/api/v1/x')).status).toBe('OK');
    expect(attentes).toEqual([2000, 5000]);
  });

  it('qualifie une saturation persistante en SATURE', async () => {
    const { sdk } = client([{ status: 503 }, { status: 503 }, { status: 429 }]);
    expect(await sdk.get('/api/v1/x')).toMatchObject({ reason: 'SATURE', httpStatus: 429 });
  });

  it('qualifie un 5xx persistant en ERREUR_SERVEUR', async () => {
    const { sdk } = client([{ status: 502 }, { status: 500 }, { status: 504 }]);
    expect(await sdk.get('/api/v1/x')).toMatchObject({ reason: 'ERREUR_SERVEUR', httpStatus: 504 });
  });

  it('signale une réponse 2xx illisible sans lever', async () => {
    const { sdk } = client([{ status: 200, corps: '<html>' }]);
    expect(await sdk.get('/api/v1/x')).toMatchObject({ reason: 'REPONSE_INVALIDE', httpStatus: 200 });
  });

  it('fonctions pures : gigue bornée et Retry-After en date HTTP', () => {
    expect(attenteGigue(10, 200, 5_000, () => 0.999)).toBeLessThan(5_000);
    expect(attenteGigue(0, 200, 5_000, () => 0)).toBe(0);
    expect(lireRetryAfter(new Date(1_000_000 + 1_500).toUTCString(), 1_000_000, 5_000)).toBeLessThanOrEqual(1_500);
    expect(lireRetryAfter('demain', 0, 5_000)).toBeNull();
    expect(lireRetryAfter(null, 0, 5_000)).toBeNull();
  });
});

describe('Coupe-circuit', () => {
  const options: Partial<OptionsClient> = { reprise: { maxReprises: 0 }, coupeCircuit: { seuilEchecs: 2, dureeOuvertureMs: 10_000 } };

  it('s’ouvre après N échecs et répond immédiatement sans réseau', async () => {
    const { sdk, appels, journal } = client(['RESEAU', 'RESEAU'], options);
    await sdk.get('/api/v1/x');
    await sdk.get('/api/v1/x');
    expect(sdk.etatCircuit()).toBe('OUVERT');
    expect(await sdk.get('/api/v1/x')).toMatchObject({ reason: 'CIRCUIT_OUVERT', tentatives: 0 });
    expect(appels).toHaveLength(2);
    expect(journal).toContainEqual(expect.objectContaining({ evenement: 'circuit_ouvert' }));
  });

  it('laisse passer UN essai après le délai, puis se referme sur succès', async () => {
    const { sdk, journal } = client(['RESEAU', 'RESEAU', { status: 200, corps: { ok: true } }], options);
    await sdk.get('/api/v1/x');
    await sdk.get('/api/v1/x');
    horloge += 10_000;
    expect(sdk.etatCircuit()).toBe('SEMI_OUVERT');
    expect((await sdk.get('/api/v1/x')).status).toBe('OK');
    expect(sdk.etatCircuit()).toBe('FERME');
    expect(journal).toContainEqual(expect.objectContaining({ evenement: 'circuit_referme' }));
  });

  it('se rouvre si l’essai échoue', async () => {
    const { sdk } = client(['RESEAU', 'RESEAU', 'RESEAU'], options);
    await sdk.get('/api/v1/x');
    await sdk.get('/api/v1/x');
    horloge += 10_000;
    await sdk.get('/api/v1/x');
    expect(sdk.etatCircuit()).toBe('OUVERT');
  });

  it('un refus 4xx n’ouvre jamais le circuit (le service répond)', async () => {
    const { sdk } = client([{ status: 400 }, { status: 403 }, { status: 404 }], options);
    for (let i = 0; i < 3; i += 1) await sdk.get('/api/v1/x');
    expect(sdk.etatCircuit()).toBe('FERME');
  });
});

describe('Sécurité : aucune fuite de secret', () => {
  it('ni le résultat ni le journal ne contiennent le jeton ou la clé', async () => {
    const { sdk, journal } = client(['RESEAU', 'RESEAU', 'RESEAU', { status: 401, corps: { code: 'UNAUTHENTICATED', message: 'Jeton refusé.' } }]);
    const r1 = await sdk.get('/api/v1/x');
    const r2 = await sdk.get('/api/v1/x');
    const tout = JSON.stringify([r1, r2, journal]);
    expect(tout).not.toContain('jwt-SECRET');
    expect(tout).not.toContain('cle-SECRETE');
  });

  it('un journal défaillant ne casse jamais un appel', async () => {
    const { sdk } = client(['RESEAU', { status: 200, corps: {} }], { journal: () => { throw new Error('disque plein'); } });
    expect((await sdk.get('/api/v1/x')).status).toBe('OK');
  });
});

describe('Normalisation des erreurs (RFC 9457 et D08)', () => {
  it('conserve un corps RFC 9457 natif', () => {
    expect(normaliserProbleme(404, { type: 'urn:x', title: 'Introuvable', status: 404, detail: 'd', instance: '/a' }))
      .toEqual({ type: 'urn:x', title: 'Introuvable', status: 404, detail: 'd', instance: '/a' });
  });

  it('convertit un corps D08 et tolère un corps vide ou non JSON', () => {
    expect(normaliserProbleme(422, { code: 'UNPROCESSABLE_ENTITY', message: 'm', retryable: false }))
      .toMatchObject({ type: 'urn:agrikonnect:core-mesh:error:UNPROCESSABLE_ENTITY', title: 'UNPROCESSABLE_ENTITY', detail: 'm' });
    expect(normaliserProbleme(500, null)).toEqual({ type: 'about:blank', title: 'HTTP 500', status: 500 });
  });
});
