/**
 * Statuts éphémères 24 h, profil de communication et heures de silence —
 * règles pures (sans base ni réseau). Les parcours complets sur PostgreSQL
 * réel sont dans tests/db/communication.db.test.mjs.
 */
import './helpers/pinTestEnv.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const {
  DUREE_STATUT_MS, POLICES, TYPES_MEDIA_STATUT, expirationDe, estExpire, peutVoir, validerContenu,
} = await import('../src/modules/status/status.service.js');
const { fenetreUtilisateur, enSilenceUtilisateur } = await import('../src/shared/silenceUtilisateur.js');
const { derniereVueVisible } = await import('../src/realtime/index.js');
const { estLectureEnPost } = await import('../src/routes/index.js');
const { publierBilanPush } = await import('../src/integrations/push.js');
const { definirPublieur, ecartsPayload } = await import('../src/ports/eventPublisherPort.js');

const ORG = 'org_auteur_0000001';
const cle = (org = ORG, ext = 'jpg') => `${org}/media/2026-12/0b5e6f1a-1c2d-4e3f-8a9b-0c1d2e3f4a5b.${ext}`;
const maintenant = new Date('2026-12-09T12:00:00.000Z');
const statut = (extra = {}) => ({
  id: 's1', userId: 'auteur', organizationId: ORG, privacy: 'ALL_CONTACTS', audienceOrgIds: [],
  createdAt: new Date(maintenant.getTime() - 3600_000), expiresAt: new Date(maintenant.getTime() + 3600_000), ...extra,
});
const lecteur = (extra = {}) => ({ userId: 'lecteur', organizationId: 'org_lecteur', contacts: new Set([ORG]), bloques: new Set(), maintenant, ...extra });

test('Statut : expiresAt = createdAt + 24 h exactement', () => {
  const cree = new Date('2026-12-09T08:15:30.123Z');
  assert.equal(expirationDe(cree).getTime() - cree.getTime(), 24 * 3600 * 1000);
  assert.equal(DUREE_STATUT_MS, 86_400_000);
});

test('Statut : expiré à l’instant exact d’expiration, jamais servi ensuite', () => {
  assert.equal(estExpire({ expiresAt: maintenant }, maintenant), true);
  assert.equal(estExpire({ expiresAt: new Date(maintenant.getTime() + 1) }, maintenant), false);
  assert.equal(peutVoir(statut({ expiresAt: maintenant }), lecteur()), false);
  assert.equal(peutVoir(statut({ userId: 'lecteur', expiresAt: maintenant }), lecteur()), false, 'même l’auteur ne voit plus un statut expiré');
});

test('Audience ALL_CONTACTS : contacts de conversation et même organisation seulement', () => {
  assert.equal(peutVoir(statut(), lecteur()), true);
  assert.equal(peutVoir(statut(), lecteur({ contacts: new Set() })), false);
  assert.equal(peutVoir(statut(), lecteur({ contacts: new Set(), organizationId: ORG })), true);
});

test('Audience SELECTED : seules les organisations choisies', () => {
  assert.equal(peutVoir(statut({ privacy: 'SELECTED', audienceOrgIds: ['org_lecteur'] }), lecteur()), true);
  assert.equal(peutVoir(statut({ privacy: 'SELECTED', audienceOrgIds: ['org_autre'] }), lecteur()), false, 'un contact non choisi ne voit pas');
});

test('Blocage (P-02) : aucune visibilité, dans les deux sens', () => {
  assert.equal(peutVoir(statut(), lecteur({ bloques: new Set(['auteur']) })), false);
});

test('Contenu TEXT : texte requis, couleur #RRGGBB, police connue, aucun média', () => {
  const ok = validerContenu({ kind: 'TEXT', text: '  Au champ  ', backgroundColor: '#2D6A4F', font: 'SERIF' }, ORG);
  assert.deepEqual([ok.text, ok.backgroundColor, ok.font], ['Au champ', '#2D6A4F', 'SERIF']);
  assert.equal(validerContenu({ kind: 'TEXT', text: 'x' }, ORG).font, 'SANS');
  for (const [entree, champ] of [
    [{ kind: 'TEXT', text: '   ' }, 'text'],
    [{ kind: 'TEXT', text: 'x', backgroundColor: 'red' }, 'backgroundColor'],
    [{ kind: 'TEXT', text: 'x', font: 'COMIC' }, 'font'],
    [{ kind: 'TEXT', text: 'x', mediaKey: cle() }, 'mediaKey'],
  ]) {
    assert.throws(() => validerContenu(entree, ORG), (e) => e.status === 422 && e.errors?.[0]?.field === champ);
  }
  assert.deepEqual(POLICES, ['SANS', 'SERIF', 'MONO', 'MANUSCRITE']);
});

