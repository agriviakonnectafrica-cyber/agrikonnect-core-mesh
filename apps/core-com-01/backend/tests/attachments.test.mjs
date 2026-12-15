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
