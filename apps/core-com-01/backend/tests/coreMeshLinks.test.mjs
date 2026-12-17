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
import {
  acteDepuisEvenement,
  codeActionObs,
  oublierRappelLettresMortes,
  RAPPEL_LETTRES_MORTES_MS,
  rejouerLettresMortes,
  relayerAuditVersObs,
} from '../src/shared/relaisAuditObs.js';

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
    commAuditObsRelay: { upsert: async (args) => { upserts.push(args); }, count: async () => 0 },
  };
  const emetteur = {
    emettre: async (acte) => (acte.correlationId === a.id
      ? { delivered: true, auditKeyId: 'vault-transit:com01-audit-integrity:v1', auditRecordId: 'rec-a' }
      : { delivered: false, auditKeyId: null, reason: 'HTTP_503' }),
  };
  const compteRendu = await relayerAuditVersObs({ db, emetteur, origineParDefaut: DEFAUT, maxTentatives: 7 });
  assert.deepEqual(compteRendu, { examines: 2, delivres: 1, echecs: 1, lettresMortes: 0 });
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

/* ── Lettres mortes du relais d'audit (point 2C du fondateur, 2026-12-17) ── */

/** Faux Prisma : lignes de relais en mémoire, mêmes filtres que le relais. */
const fausseBaseRelais = (evenements, relais = new Map()) => {
  const correspond = (ligne, where) =>
    (where.deliveredAt === undefined || (where.deliveredAt === null ? ligne.deliveredAt == null : true))
    && (where.attempts?.gte === undefined || ligne.attempts >= where.attempts.gte)
    && (where.auditEventId?.in === undefined || where.auditEventId.in.includes(ligne.auditEventId));
  return {
    relais,
    commAuditEvent: {
      findMany: async ({ where }) => evenements
        .map((e) => ({ ...e, obsRelay: relais.get(e.id) ? { attempts: relais.get(e.id).attempts } : null }))
        .filter((e) => !e.obsRelay || (relais.get(e.id).deliveredAt == null && e.obsRelay.attempts < where.OR[1].obsRelay.is.attempts.lt)),
    },
    commAuditObsRelay: {
      upsert: async ({ where, create, update }) => {
        const actuelle = relais.get(where.auditEventId);
        if (!actuelle) relais.set(where.auditEventId, { auditEventId: where.auditEventId, deliveredAt: null, lastReason: null, ...create });
        else Object.assign(actuelle, { ...update, attempts: actuelle.attempts + update.attempts.increment });
      },
      count: async ({ where }) => [...relais.values()].filter((l) => correspond(l, where)).length,
      findMany: async ({ where }) => [...relais.values()].filter((l) => correspond(l, where)),
      updateMany: async ({ where, data }) => {
        const cibles = [...relais.values()].filter((l) => correspond(l, where));
        cibles.forEach((l) => Object.assign(l, data));
        return { count: cibles.length };
      },
    },
  };
};

test('LM-1 — lettre morte : jamais supprimée, alerte ERROR sans identifiant, rappel au plus horaire', async () => {
  oublierRappelLettresMortes();
  const a = evenement();
  const db = fausseBaseRelais([a]);
  const journaux = [];
  const journal = { error: (...args) => journaux.push(args) };
  const emetteur = { emettre: async () => ({ delivered: false, auditKeyId: null, reason: 'HTTP_503 / détail libre' }) };
  let horloge = 1_000_000;
  const passer = () => relayerAuditVersObs({ db, emetteur, origineParDefaut: DEFAUT, maxTentatives: 3, journal, maintenant: () => horloge });

  await passer();
  await passer();
  assert.equal(journaux.length, 0, 'aucune alerte avant épuisement');
  const troisieme = await passer();
  assert.equal(troisieme.lettresMortes, 1);
  assert.equal(journaux.length, 1, 'alerte à la nouvelle lettre morte');
  const [message, details] = journaux[0];
  assert.match(message, /lettre morte/);
  assert.deepEqual(details, {
    evenement: 'audit_obs.lettre_morte', nouvelles: 1, total: 1, maxTentatives: 3,
    motifs: ['HTTP_503___d_tail_libre'], procedure: 'scripts/rejouer-audit-obs.mjs',
  });
  assert.equal(JSON.stringify(journaux).includes(a.id), false, 'aucun identifiant d’acte dans le journal');

  // La ligne reste en base, non livrée ; elle n'est plus retentée.
  const ligne = db.relais.get(a.id);
  assert.equal(ligne.deliveredAt, null);
  assert.equal(ligne.attempts, 3);
  const quatrieme = await passer();
  assert.equal(quatrieme.examines, 0, 'plus de tentative après la lettre morte');
  assert.equal(journaux.length, 1, 'pas de rappel avant une heure');
  horloge += RAPPEL_LETTRES_MORTES_MS;
  await passer();
  assert.equal(journaux.length, 2, 'rappel horaire tant qu’il reste une lettre morte');
  assert.equal(journaux[1][1].nouvelles, 0);
  assert.equal(journaux[1][1].total, 1);
});

test('LM-2 — rejeu : simulation par défaut, puis remise à zéro et livraison idempotente', async () => {
  oublierRappelLettresMortes();
  const a = evenement();
  const b = evenement();
  const db = fausseBaseRelais([a, b]);
  db.relais.set(a.id, { auditEventId: a.id, attempts: 10, deliveredAt: null, lastReason: 'HTTP_503' });
  db.relais.set(b.id, { auditEventId: b.id, attempts: 2, deliveredAt: null, lastReason: 'HTTP_503' });

  const simulation = await rejouerLettresMortes({ db });
  assert.deepEqual(simulation, { concernees: 1, rejouees: 0, motifs: { HTTP_503: 1 } });
  assert.equal(db.relais.get(a.id).attempts, 10, 'simulation : rien n’est modifié');

  const reel = await rejouerLettresMortes({ db, simulation: false });
  assert.deepEqual(reel, { concernees: 1, rejouees: 1, motifs: { HTTP_503: 1 } });
  assert.equal(db.relais.get(a.id).attempts, 0);
  assert.equal(db.relais.get(a.id).lastReason, 'HTTP_503', 'dernier motif conservé (historique)');
  assert.equal(db.relais.get(b.id).attempts, 2, 'une ligne encore en attente n’est pas touchée');

  const cles = [];
  const emetteur = { emettre: async (acte) => { cles.push(acte.idempotencyKey); return { delivered: true, auditKeyId: 'k', auditRecordId: 'r' }; } };
  const cr = await relayerAuditVersObs({ db, emetteur, origineParDefaut: DEFAUT });
  assert.equal(cr.delivres, 2);
  assert.ok(cles.includes(`com01-audit-${a.id}`), 'clé d’idempotence stable au rejeu');
  assert.equal(cr.lettresMortes, 0);
});
