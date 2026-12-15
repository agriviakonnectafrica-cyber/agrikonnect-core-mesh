/**
 * Choix du jeton Vault (RCA 2026-12-15) : la configuration du service fait foi.
 * Un faux Vault HTTP local enregistre le jeton reçu ; aucun Vault réel requis.
 */
import { createServer, type Server } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { VaultClient } from '../../src';

let serveur: Server;
let adresse = '';
const recus: string[] = [];

beforeAll(async () => {
  serveur = createServer((req, res) => {
    recus.push(String(req.headers['x-vault-token'] ?? ''));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: { data: { ok: 'oui' } } }));
  });
  await new Promise<void>((ok) => serveur.listen(0, '127.0.0.1', ok));
  const port = (serveur.address() as { port: number }).port;
  adresse = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((ok) => serveur.close(() => ok()));
});

const fichierJeton = (valeur: string): string => {
  const chemin = join(mkdtempSync(join(tmpdir(), 'jeton-')), 'token');
  writeFileSync(chemin, `${valeur}\n`);
  return chemin;
};

describe('VaultClient — priorité du jeton', () => {
  const sauvegarde = process.env.VAULT_TOKEN;
  afterEach(() => {
    if (sauvegarde === undefined) delete process.env.VAULT_TOKEN;
    else process.env.VAULT_TOKEN = sauvegarde;
  });

  it('le fichier de jeton du service l’emporte sur VAULT_TOKEN', async () => {
    process.env.VAULT_TOKEN = 'jeton-environnement';
    const client = new VaultClient({ address: adresse, tokenFile: fichierJeton('jeton-du-service'), kvMount: 'secret', requestTimeoutMs: 2000 });
    await client.readKvV2('a/b');
    expect(recus.at(-1)).toBe('jeton-du-service');
  });

  it('un jeton explicite l’emporte sur tout', async () => {
    process.env.VAULT_TOKEN = 'jeton-environnement';
    const client = new VaultClient({ address: adresse, token: 'jeton-explicite', tokenFile: fichierJeton('autre'), kvMount: 'secret', requestTimeoutMs: 2000 });
    await client.readKvV2('a/b');
    expect(recus.at(-1)).toBe('jeton-explicite');
  });

  it('VAULT_TOKEN reste le dernier recours sans autre moyen configuré', async () => {
    process.env.VAULT_TOKEN = 'jeton-environnement';
    const client = new VaultClient({ address: adresse, kvMount: 'secret', requestTimeoutMs: 2000 });
    await client.readKvV2('a/b');
    expect(recus.at(-1)).toBe('jeton-environnement');
  });

  it('aucun moyen configuré : refus explicite', async () => {
    delete process.env.VAULT_TOKEN;
    const client = new VaultClient({ address: adresse, kvMount: 'secret', requestTimeoutMs: 2000 });
    await expect(client.readKvV2('a/b')).rejects.toThrow('Aucun moyen d’authentification Vault configuré.');
  });
});
