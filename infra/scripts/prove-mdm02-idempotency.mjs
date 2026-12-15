#!/usr/bin/env node
/**
 * CORE-MDM-02 — preuve d'idempotence REST en concurrence (MDM-02-D09, contrat
 * `components/headers/Idempotency-Replayed`).
 *
 * Exigences vérifiées :
 *   1. rejeu séquentiel d'un POST  → 1re réponse `Idempotency-Replayed: false`,
 *      2e réponse même `id` + `Idempotency-Replayed: true` ;
 *   2. deux POST STRICTEMENT SIMULTANÉS sur une même `Idempotency-Key` →
 *      jamais de 5xx, une seule ligne métier, un seul `id` renvoyé ;
 *   3. une seule ligne d'Outbox pour l'agrégat créé (pas de double émission).
 *
 * Usage : node infra/scripts/prove-mdm02-idempotency.mjs
 * Prérequis : service sur :13003, Keycloak :18080, secrets m2m présents.
 */
import { readFile } from 'node:fs/promises';
import { request } from 'node:http';

const BASE = process.env.MDM02_BASE_URL ?? 'http://127.0.0.1:13003';
const KC = process.env.KC_BASE_URL ?? 'http://127.0.0.1:18080';
const REALM = process.env.KC_REALM ?? 'agrikonnect-test';
const SECRETS = '/tmp/agrikonnect-core-mesh-test/secrets/mdm-02-m2m-clients.json';

function call(method, path, { token, body, key } = {}) {
  return new Promise((resolve, reject) => {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (key) headers['idempotency-key'] = key;
    let payload;
    if (body !== undefined) {
      payload = Buffer.from(JSON.stringify(body));
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(payload.length);
    }
    const url = new URL(path, BASE);
    const req = request({ method, hostname: url.hostname, port: url.port, path: url.pathname + url.search, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = {};
        try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { raw: text }; }
        resolve({ status: res.statusCode, headers: res.headers, body: parsed });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function token(clientId, secret) {
  const form = new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: secret });
  const url = new URL(`${KC}/realms/${REALM}/protocol/openid-connect/token`);
  return new Promise((resolve, reject) => {
    const req = request({
      method: 'POST', hostname: url.hostname, port: url.port, path: url.pathname,
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(form.toString()) }
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')).access_token); }
        catch (e) { reject(new Error(`jeton ${clientId}: ${e.message}`)); }
      });
    });
    req.on('error', reject);
    req.end(form.toString());
  });
}

const assert = (cond, label) => {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${label}`);
  if (!cond) process.exitCode = 1;
  return cond;
};

const secrets = JSON.parse(await readFile(SECRETS, 'utf8'));
const editor = await token('core-mdm-02-editor', secrets['core-mdm-02-editor']);
const reader = await token('core-mdm-02-reader', secrets['core-mdm-02-reader']);

const list = await call('GET', '/api/v1/identifier-namespaces?limit=50', { token: reader });
assert(list.status === 200, `GET namespaces → 200 (reçu ${list.status})`);
const items = list.body.items ?? [];
const src = items.find((i) => i.identifierType === 'EXTERNAL_CODE');
const tgt = items.find((i) => i.identifierType === 'UUID');
const stamp = Date.now();
const suffix = String(stamp % 10 ** 12).padStart(12, '0');

// ── 1. rejeu séquentiel ────────────────────────────────────────────────────
const seqBody = {
  sourceNamespaceId: src.id, targetNamespaceId: tgt.id,
  sourceIdentifier: `PROOF-SEQ-${stamp}`,
  targetIdentifier: `018f0f2e-7c1a-7999-8041-${suffix}`,
  mappingMethod: 'MANUAL'
};
const seqKey = `proof-seq-${stamp}`;
const a = await call('POST', '/api/v1/identifier-mappings', { token: editor, body: seqBody, key: seqKey });
const b = await call('POST', '/api/v1/identifier-mappings', { token: editor, body: seqBody, key: seqKey });
assert(a.status === 201, `POST initial → 201 (reçu ${a.status})`);
assert(a.headers['idempotency-replayed'] === 'false', `1re réponse Idempotency-Replayed=false (reçu ${a.headers['idempotency-replayed']})`);
assert(b.headers['idempotency-replayed'] === 'true', `rejeu Idempotency-Replayed=true (reçu ${b.headers['idempotency-replayed']})`);
assert(b.body.id === a.body.id, 'le rejeu renvoie le même id métier');

// ── 2. course : deux POST strictement simultanés, même clé ────────────────
const raceBody = {
  sourceNamespaceId: src.id, targetNamespaceId: tgt.id,
  sourceIdentifier: `PROOF-RACE-${stamp}`,
  targetIdentifier: `018f0f2e-7c1a-7999-8042-${suffix}`,
  mappingMethod: 'MANUAL'
};
const raceKey = `proof-race-${stamp}`;
const started = Date.now();
const [r0, r1] = await Promise.all([
  call('POST', '/api/v1/identifier-mappings', { token: editor, body: raceBody, key: raceKey }),
  call('POST', '/api/v1/identifier-mappings', { token: editor, body: raceBody, key: raceKey })
]);
const codes = [r0.status, r1.status];
console.log(`     course terminée en ${Date.now() - started} ms — codes ${codes.join(' / ')}`);
assert(codes.every((c) => c < 500), `aucune réponse 5xx (reçu ${codes.join(', ')})`);
assert(codes.every((c) => c === 201), 'les deux requêtes aboutissent à 201 (rejeu transparent)');
assert(r0.body.id === r1.body.id, `un seul agrégat créé (ids ${r0.body.id} / ${r1.body.id})`);
const replayedFlags = [r0.headers['idempotency-replayed'], r1.headers['idempotency-replayed']].sort();
assert(JSON.stringify(replayedFlags) === JSON.stringify(['false', 'true']),
  `exactement une réponse marquée rejouée (reçu ${replayedFlags.join(', ')})`);

const created = r0.body.id;

// ── 3. Outbox : une seule émission pour l'agrégat de la course ────────────
if (process.env.MDM02_SKIP_OUTBOX !== '1') {
  const { default: pg } = await import('pg').catch(() => ({ default: null }));
  if (pg) {
    const dsn = process.env.MDM02_DB_URL;
    if (dsn) {
      const client = new pg.Client({ connectionString: dsn });
      await client.connect();
      const { rows } = await client.query(
        `SELECT count(*)::int AS n FROM core_identifier_mapping.technical_outbox_event
          WHERE aggregate_id = $1 AND event_type = 'identifier.mapping.created.v1'`, [created]);
      await client.end();
      assert(rows[0].n === 1, `une seule ligne Outbox IDENTIFIER_MAPPING_CREATED (reçu ${rows[0].n})`);
    } else {
      console.log('SKIP  contrôle Outbox (MDM02_DB_URL absent)');
    }
  } else {
    console.log('SKIP  contrôle Outbox (module pg indisponible)');
  }
}

// Le verdict agrège TOUTES les assertions (y compris le contrôle Outbox).
const failed = process.exitCode === 1;
console.log(failed ? '\nVERDICT : FAIL' : '\nVERDICT : PASS');
