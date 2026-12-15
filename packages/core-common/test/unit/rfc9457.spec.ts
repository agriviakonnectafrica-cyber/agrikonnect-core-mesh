import { D08ExceptionFilter, PROBLEM_JSON, acceptsProblemJson, d08Error, toProblemDetails } from '../../src';

/**
 * Erreurs RFC 9457 — négociation de contenu ADDITIVE (directive CORE-MESH, étape 1).
 *
 * - Sans `Accept: application/problem+json` : corps D08 strictement inchangé
 *   (schéma fermé des contrats figés CORE-API-CONTRACTS-001).
 * - Avec : membres RFC 9457 (type, title, status, detail, instance) + membres D08
 *   conservés comme extensions (RFC 9457 §3.2), type de média problem+json.
 */

/** Réponse Express minimale qui enregistre ce que le filtre écrit (transport seul). */
function fausseReponse() {
  const etat: { status?: number; type?: string; json?: unknown; texte?: string; entetes: Record<string, string> } = { entetes: {} };
  const reponse = {
    headersSent: false,
    setHeader: (nom: string, valeur: string) => { etat.entetes[nom] = valeur; },
    status(code: number) { etat.status = code; return reponse; },
    type(media: string) { etat.type = media; return reponse; },
    json(corps: unknown) { etat.json = corps; return reponse; },
    send(texte: string) { etat.texte = texte; return reponse; }
  };
  return { reponse, etat };
}

/** Exécute le filtre réel sur une erreur, avec l'en-tête Accept fourni. */
function executer(erreur: unknown, accept?: string) {
  const { reponse, etat } = fausseReponse();
  const requete = { method: 'GET', path: '/api/v1/ressources/42', originalUrl: '/api/v1/ressources/42?jeton=secret', headers: accept ? { accept } : {} };
  const hote = { switchToHttp: () => ({ getResponse: () => reponse, getRequest: () => requete }) };
  new D08ExceptionFilter('CORE-TEST', 'test', 'CORE-TEST-1').catch(erreur, hote as never);
  return etat;
}

describe('RFC 9457 — détection de la demande', () => {
  it('reconnaît problem+json, y compris dans une liste pondérée', () => {
    expect(acceptsProblemJson('application/problem+json')).toBe(true);
    expect(acceptsProblemJson('application/json, application/problem+json;q=0.9')).toBe(true);
    expect(acceptsProblemJson('APPLICATION/PROBLEM+JSON')).toBe(true);
  });

  it('ignore les demandes sans problem+json', () => {
    expect(acceptsProblemJson(undefined)).toBe(false);
    expect(acceptsProblemJson('application/json')).toBe(false);
    expect(acceptsProblemJson('*/*')).toBe(false);
  });
});

describe('RFC 9457 — corps produit', () => {
  it('construit les cinq membres standard et conserve les membres D08', () => {
    const corps = toProblemDetails(
      { code: 'NOT_FOUND', message: 'Ressource introuvable.', correlationId: 'c-1', timestamp: '2026-12-15T10:00:00.000000Z', retryable: false },
      404,
      '/api/v1/x/1?q=1'
    );
    expect(corps).toMatchObject({
      type: 'urn:agrikonnect:core-mesh:error:NOT_FOUND',
      title: 'NOT_FOUND',
      status: 404,
      detail: 'Ressource introuvable.',
      instance: '/api/v1/x/1',
      code: 'NOT_FOUND',
      retryable: false,
      correlationId: 'c-1'
    });
  });

  it('filtre réel : problem+json servi sur demande, sans fuite de chaîne de requête', () => {
    const etat = executer(d08Error(404, 'NOT_FOUND', 'Ressource introuvable.'), 'application/problem+json');
    expect(etat.status).toBe(404);
    expect(etat.type).toBe(PROBLEM_JSON);
    const corps = JSON.parse(etat.texte ?? '{}') as Record<string, unknown>;
    expect(corps.type).toBe('urn:agrikonnect:core-mesh:error:NOT_FOUND');
    expect(corps.status).toBe(404);
    expect(corps.instance).toBe('/api/v1/ressources/42');
    expect(JSON.stringify(corps)).not.toContain('secret');
    expect(corps.code).toBe('NOT_FOUND');
    expect(etat.entetes['X-Correlation-Id']).toBe(corps.correlationId);
  });

  it('filtre réel : D08 strictement inchangé sans demande explicite (contrat figé)', () => {
    const etat = executer(d08Error(409, 'CONFLICT', 'Conflit.', false));
    expect(etat.status).toBe(409);
    expect(etat.type).toBeUndefined();
    const corps = etat.json as Record<string, unknown>;
    expect(Object.keys(corps).sort()).toEqual(['code', 'correlationId', 'message', 'retryable', 'spanId', 'timestamp', 'traceId']);
  });

  it('une erreur 500 ne divulgue aucun détail, même en RFC 9457', () => {
    const etat = executer(new Error('mot de passe postgres=xyz'), 'application/problem+json');
    const corps = JSON.parse(etat.texte ?? '{}') as Record<string, unknown>;
    expect(corps.status).toBe(500);
    expect(corps.detail).toBe('Erreur interne sans détail sensible.');
    expect(JSON.stringify(corps)).not.toContain('xyz');
  });
});
