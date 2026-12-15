/**
 * Tests unitaires des liens COMP-05 : origine, audit signé, secrets KV v2.
 * Vault, Keycloak et OBS sont remplacés ici par des doublures ; les tests
 * d'intégration (test/integration) refont la même chose contre le banc réel.
 */
import { createHmac } from 'node:crypto';

import {
  CHAMPS_AUTORISES, CODE_SERVICE_COM, CommAuditEmitter, OrigineInvalideError, SECRETS_COM_ADMIS,
  SecretsComIndisponiblesError, appliquerSecretsCom, chargeMinimale, formeSignee, lireSecretsCom,
  origineDepuisEntetes, origineParDefaut, creerLiensCom
} from '../../src';

const DEFAUT = origineParDefaut('BLOC1', 'V1');

describe('origine des appels', () => {
  it('sans en-tête : origine par défaut, marquée non déclarée', () => {
    expect(origineDepuisEntetes({}, DEFAUT)).toEqual({ sourceBloc: 'BLOC1', sourceVersion: 'V1', declaree: false });
  });
  it('version seule : le Bloc est déduit de la topologie', () => {
    expect(origineDepuisEntetes({ 'x-source-version': 'v4' }, DEFAUT)).toEqual({ sourceBloc: 'BLOC2', sourceVersion: 'V4', declaree: true });
    expect(origineDepuisEntetes({ 'x-source-version': ['V10'] }, DEFAUT).sourceBloc).toBe('BLOC3');
  });
  it('couple cohérent accepté pour les 10 versions', () => {
    const attendu: Record<string, string> = { V1: 'BLOC1', V2: 'BLOC1', V6: 'BLOC1', V7: 'BLOC1', V8: 'BLOC1', V3: 'BLOC2', V4: 'BLOC2', V5: 'BLOC2', V9: 'BLOC3', V10: 'BLOC3' };
    for (const [version, bloc] of Object.entries(attendu)) {
      expect(origineDepuisEntetes({ 'x-source-bloc': bloc, 'x-source-version': version }, DEFAUT).sourceBloc).toBe(bloc);
    }
  });
  it('couple incohérent, version inconnue, Bloc seul : refus explicite', () => {
    expect(() => origineDepuisEntetes({ 'x-source-bloc': 'BLOC1', 'x-source-version': 'V3' }, DEFAUT)).toThrow(OrigineInvalideError);
    expect(() => origineDepuisEntetes({ 'x-source-version': 'V11' }, DEFAUT)).toThrow(OrigineInvalideError);
    expect(() => origineDepuisEntetes({ 'x-source-bloc': 'BLOC2' }, DEFAUT)).toThrow(OrigineInvalideError);
  });
  it('origine par défaut incohérente : erreur de configuration au démarrage', () => {
    expect(() => origineParDefaut('BLOC3', 'V1')).toThrow();
  });
});

describe('charge minimale', () => {
  it('ne garde que la liste blanche et les scalaires', () => {
    const sortie = chargeMinimale({ conversationId: 'c1', body: 'contenu privé', phone: '+243', attachmentCount: 2, nested: { a: 1 }, viaOfflineSync: true });
    expect(sortie).toEqual({ conversationId: 'c1', attachmentCount: 2, viaOfflineSync: true });
    expect(CHAMPS_AUTORISES).not.toContain('body');
  });
});

/** Vault Transit simulé : HMAC local, version 3, pour vérifier la signature. */
function vaultFactice(echec = false) {
  const cle = Buffer.from('cle-de-test-locale');
  const appels: Buffer[] = [];
  return {
    appels,
    transitHmac: jest.fn(async (_nom: string, data: Buffer) => {
      if (echec) throw new Error('vault down http://adresse-interne');
      appels.push(data);
      return { keyVersion: 3, vaultEncoded: `vault:v3:${createHmac('sha256', cle).update(data).digest('base64')}`, base64Url: '' } as never;
    }),
    readKvV2: jest.fn(async () => ({}))
  };
}

const REGLAGES = {
  obsEndpoint: 'http://obs.test/', tokenEndpoint: 'http://kc.test/token', clientId: 'core-com-01-audit-client',
  scope: 'core_obs_01.ingest', credentialPath: 'agrikonnect/test/core-obs-01/m2m/core-com-01-audit-client',
  serviceName: 'core-com-01', environment: 'test'
};

