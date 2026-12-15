/**
 * Liens CORE-MESH de COMP-05 côté Express — contrats sans réseau ni base :
 *  - middleware d'origine : inerte sans liens, origine posée, 400 si incohérente ;
 *  - code d'action OBS toujours conforme ;
 *  - acte relayé : clé d'idempotence stable, instant réel, origine déclarée
 *    sinon défaut, charge minimale (jamais old/new value, IP, appareil) ;
 *  - relais : n'envoie que l'attente, compte les échecs, marque les succès ;
 *  - réglages : un fichier incomplet est refusé.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { origineCoreMesh } from '../src/middleware/origineCoreMesh.js';
import { definirLiensCoreMesh, lireReglagesLiens } from '../src/ports/coreMeshLinksPort.js';
import { acteDepuisEvenement, codeActionObs, relayerAuditVersObs } from '../src/shared/relaisAuditObs.js';

const DEFAUT = { sourceBloc: 'BLOC1', sourceVersion: 'V1', declaree: false };

/** Doublure du paquet : même contrat que origineDepuisEntetes (refus codé). */
const paquetFactice = {
  origineDepuisEntetes: (entetes, defaut) => {
    const v = entetes['x-source-version'];
    if (!v) return defaut;
    if (v === 'V3' && entetes['x-source-bloc'] === 'BLOC1') {
      throw Object.assign(new Error('V3 n’appartient pas à BLOC1'), { code: 'SOURCE_INCOHERENTE' });
    }
    return { sourceBloc: 'BLOC2', sourceVersion: v, declaree: true };
  },
};

const appeler = (req) => new Promise((resolve) => origineCoreMesh(req, {}, (err) => resolve(err ?? null)));

test('origine : inerte sans liens chargés', async () => {
  definirLiensCoreMesh(null);
  const req = { headers: { 'x-source-version': 'V3' } };
  assert.equal(await appeler(req), null);
  assert.equal(req.coreMeshOrigine, undefined);
});

test('origine : posée sur la requête, défaut sans en-tête, 400 si incohérente', async () => {
  definirLiensCoreMesh({ paquet: paquetFactice, liens: { origineParDefaut: DEFAUT }, reglages: {} });
  try {
    const declaree = { headers: { 'x-source-version': 'V4' } };
    assert.equal(await appeler(declaree), null);
    assert.deepEqual(declaree.coreMeshOrigine, { sourceBloc: 'BLOC2', sourceVersion: 'V4', declaree: true });

    const sans = { headers: {} };
    await appeler(sans);
    assert.deepEqual(sans.coreMeshOrigine, DEFAUT);

    const erreur = await appeler({ headers: { 'x-source-bloc': 'BLOC1', 'x-source-version': 'V3' } });
    assert.equal(erreur.status, 400);
    assert.equal(erreur.code, 'SOURCE_INCOHERENTE');
  } finally {
    definirLiensCoreMesh(null);
  }
});

test('code d’action OBS : toujours conforme au motif attendu', () => {
  const motif = /^[a-z][a-z0-9_.]{2,79}$/;
  for (const action of ['call.create', 'Push.Device.Register', 'x', '', '9-lives!', 'a'.repeat(200)]) {
    assert.match(codeActionObs(action), motif, action);
  }
  assert.equal(codeActionObs('conversation.member.add'), 'conversation.member.add');
});

const evenement = (surcharges = {}) => ({
  id: randomUUID(), action: 'conversation.create', resource: 'conversation', resourceId: 'conv-1',
  actorId: randomUUID(), actingFor: randomUUID(), ip: '10.0.0.1', device: 'Mozilla',
  oldValue: { secret: 'ancien' }, newValue: { body: 'contenu' }, createdAt: new Date('2026-12-15T09:00:00Z'),
  sourceBloc: null, sourceVersion: null, ...surcharges,
});

test('acte relayé : idempotence stable, instant réel, charge minimale', () => {
  const ev = evenement();
  const acte = acteDepuisEvenement(ev, DEFAUT);
  assert.equal(acte.idempotencyKey, `com01-audit-${ev.id}`);
  assert.equal(acte.occurredAt, '2026-12-15T09:00:00.000Z');
  assert.equal(acte.correlationId, ev.id);
  assert.deepEqual(acte.origine, DEFAUT);
  assert.deepEqual(acte.data, { auditEventId: ev.id, organizationId: ev.actingFor });
  const texte = JSON.stringify(acte);
  for (const interdit of ['ancien', 'contenu', '10.0.0.1', 'Mozilla']) assert.equal(texte.includes(interdit), false, interdit);
});

test('acte relayé : origine déclarée reprise ; espace non UUID non transmis', () => {
  const acte = acteDepuisEvenement(evenement({ sourceBloc: 'BLOC3', sourceVersion: 'V9', actingFor: 'perso-x' }), DEFAUT);
  assert.deepEqual(acte.origine, { sourceBloc: 'BLOC3', sourceVersion: 'V9', declaree: true });
  assert.equal('organizationId' in acte.data, false);
});

test('relais : succès marqués, échecs comptés, filtre d’attente transmis', async () => {
  const a = evenement();
  const b = evenement();
  const upserts = [];
  let filtre = null;
  const db = {
    commAuditEvent: { findMany: async (args) => { filtre = args; return [a, b]; } },
    commAuditObsRelay: { upsert: async (args) => { upserts.push(args); } },
  };
  const emetteur = {
    emettre: async (acte) => (acte.correlationId === a.id
      ? { delivered: true, auditKeyId: 'vault-transit:com01-audit-integrity:v1', auditRecordId: 'rec-a' }
      : { delivered: false, auditKeyId: null, reason: 'HTTP_503' }),
  };
  const compteRendu = await relayerAuditVersObs({ db, emetteur, origineParDefaut: DEFAUT, maxTentatives: 7 });
  assert.deepEqual(compteRendu, { examines: 2, delivres: 1, echecs: 1 });
  assert.deepEqual(filtre.where.OR[1], { obsRelay: { is: { deliveredAt: null, attempts: { lt: 7 } } } });
  assert.equal(upserts[0].create.obsAuditRecordId, 'rec-a');
  assert.ok(upserts[0].create.deliveredAt instanceof Date);
  assert.deepEqual(upserts[1].update, { attempts: { increment: 1 }, lastReason: 'HTTP_503' });
});

test('réglages des liens : fichier incomplet refusé', () => {
  const dossier = mkdtempSync(path.join(tmpdir(), 'liens-'));
  const fichier = path.join(dossier, 'runtime.json');
  writeFileSync(fichier, JSON.stringify({ vault: {}, audit: {} }));
  assert.throws(() => lireReglagesLiens(fichier), /origine/);
});
