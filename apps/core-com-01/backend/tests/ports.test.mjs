/**
 * IdentityContextPort et EventPublisherPort — contrats sans réseau ni base.
 *  - identité HTTP (v1_http / core_mesh) : jeton relayé, réponse V1 traduite,
 *    401 → jeton invalide, 403 → refus, panne → 503, cache par empreinte ;
 *  - accès ouvert de développement refusé hors adaptateur local ;
 *  - événements : convention `domaine.entite.action.vN`, payload sans donnée
 *    personnelle, Outbox dans la transaction, envoi différé après commit,
 *    relais HTTP idempotent, schémas publiés alignés sur le catalogue.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { prisma } from '../src/config/prisma.js';
import {
  contexteDepuisMeV1,
  creerAdaptateurHttp,
  creerAdaptateurLocal,
  definirPortIdentite,
} from '../src/ports/identityPort.js';
import {
  CATALOGUE_EVENEMENTS,
  adaptateurHttp,
  confirmerEvenements,
  construireEnveloppe,
  definirPublieur,
  publierEvenement,
  schemaJson,
} from '../src/ports/eventPublisherPort.js';
import { resoudreUtilisateurDeveloppement } from '../src/middleware/auth.js';
import { withFakePrisma } from './helpers/fakePrisma.mjs';

const ME_V1 = {
  success: true,
  data: {
    user: {
      id: 'u-1', email: 'a@example.test', phone: '+243812345678', firstName: 'Awa', lastName: 'K', locale: 'fr',
      emailVerified: true, phoneVerified: false,
      organizations: [{ id: 'org-1', name: 'Coop', slug: 'coop', type: 'COOPERATIVE', countryCode: 'CD', roles: ['COOP_ADMIN'] }],
    },
  },
};

const reponse = (status, corps = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => corps });

test('Identité HTTP : la réponse /me de V1 devient un contexte ACTIF avec adhésions', () => {
  const ctx = contexteDepuisMeV1(ME_V1);
  assert.equal(ctx.id, 'u-1');
  assert.equal(ctx.status, 'ACTIVE');
  assert.ok(ctx.emailVerifiedAt);
  assert.equal(ctx.phoneVerifiedAt, null);
  assert.deepEqual(ctx.memberships.map((m) => [m.organizationId, m.roles, m.organization.type]), [['org-1', ['COOP_ADMIN'], 'COOPERATIVE']]);
  assert.equal(contexteDepuisMeV1({ data: {} }), null);
});

test('Identité HTTP : jeton relayé à V1 ; 401 → null, 403 → refus, panne → 503 ; cache par empreinte', async () => {
  const appels = [];
  let statut = 200;
  const port = creerAdaptateurHttp({
    nom: 'v1_http', baseUrl: 'https://v1.example.test', chemin: '/api/v1/me', ttlCacheMs: 60_000,
    fetchImpl: async (url, init) => { appels.push([url, init.headers.Authorization]); return reponse(statut, ME_V1); },
  });
  assert.equal(port.accesOuvertPermis, false);
  const resolu = await port.resoudreJeton('jeton-a');
  assert.equal(resolu.profil.id, 'u-1');
  assert.deepEqual(appels[0], ['https://v1.example.test/api/v1/me', 'Bearer jeton-a']);
  await port.resoudreJeton('jeton-a');
  assert.equal(appels.length, 1, 'deuxième résolution servie par le cache');
  // Relecture par identifiant : uniquement avec le jeton de la session, et pour CE compte.
  assert.equal((await port.resoudreUtilisateur('u-1', { jeton: 'jeton-a' })).id, 'u-1');
  assert.equal(await port.resoudreUtilisateur('u-2', { jeton: 'jeton-a' }), null);
  assert.equal(await port.resoudreUtilisateur('u-1'), null, 'aucun annuaire sans jeton');

  statut = 401;
  assert.equal(await port.resoudreJeton('jeton-b'), null);
  statut = 403;
  await assert.rejects(port.resoudreJeton('jeton-c'), (e) => e.status === 403);
  statut = 502;
  await assert.rejects(port.resoudreJeton('jeton-d'), (e) => e.status === 503 && e.code === 'IDENTITY_UNAVAILABLE');
  const enPanne = creerAdaptateurHttp({
    nom: 'core_mesh', baseUrl: 'https://gw.example.test', chemin: '/api/v1/me',
    fetchImpl: async () => { throw new TypeError('fetch failed'); },
  });
  await assert.rejects(enPanne.resoudreJeton('x'), (e) => e.status === 503);
});

test('Identité : l’accès ouvert de développement est refusé hors adaptateur local', async () => {
  definirPortIdentite(creerAdaptateurHttp({ nom: 'v1_http', baseUrl: 'https://v1.example.test', chemin: '/api/v1/me', fetchImpl: async () => reponse(200, ME_V1) }));
  try {
    await assert.rejects(resoudreUtilisateurDeveloppement('11111111-1111-4111-8111-111111111111'), (e) => e.status === 401);
  } finally {
    definirPortIdentite(null);
  }
});

test('Identité locale : jeton vérifié par Supabase Auth, contexte lu dans l’annuaire de communication (aucune table V1)', async () => {
  const contexte = { id: 'u-9', status: 'ACTIVE', emailVerifiedAt: null, phoneVerifiedAt: null, memberships: [] };
  const lus = [];
  const port = creerAdaptateurLocal({
    supabaseClient: {
      auth: {
        getUser: async (j) => (j === 'ok'
          ? { data: { user: { id: 'u-9', email: 'u9@example.test', email_confirmed_at: '2026-01-01T00:00:00Z' } }, error: null }
          : { data: null, error: new Error('x') }),
      },
    },
    annuaire: { lireIdentite: async (id) => { lus.push(id); return id === 'u-9' ? contexte : null; } },
    identitesDev: () => [],
  });
  assert.equal(port.accesOuvertPermis, true);
  const resolu = await port.resoudreJeton('ok');
  assert.equal(resolu.profil.id, 'u-9');
  assert.equal(resolu.source, 'identity_context');
  assert.equal(resolu.profil.email, 'u9@example.test', 'e-mail de Supabase Auth');
  assert.ok(resolu.profil.emailVerifiedAt instanceof Date, 'confirmation Supabase Auth prioritaire');
  assert.deepEqual(lus, ['u-9'], 'contexte lu dans l’annuaire de communication seulement');
  assert.equal(await port.resoudreJeton('ko'), null);
});

test('Identité locale : identité de développement DÉCLARÉE prioritaire sur l’annuaire', async () => {
  const port = creerAdaptateurLocal({
    supabaseClient: { auth: { getUser: async () => ({ data: { user: { id: 'u-dev' } }, error: null }) } },
    annuaire: { lireIdentite: async () => { throw new Error('ne doit pas être lu'); } },
    identitesDev: () => [{ userId: 'u-dev', firstName: 'D', organizations: [{ id: 'o-1', roles: ['FARMER'], permissions: ['calls.start'] }] }],
  });
  const resolu = await port.resoudreJeton('jeton');
  assert.equal(resolu.source, 'dev');
  assert.equal(resolu.profil.memberships[0].organizationId, 'o-1');
  assert.deepEqual(resolu.profil.memberships[0].permissions, ['calls.start']);
  assert.equal(await port.sourceDe('u-dev'), 'dev');
});

test('Événements : convention domaine.entite.action.vN et payload sans donnée personnelle', () => {
  const e = construireEnveloppe({
    type: 'comm.message.sent.v1', resourceId: 'm-1', organizationId: 'org-1', actorId: 'u-1',
    payload: { conversationId: 'c-1', messageId: 'm-1', senderOrganizationId: 'org-1', attachmentCount: 0 },
  });
  assert.equal(e.schema_version, 1);
  assert.equal(e.resource.type, 'message');
  assert.match(e.event_id, /^[0-9a-f-]{36}$/);
  assert.equal(e.correlation_id, e.event_id, 'corrélation par défaut = identifiant de l’événement');
  assert.throws(() => construireEnveloppe({ type: 'messageSent', resourceId: 'x', payload: {} }), /convention/);
  assert.throws(() => construireEnveloppe({
    type: 'comm.message.sent.v1', resourceId: 'm',
    payload: { conversationId: 'c', messageId: 'm', senderOrganizationId: 'o', attachmentCount: 0, body: 'secret' },
  }), /interdit/);
  assert.throws(() => construireEnveloppe({ type: 'comm.call.started.v1', resourceId: 'k', payload: { callId: 'k' } }), /requis/);
});

test('Événements : Outbox écrite dans la transaction ; un échec annule l’opération', async () => {
  const { fake, restore } = await withFakePrisma(prisma, {});
  definirPublieur(null);
  try {
    const env = await publierEvenement({
      type: 'comm.call.ended.v1', resourceId: 'k-1', payload: { callId: 'k-1', status: 'ENDED' },
    }, { db: fake });
    const [ligne] = fake._store.commOutboxEvent;
    assert.equal(fake._store.commOutboxEvent.length, 1, 'Outbox PROPRE de la communication (comm_outbox_events)');
    assert.equal(ligne.id, env.event_id);
    assert.equal(ligne.type, 'comm.call.ended.v1');
    assert.equal(ligne.schemaVersion, 1);
    assert.equal(ligne.aggregateType, 'call');
    assert.equal(ligne.aggregateId, 'k-1');
    assert.deepEqual(ligne.envelope, env, 'enveloppe complète conservée pour le relais CORE-EVT-02');
    const casse = { commOutboxEvent: { create: async () => { throw new Error('base indisponible'); } } };
    await assert.rejects(publierEvenement({
      type: 'comm.call.ended.v1', resourceId: 'k-2', payload: { callId: 'k-2', status: 'ENDED' },
    }, { db: casse }), /base indisponible/);
  } finally {
    restore();
  }
});

test('Événements : hors Outbox, rien n’est envoyé avant le commit, puis envoi idempotent', async () => {
  const envois = [];
  definirPublieur(adaptateurHttp({
    url: 'https://relay.example.test/events', jeton: 'r'.repeat(32), attente: async () => {},
    fetchImpl: async (url, init) => { envois.push(init.headers['Idempotency-Key']); return reponse(envois.length < 2 ? 503 : 202); },
  }));
  try {
    const differe = await publierEvenement({
      type: 'comm.call.ended.v1', resourceId: 'k-3', payload: { callId: 'k-3', status: 'ENDED' },
    }, { db: {} });
    assert.equal(differe.differe, true);
    assert.equal(envois.length, 0, 'aucun envoi pendant la transaction');
    await confirmerEvenements([differe]);
    assert.deepEqual(envois, [differe.event_id, differe.event_id], '503 puis 202, même Idempotency-Key');
  } finally {
    definirPublieur(null);
  }
});

test('Événements : les JSON Schemas publiés correspondent au catalogue', () => {
  for (const type of Object.keys(CATALOGUE_EVENEMENTS)) {
    const schema = schemaJson(type);
    assert.equal(schema.properties.event_type.const, type);
    assert.deepEqual(schema.properties.payload.required, CATALOGUE_EVENEMENTS[type].requis);
  }
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'generate-event-schemas.mjs');
  execFileSync(process.execPath, [script, '--check'], { stdio: 'pipe' });
});

test('URL d’exécution : un schéma ISOLÉ reste en mode session (search_path garanti), le reste passe en mode transaction', async () => {
  const { urlExecutionPrisma } = await import('../src/config/databaseUrl.js');
  const base = 'postgresql://u:p@aws-0-x.pooler.supabase.com:5432/postgres';
  assert.equal(urlExecutionPrisma(`${base}?schema=comm_offline_test`).url, null);
  assert.match(urlExecutionPrisma(base).url, /:6543\/.*pgbouncer=true/);
  assert.match(urlExecutionPrisma(`${base}?schema=public`).url, /:6543\//);
});
