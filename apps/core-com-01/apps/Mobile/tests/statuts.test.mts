import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  avecStatutsEnAttente,
  contactsDepuisConversations,
  dureeAffichage,
  erreurBrouillon,
  estExpire,
  filtrerExpires,
  indexDepart,
  marquerVuLocalement,
  progression,
  refusDefinitif,
  tempsRestant,
  type ListeStatuts,
  type Statut,
} from '../src/features/status/logiqueStatuts.ts';
import { brouillonDepuisProfil, differencesProfil, heureValide, type ProfilServeur } from '../src/features/commProfile/logiqueProfil.ts';

const T0 = Date.parse('2026-12-09T12:00:00Z');
const st = (id: string, o: Partial<Statut> = {}): Statut => ({
  id, userId: 'u', organizationId: 'o', kind: 'TEXT', text: id, backgroundColor: '#1B4332', font: 'SANS', mediaMimeType: null, mediaUrl: null,
  durationMs: null, caption: null, privacy: 'ALL_CONTACTS', createdAt: new Date(T0 - 3600_000).toISOString(),
  expiresAt: new Date(T0 + 3600_000).toISOString(), viewed: false, ...o,
});
const auteur = (userId: string) => ({ userId, organizationId: 'o', displayName: userId, avatarUrl: null, mood: null });
const liste = (): ListeStatuts => ({
  mine: { author: auteur('moi'), statuses: [st('m1'), st('m2', { expiresAt: new Date(T0 - 1).toISOString() })] },
  recent: [{ author: auteur('a'), statuses: [st('a1', { viewed: true }), st('a2', { expiresAt: new Date(T0).toISOString() })], lastAt: '', unseenCount: 1 }],
  viewed: [{ author: auteur('b'), statuses: [st('b1', { viewed: true, expiresAt: new Date(T0 - 5).toISOString() })], lastAt: '', unseenCount: 0 }],
});

describe('Statuts 24 h — jamais d’expiré à l’écran (cache hors ligne compris)', () => {
  it('expiré à l’instant exact d’expiration', () => {
    assert.equal(estExpire(st('x', { expiresAt: new Date(T0).toISOString() }), T0), true);
    assert.equal(estExpire(st('x'), T0), false);
  });

  it('filtrerExpires retire les statuts, vide les groupes et reclasse Récents / Vues', () => {
    const f = filtrerExpires(liste(), T0);
    assert.deepEqual(f.mine.statuses.map((s) => s.id), ['m1']);
    assert.equal(f.recent.length, 0, 'le seul non-vu de « a » a expiré');
    assert.deepEqual(f.viewed.map((g) => g.author.userId), ['a'], '« a » passe en Vues, « b » (tout expiré) disparaît');
  });

  it('vue locale immédiate : le groupe passe en « Vues »', () => {
    const l = liste();
    l.recent[0].statuses[1] = st('a2');
    const apres = marquerVuLocalement(l, 'a2');
    assert.equal(apres.recent.length, 0);
    assert.ok(apres.viewed.some((g) => g.author.userId === 'a'));
  });

  it('statuts en attente ajoutés à « Mon statut » sans doublon', () => {
    const l = liste();
    const r = avecStatutsEnAttente(l, [st('m1'), st('local', { pending: true })]);
    assert.deepEqual(r.mine.statuses.map((s) => s.id), ['m1', 'm2', 'local']);
  });

  it('visionneuse : progression bornée, durée par type, départ au premier non vu', () => {
    assert.equal(progression(3000, 6000), 0.5);
    assert.equal(progression(9000, 6000), 1);
    assert.equal(progression(-5, 6000), 0);
    assert.equal(dureeAffichage({ kind: 'TEXT', durationMs: null }), 6000);
    assert.equal(dureeAffichage({ kind: 'AUDIO', durationMs: 15000 }), 15000);
    assert.equal(dureeAffichage({ kind: 'AUDIO', durationMs: 999_999 }), 60000);
    assert.equal(indexDepart([{ viewed: true }, { viewed: false }]), 1);
    assert.equal(indexDepart([{ viewed: true }]), 0);
    assert.equal(tempsRestant(st('x'), T0), '1 h');
  });

  it('brouillon : contrôles client (le serveur revérifie)', () => {
    assert.equal(erreurBrouillon({ kind: 'TEXT', text: '  ' }), 'Écris un texte.');
    assert.equal(erreurBrouillon({ kind: 'TEXT', text: 'ok' }), null);
    assert.match(erreurBrouillon({ kind: 'IMAGE' }) ?? '', /photo/);
    assert.match(erreurBrouillon({ kind: 'AUDIO', localUri: 'f', durationMs: 61_000 }) ?? '', /60 s/);
    assert.match(erreurBrouillon({ kind: 'TEXT', text: 'x', privacy: 'SELECTED', audienceOrgIds: [] }) ?? '', /contact/);
  });

  it('file hors ligne : 4xx définitif (sauf 408/429), réseau/5xx rejoué', () => {
    assert.equal(refusDefinitif(422), true);
    assert.equal(refusDefinitif(404), true);
    assert.equal(refusDefinitif(429), false);
    assert.equal(refusDefinitif(408), false);
    assert.equal(refusDefinitif(0), false);
    assert.equal(refusDefinitif(503), false);
  });

  it('audience choisie : contacts des conversations directes ouvertes, sans doublon', () => {
    const c = contactsDepuisConversations([
      { subjectType: 'DIRECT', status: 'OPEN', title: 'Ferme B', otherParticipants: ['orgB'] },
      { subjectType: 'DIRECT', status: 'OPEN', title: 'Ferme B bis', otherParticipants: ['orgB'] },
      { subjectType: 'GROUP', status: 'OPEN', title: 'Groupe', otherParticipants: ['orgC', 'orgD'] },
      { subjectType: 'DIRECT', status: 'BLOCKED', title: 'Bloquée', otherParticipants: ['orgE'] },
      { subjectType: 'DIRECT', status: 'OPEN', title: 'Agro A', otherParticipants: ['orgA'] },
    ]);
    assert.deepEqual(c, [{ organizationId: 'orgA', nom: 'Agro A' }, { organizationId: 'orgB', nom: 'Ferme B' }]);
  });
});

describe('Profil de communication — formulaire', () => {
  const p: ProfilServeur = {
    displayName: null, mood: 'Disponible',
    visibility: { lastSeen: 'CONTACTS', readReceipts: true, statusPrivacy: 'ALL_CONTACTS', statusAudienceOrgIds: ['b', 'a'] },
    quietHours: { enabled: false, start: '21:00', end: '06:00', timezone: 'Africa/Kinshasa' },
  };
  it('aucun changement → corps vide', () => {
    assert.deepEqual(differencesProfil(p, brouillonDepuisProfil(p)), {});
  });
  it('seuls les champs modifiés partent ; texte vidé → null ; ordre des audiences ignoré', () => {
    const b = { ...brouillonDepuisProfil(p), displayName: ' Awa ', mood: '', readReceipts: false, quietEnabled: true, statusAudienceOrgIds: ['a', 'b'] };
    assert.deepEqual(differencesProfil(p, b), { displayName: 'Awa', mood: null, visibility: { readReceipts: false }, quietHours: { enabled: true } });
  });
  it('heures HH:MM', () => {
    assert.equal(heureValide('22:00'), true);
    assert.equal(heureValide('24:00'), false);
    assert.equal(heureValide('7:00'), false);
  });
});