const ACTE = {
  actionCode: 'message.created', resourceType: 'COMM_MESSAGE', resourceReference: 'msg-1',
  correlationId: '0190a000-0000-7000-8000-000000000001', actorReference: 'user-1',
  origine: origineDepuisEntetes({ 'x-source-version': 'V9' }, DEFAUT),
  data: { conversationId: 'conv-1', body: 'secret', organizationId: 'org-1' }
};

describe('émission d’audit vers CORE-OBS-01', () => {
  it('signe la forme canonique (origine comprise) puis poste un acte complet', async () => {
    const vault = vaultFactice();
    const fetchMock = jest.fn(async () => new Response(JSON.stringify({ id: 'rec-1' }), { status: 201 }));
    const emetteur = new CommAuditEmitter(REGLAGES, vault as never, { getToken: async () => 'jeton' }, fetchMock as never);
    const resultat = await emetteur.emettre(ACTE);

    expect(resultat).toEqual({ delivered: true, auditKeyId: 'vault-transit:com01-audit-integrity:v3', auditRecordId: 'rec-1' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://obs.test/api/v1/audit-records');
    const entetes = init.headers as Record<string, string>;
    expect(entetes.authorization).toBe('Bearer jeton');
    expect(entetes['idempotency-key']).toMatch(/^com01-audit-[0-9a-f-]{36}$/);
    const corps = JSON.parse(String(init.body));
    expect(corps.sourceServiceCode).toBe(CODE_SERVICE_COM);
    expect(corps.eventData).toMatchObject({ sourceBloc: 'BLOC3', sourceVersion: 'V9', sourceDeclared: true, conversationId: 'conv-1', auditSignatureAlgorithm: 'HMAC-SHA256' });
    expect(JSON.stringify(corps)).not.toContain('secret');

    // La signature couvre exactement la forme canonique, origine incluse.
    const { auditSignature, auditSignatureAlgorithm, auditKeyId, ...signees } = corps.eventData;
    expect(auditKeyId).toBe('vault-transit:com01-audit-integrity:v3');
    expect(auditSignatureAlgorithm).toBe('HMAC-SHA256');
    expect(vault.appels[0]?.equals(formeSignee(ACTE, signees))).toBe(true);
    expect(auditSignature).toBe(`vault:v3:${createHmac('sha256', Buffer.from('cle-de-test-locale')).update(vault.appels[0] as Buffer).digest('base64')}`);
  });

  it('changer l’origine change la forme signée', () => {
    const autre = { ...ACTE, origine: origineDepuisEntetes({ 'x-source-version': 'V1' }, DEFAUT) };
    expect(formeSignee(ACTE, {}).equals(formeSignee(autre, {}))).toBe(false);
  });

  it('Vault indisponible : non bloquant, rien n’est envoyé', async () => {
    const fetchMock = jest.fn();
    const emetteur = new CommAuditEmitter(REGLAGES, vaultFactice(true) as never, { getToken: async () => 'jeton' }, fetchMock as never);
    await expect(emetteur.emettre(ACTE)).resolves.toEqual({ delivered: false, auditKeyId: null, reason: 'AUDIT_SIGNING_UNAVAILABLE' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('OBS refuse ou est injoignable : non bloquant, motif renvoyé', async () => {
    const refus = new CommAuditEmitter(REGLAGES, vaultFactice() as never, { getToken: async () => 'j' }, (async () => new Response('{}', { status: 422 })) as never);
    await expect(refus.emettre(ACTE)).resolves.toMatchObject({ delivered: false, reason: 'HTTP_422' });
    const panne = new CommAuditEmitter(REGLAGES, vaultFactice() as never, { getToken: async () => { throw new Error('kc'); } }, jest.fn() as never);
    await expect(panne.emettre(ACTE)).resolves.toMatchObject({ delivered: false, reason: 'AUDIT_UNAVAILABLE' });
  });

  it('clé d’idempotence stable et instant réel transmis tels quels', async () => {
    const fetchMock = jest.fn(async () => new Response('{}', { status: 200 }));
    const emetteur = new CommAuditEmitter(REGLAGES, vaultFactice() as never, { getToken: async () => 'j' }, fetchMock as never);
    await emetteur.emettre({ ...ACTE, idempotencyKey: 'com01-audit-evt-1234', occurredAt: '2026-12-15T10:00:00.000Z' });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)['idempotency-key']).toBe('com01-audit-evt-1234');
    expect(JSON.parse(String(init.body)).occurredAt).toBe('2026-12-15T10:00:00.000Z');
    await expect(emetteur.emettre({ ...ACTE, idempotencyKey: 'x y' })).resolves.toMatchObject({ reason: 'IDEMPOTENCY_KEY_INVALIDE' });
    await expect(emetteur.emettre({ ...ACTE, occurredAt: 'hier' })).resolves.toMatchObject({ reason: 'OCCURRED_AT_INVALIDE' });
  });

  it('code d’action invalide : refusé sans appel à Vault', async () => {
    const vault = vaultFactice();
    const emetteur = new CommAuditEmitter(REGLAGES, vault as never, { getToken: async () => 'j' }, jest.fn() as never);
    await expect(emetteur.emettre({ ...ACTE, actionCode: 'DROP TABLE' })).resolves.toMatchObject({ delivered: false, reason: 'ACTION_CODE_INVALIDE' });
    expect(vault.transitHmac).not.toHaveBeenCalled();
  });
});

describe('secrets Vault KV v2', () => {
  const documentKv = { DATABASE_URL: 'postgresql://a', OFFLINE_SYNC_DATABASE_URL: 'postgresql://b', INCONNU: 'x', SUPABASE_ANON_KEY: '' };
  const vault = { readKvV2: jest.fn(async () => documentKv) };

  it('lit seulement les noms admis', async () => {
    await expect(lireSecretsCom(vault, 'agrikonnect/test/core-com-01/runtime')).resolves.toEqual({ DATABASE_URL: 'postgresql://a', OFFLINE_SYNC_DATABASE_URL: 'postgresql://b' });
    expect(SECRETS_COM_ADMIS).toContain('DATABASE_URL');
  });

  it('applique sans écraser par défaut ; le rapport ne contient que des noms', async () => {
    const cible: Record<string, string | undefined> = { DATABASE_URL: 'deja-la' };
    const rapport = await appliquerSecretsCom(vault, 'p/x', { cible });
    expect(cible).toEqual({ DATABASE_URL: 'deja-la', OFFLINE_SYNC_DATABASE_URL: 'postgresql://b' });
    expect(rapport).toEqual({ appliques: ['OFFLINE_SYNC_DATABASE_URL'], conserves: ['DATABASE_URL'], ignores: ['INCONNU', 'SUPABASE_ANON_KEY'] });
    expect(JSON.stringify(rapport)).not.toContain('postgresql');
  });

  it('écrase quand Vault est la source unique', async () => {
    const cible: Record<string, string | undefined> = { DATABASE_URL: 'deja-la' };
    await appliquerSecretsCom(vault, 'p/x', { cible, ecraser: true });
    expect(cible.DATABASE_URL).toBe('postgresql://a');
  });

  it('Vault en panne ou chemin invalide : erreur sans adresse ni valeur', async () => {
    const enPanne = { readKvV2: jest.fn(async () => { throw new Error('connect ECONNREFUSED http://vault-interne:8200'); }) };
    await expect(appliquerSecretsCom(enPanne, 'p/x', { cible: {} })).rejects.toThrow(SecretsComIndisponiblesError);
    await expect(appliquerSecretsCom(enPanne, 'p/x', { cible: {} })).rejects.not.toThrow(/vault-interne/);
    await expect(lireSecretsCom(vault, '../etc/passwd')).rejects.toThrow('Chemin KV v2 invalide.');
  });
});

describe('fabrique sans framework', () => {
  it('refuse une origine d’instance incohérente', () => {
    expect(() => creerLiensCom({
      vault: { address: 'http://v', kvMount: 'secret', requestTimeoutMs: 1000 },
      audit: REGLAGES, origine: { sourceBloc: 'BLOC2', sourceVersion: 'V1' }
    })).toThrow();
  });
});