test('Contenu IMAGE / AUDIO : clé serveur de l’organisation, type cohérent, note vocale ≤ 60 s', () => {
  const img = validerContenu({ kind: 'IMAGE', mediaKey: cle(), mediaMimeType: 'image/jpeg', caption: ' Récolte ' }, ORG);
  assert.equal(img.caption, 'Récolte');
  const audio = validerContenu({ kind: 'AUDIO', mediaKey: cle(ORG, 'm4a'), mediaMimeType: 'audio/mp4', durationMs: 15000 }, ORG);
  assert.equal(audio.durationMs, 15000);
  const refus = (entree, champ) => assert.throws(() => validerContenu(entree, ORG), (e) => e.status === 422 && e.errors?.[0]?.field === champ);
  refus({ kind: 'IMAGE', mediaKey: cle('org_etrangere_00001'), mediaMimeType: 'image/jpeg' }, 'mediaKey');
  refus({ kind: 'IMAGE', mediaKey: `${ORG}/documents/2026-12/0b5e6f1a-1c2d-4e3f-8a9b-0c1d2e3f4a5b.pdf`, mediaMimeType: 'image/jpeg' }, 'mediaKey');
  refus({ kind: 'IMAGE', mediaKey: cle(), mediaMimeType: 'audio/mp4' }, 'mediaMimeType');
  refus({ kind: 'AUDIO', mediaKey: cle(ORG, 'm4a'), mediaMimeType: 'audio/mp4', durationMs: 61000 }, 'durationMs');
  refus({ kind: 'VIDEO', mediaKey: cle() }, 'kind');
});

test('Médias de statut : images et audio uniquement — aucune vidéo, aucun document', () => {
  for (const mime of Object.keys(TYPES_MEDIA_STATUT)) assert.match(mime, /^(image|audio)\//);
  assert.equal(Object.keys(TYPES_MEDIA_STATUT).some((m) => m.startsWith('video/')), false);
});

test('Heures de silence personnelles : désactivées par défaut, fenêtre qui traverse minuit', async () => {
  assert.equal(fenetreUtilisateur(null), null);
  assert.equal(fenetreUtilisateur({ quietHoursEnabled: false }), null);
  const f = fenetreUtilisateur({ quietHoursEnabled: true, quietHoursStart: '22:00', quietHoursEnd: '06:00', timezone: 'Africa/Kinshasa' });
  assert.deepEqual(f, { debut: '22:00', fin: '06:00', fuseau: 'Africa/Kinshasa' });
  const db = (profil) => ({ commProfile: { findUnique: async () => profil } });
  const profil = { quietHoursEnabled: true, quietHoursStart: '22:00', quietHoursEnd: '06:00', timezone: 'Africa/Kinshasa' };
  // Kinshasa = UTC+1 : 23:30 UTC → 00:30 locale (silence) ; 12:00 UTC → 13:00 (pas de silence).
  assert.equal(await enSilenceUtilisateur('u', new Date('2026-12-09T23:30:00Z'), db(profil)), true);
  assert.equal(await enSilenceUtilisateur('u', new Date('2026-12-09T12:00:00Z'), db(profil)), false);
  assert.equal(await enSilenceUtilisateur('u', new Date(), { commProfile: { findUnique: async () => { throw new Error('table absente'); } } }), false,
    'profil illisible : rien n’est coupé');
});

test('« Vu à » : NOBODY masque, avec réciprocité', () => {
  assert.equal(derniereVueVisible({}), true);
  assert.equal(derniereVueVisible({ visibiliteCible: 'EVERYONE' }), true);
  assert.equal(derniereVueVisible({ visibiliteCible: 'NOBODY' }), false);
  assert.equal(derniereVueVisible({ visibiliteLecteur: 'NOBODY' }), false);
});

test('Garde « compte vérifié » : la vue d’un statut est une lecture, la publication non', () => {
  assert.equal(estLectureEnPost('/api/v1/statuses', '/0b5e6f1a-1c2d-4e3f-8a9b-0c1d2e3f4a5b/view'), true);
  assert.equal(estLectureEnPost('/api/v1/statuses', '/'), false);
  assert.equal(estLectureEnPost('/api/v1/messaging', '/sync'), true);
  assert.equal(estLectureEnPost('/api/v1/comm-profile', '/'), false);
});

test('comm.push.dispatched.v1 : bilan sans jeton ni texte, conforme au catalogue', async () => {
  const publies = [];
  definirPublieur({ nom: 'memoire', publier: async (e) => { publies.push(e); } });
  try {
    await publierBilanPush('3f0c2a8e-1111-4222-8333-944455556666', { genre: 'NOTIFICATION', type: 'message.new', titre: 'secret', corps: 'secret' },
      { sent: 1, failed: 1, revoked: 0, skipped: 0 }, 2);
  } finally {
    definirPublieur(null);
  }
  assert.equal(publies.length, 1);
  const [e] = publies;
  assert.equal(e.event_type, 'comm.push.dispatched.v1');
  assert.deepEqual(ecartsPayload(e.event_type, e.payload), []);
  assert.equal(JSON.stringify(e).includes('secret'), false);
  assert.equal(e.payload.devicesTargeted, 2);
});

test('comm.status.published.v1 : refuse le texte ou la légende dans le payload', () => {
  const base = { statusId: 'x', authorOrganizationId: ORG, kind: 'TEXT', privacy: 'ALL_CONTACTS', expiresAt: maintenant.toISOString() };
  assert.deepEqual(ecartsPayload('comm.status.published.v1', base), []);
  assert.ok(ecartsPayload('comm.status.published.v1', { ...base, text: 'Bonjour' }).length > 0);
  assert.ok(ecartsPayload('comm.status.published.v1', { ...base, caption: 'x' }).length > 0);
});
