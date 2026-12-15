/**
 * Intégration RÉELLE des liens COMP-05 sur le banc CORE-MESH (aucun mock) :
 * Vault KV v2 + Transit (:18200), Keycloak (:18080), CORE-OBS-01 (:13001),
 * PostgreSQL 17 (:55433). Prérequis : `provision_com_01_test_services.py`
 * (fichier `runtime-core-com-01.json`). Absent = échec explicite, jamais un
 * « skip » silencieux.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

import { appliquerSecretsCom, creerLiensCom, origineDepuisEntetes, uuidV7Com } from './outils';

const TEST_ROOT = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';
const RUNTIME = join(TEST_ROOT, 'runtime-core-com-01.json');
const ROOT_TOKEN_FILE = join(TEST_ROOT, 'secrets/vault-root.token');
const PG_ADMIN = { host: '127.0.0.1', port: 55433, user: 'postgres' };

if (!existsSync(RUNTIME)) {
  throw new Error(`${RUNTIME} absent : lancer infra/scripts/provision_com_01_test_services.py sur le banc.`);
}
const reglages = JSON.parse(readFileSync(RUNTIME, 'utf8'));
const liens = creerLiensCom({ vault: reglages.vault, audit: reglages.audit, origine: reglages.origine });

/** Vérification Transit avec le jeton racine du banc (le service, lui, ne peut pas). */
async function verifierSignature(entree: Buffer, signature: string): Promise<boolean> {
  const racine = readFileSync(ROOT_TOKEN_FILE, 'utf8').trim();
  const reponse = await fetch(`${reglages.vault.address}/v1/transit/verify/com01-audit-integrity`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Vault-Token': racine },
    body: JSON.stringify({ input: entree.toString('base64'), hmac: signature, algorithm: 'sha2-256' })
  });
  const corps = (await reponse.json()) as { data?: { valid?: boolean } };
  return corps.data?.valid === true;
}

describe('COMP-05 → COMP-01 : audit signé réel', () => {
  it.each([
    ['BLOC1', 'V1'], ['BLOC2', 'V4'], ['BLOC3', 'V10']
  ])('acte reçu et chaîné par OBS, origine %s/%s portée et signée', async (bloc, version) => {
    const origine = origineDepuisEntetes({ 'x-source-bloc': bloc, 'x-source-version': version }, liens.origineParDefaut);
    const correlationId = uuidV7Com();
    const resultat = await liens.audit.emettre({
      actionCode: 'message.created', resourceType: 'COMM_MESSAGE', resourceReference: `msg-${correlationId}`,
      correlationId, actorReference: 'user-integration', origine,
      data: { conversationId: 'conv-integration', body: 'contenu qui ne doit pas partir', attachmentCount: 0 }
    });
    expect(resultat.delivered).toBe(true);
    expect(resultat.auditKeyId).toMatch(/^vault-transit:com01-audit-integrity:v\d+$/);
    expect(resultat.auditRecordId).toBeDefined();

    // Lecture directe en base OBS : l'acte existe, dans SA partition de chaîne.
    const pg = new Client({ ...PG_ADMIN, database: 'AGRIKONNECT_DB_OBS' });
    await pg.connect();
    try {
      const { rows } = await pg.query(
        `SELECT source_service_code, chain_partition, chain_sequence, integrity_hash, event_data
           FROM core_audit_event.audit_record WHERE id = $1`, [resultat.auditRecordId]);
      expect(rows).toHaveLength(1);
      const ligne = rows[0];
      expect(ligne.source_service_code).toBe('CORE-COM-01');
      expect(ligne.chain_partition).toBe('CORE-COM-01');
      expect(Number(ligne.chain_sequence)).toBeGreaterThan(0);
      expect(ligne.integrity_hash).toBeTruthy();
      expect(ligne.event_data).toMatchObject({ sourceBloc: bloc, sourceVersion: version, sourceDeclared: true });
      expect(JSON.stringify(ligne.event_data)).not.toContain('contenu qui ne doit pas partir');

      // La signature de COMP-05 se vérifie dans Vault sur la forme canonique.
      const { formeSignee } = await import('../../src/audit');
      const { auditSignature, auditSignatureAlgorithm, auditKeyId, ...signees } = ligne.event_data;
      expect(auditSignatureAlgorithm).toBe('HMAC-SHA256');
      expect(auditKeyId).toBe(resultat.auditKeyId);
      const acte = { actionCode: 'message.created', resourceType: 'COMM_MESSAGE', resourceReference: `msg-${correlationId}`, correlationId, actorReference: 'user-integration', origine };
      expect(await verifierSignature(formeSignee(acte, signees), auditSignature)).toBe(true);
      // Falsifier l'origine casse la signature.
      const falsifie = { ...acte, origine: { ...origine, sourceVersion: version === 'V1' ? 'V2' : 'V1' } as never };
      expect(await verifierSignature(formeSignee(falsifie, signees), auditSignature)).toBe(false);
    } finally {
      await pg.end();
    }
  });

  it('le jeton du service ne peut pas signer avec la clé d’un autre service', async () => {
    await expect(liens.vault.transitHmac('pay01-audit-integrity', Buffer.from('x'))).rejects.toThrow();
  });
});

describe('COMP-05 → Vault KV v2 : secrets d’exécution réels', () => {
  it('charge les URL des deux schémas DB_02 et chaque rôle reste dans son schéma', async () => {
    const cible: Record<string, string | undefined> = {};
    const rapport = await appliquerSecretsCom(liens.vault, reglages.secretsPath, { cible });
    expect([...rapport.appliques].sort()).toEqual(['DATABASE_URL', 'OFFLINE_SYNC_DATABASE_URL']);
    expect(JSON.stringify(rapport)).not.toContain('postgresql');

    const comm = new Client({ connectionString: String(cible.DATABASE_URL).replace(/\?.*$/, '') });
    await comm.connect();
    try {
      const { rows } = await comm.query('SELECT current_user AS u, current_database() AS d');
      expect(rows[0]).toEqual({ u: 'core_communication_runtime', d: 'AGRIKONNECT_DB_02' });
      await expect(comm.query('SELECT 1 FROM core_offline_sync.sync_operation_receipt LIMIT 1')).rejects.toThrow(/permission denied/);
    } finally {
      await comm.end();
    }
    const synchro = new Client({ connectionString: String(cible.OFFLINE_SYNC_DATABASE_URL).replace(/\?.*$/, '') });
    await synchro.connect();
    try {
      const { rows } = await synchro.query('SELECT current_user AS u');
      expect(rows[0].u).toBe('core_offline_sync_runtime');
      await expect(synchro.query('SELECT 1 FROM core_communication.messages LIMIT 1')).rejects.toThrow(/permission denied/);
    } finally {
      await synchro.end();
    }
  });

  it('le jeton du service ne lit pas les secrets d’un autre service', async () => {
    await expect(appliquerSecretsCom(liens.vault, 'agrikonnect/test/core-pay-01/runtime-db', { cible: {} })).rejects.toThrow('Lecture KV v2 impossible');
  });
});
