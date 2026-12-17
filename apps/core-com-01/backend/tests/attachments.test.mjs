/**
 * Pièces jointes de messagerie — `POST /messaging/attachments/upload-url`.
 *
 * RCA : Web (Messages.tsx) et Mobile (OfflineSyncEngine) appelaient
 * `/media/upload-url` puis `/media/:id/confirm`, routes du module Médias V1
 * non montées ici : toute pièce jointe échouait en 404. Le service
 * `preparerTeleversementPiece` contrôle le type MIME et la taille AVANT de
 * demander au stockage une URL signée.
 *
 * Aucun appel réseau : `SUPABASE_URL` pointe sur la boucle locale et le client
 * de stockage est remplacé par un double.
 */
process.env.SUPABASE_URL = 'http://127.0.0.1:9';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'cle-service-de-test';
await import('./helpers/pinTestEnv.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';

const { supabaseAdmin } = await import('../src/config/supabase.js');
const { preparerTeleversementPiece, TYPES_PIECES_JOINTES, TAILLE_MAX_PIECE_JOINTE } = await import('../src/modules/messaging/messaging.service.js');

const req = { tenant: { organizationId: 'org_pj_1' }, user: { id: '55555555-5555-4555-8555-555555555555' } };

const demandes = [];
Object.defineProperty(supabaseAdmin, 'storage', {
  configurable: true,
  value: {
    from: (bucket) => ({
      createSignedUploadUrl: async (cle) => {
        demandes.push({ bucket, cle });
        return { data: { signedUrl: `https://stockage.test.invalid/${bucket}/${cle}?token=x` }, error: null };
      },
    }),
  },
});

/** `ApiError.badRequest` : 422 VALIDATION_ERROR (contrat d’erreur du serveur). */
const statut = (e) => e.status;

test('Pièces jointes : vidéo, WAV, Word, ZIP refusés (application audio uniquement)', async () => {
  for (const mimeType of ['video/mp4', 'audio/wav', 'application/msword', 'application/zip', 'image/svg+xml', '']) {
    await assert.rejects(preparerTeleversementPiece({ mimeType, sizeBytes: 1000 }, req), (e) => statut(e) === 422 && e.errors?.[0]?.field === 'mimeType', mimeType);
  }
  assert.equal(demandes.length, 0, 'aucune URL demandée pour un type refusé');
  assert.equal(TYPES_PIECES_JOINTES['video/mp4'], undefined);
});

test('Pièces jointes : taille nulle, négative, non entière ou > 10 Mo refusée', async () => {
  for (const sizeBytes of [0, -1, 1.5, TAILLE_MAX_PIECE_JOINTE + 1, '100']) {
    await assert.rejects(preparerTeleversementPiece({ mimeType: 'image/jpeg', sizeBytes }, req), (e) => statut(e) === 422 && e.errors?.[0]?.field === 'sizeBytes', String(sizeBytes));
  }
  assert.equal(demandes.length, 0);
});

test('Pièces jointes : type accepté ⇒ clé de stockage de l’organisation + URL signée', async () => {
  const note = await preparerTeleversementPiece({ mimeType: 'audio/webm', sizeBytes: 42_000 }, req);
  assert.match(note.media.storageKey, /org_pj_1/);
  assert.match(note.media.storageKey, /\.webm$/);
  assert.equal(note.media.id, note.media.storageKey, 'l’id EST la clé (aucune étape /confirm)');
  assert.match(note.uploadUrl, /^https:\/\/stockage\.test\.invalid\//);

  const pdf = await preparerTeleversementPiece({ mimeType: 'application/pdf', sizeBytes: TAILLE_MAX_PIECE_JOINTE }, req);
  assert.match(pdf.media.storageKey, /\.pdf$/);
  assert.notEqual(pdf.media.storageKey, note.media.storageKey, 'clés uniques');
  assert.equal(demandes.length, 2);
});

/* ───── Phase 3 — audit sécurité : appartenance des clés (envoi et lecture) ───── */

const { assertAttachments, signerPiecesJointes } = await import('../src/modules/messaging/messaging.service.js');
const { nouvelleCleStockage } = await import('../src/shared/storageKeys.js');

test('PJ-4 — envoi : clé d’une AUTRE organisation, URL externe, traversée ou forme libre refusées (422)', () => {
  const mienne = nouvelleCleStockage('org_pj_1', 'media', 'jpg');
  const autre = nouvelleCleStockage('org_pj_2', 'media', 'jpg');
  assert.deepEqual(assertAttachments([mienne], 'org_pj_1'), [mienne]);
  const cas = [
    [autre, 'foreign_storage_key'],
    ['https://pirate.example/x.jpg', 'external_url_refused'],
    ['../org_pj_2/media/2026-12/x.jpg', 'invalid_storage_key'],
    [`${mienne}/../../org_pj_2`, 'invalid_storage_key'],
    ['org_pj_1/media/libre.jpg', 'invalid_storage_key'],
  ];
  for (const [cle, code] of cas) {
    assert.throws(() => assertAttachments([cle], 'org_pj_1'), (e) => e.status === 422 && e.errors?.[0]?.code === code, code);
  }
  assert.throws(() => assertAttachments('pas-une-liste', 'org_pj_1'), (e) => e.status === 422);
});

test('PJ-5 — lecture : seules les clés de l’organisation EXPÉDITRICE participante sont signées', async () => {
  const signees = [];
  Object.defineProperty(supabaseAdmin, 'storage', {
    configurable: true,
    value: {
      from: (bucket) => ({
        createSignedUrls: async (cles, ttl) => {
          signees.push({ bucket, cles: [...cles], ttl });
          return { data: cles.map((p) => ({ path: p, signedUrl: `https://stockage.test.invalid/${p}?token=x` })), error: null };
        },
      }),
    },
  });
  const a = nouvelleCleStockage('org_pj_1', 'media', 'jpg');
  const etrangere = nouvelleCleStockage('org_pj_2', 'media', 'jpg');
  const horsConversation = nouvelleCleStockage('org_pj_9', 'documents', 'pdf');
  const messages = [
    { id: 'm1', senderOrgId: 'org_pj_1', attachments: [a, etrangere, 'https://pirate.example/x.jpg'] },
    { id: 'm2', senderOrgId: 'org_pj_9', attachments: [horsConversation] },
  ];
  const resultat = await signerPiecesJointes(messages, ['org_pj_1', 'org_pj_2']);
  assert.deepEqual(resultat[0].attachmentUrls.map((u) => (u ? 'signée' : null)), ['signée', null, null]);
  assert.deepEqual(resultat[1].attachmentUrls, [null], 'expéditeur non participant : rien de signé');
  assert.deepEqual(signees.flatMap((s) => s.cles), [a], 'une seule clé envoyée au stockage');
  assert.ok(signees.every((s) => Number.isInteger(s.ttl) && s.ttl > 0 && s.ttl <= 3600), 'URL signée à durée courte');
});
