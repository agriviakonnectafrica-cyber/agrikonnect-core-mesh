import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { barreMasquee, ONGLETS_BARRE, ongletActif, texteBadge } from '../src/lib/barreOnglets';
import {
  contactsDepuisConversations,
  dureeAffichage,
  erreurBrouillon,
  filtrerExpires,
  indexDepart,
  marquerVuLocalement,
  progression,
  tempsRestant,
  type ListeStatuts,
  type Statut,
} from '../src/features/status/logiqueStatuts';
import { brouillonDepuisProfil, differencesProfil, heureValide } from '../src/features/commProfile/logiqueProfil';

const RACINE = join(__dirname, '..', '..');
/** Contenu sans le commentaire d'en-tête « Parité … » (seule différence admise). */
const corps = (chemin: string) => readFileSync(join(RACINE, chemin), 'utf8').replace(/\r\n/g, '\n').split('\n').filter((l) => !/Parité (Web|Mobile)/.test(l)).join('\n');

describe('Barre de navigation basse Web — exactement 4 onglets', () => {
  it('Discussions, Statuts, Appels, Profil (communication) dans cet ordre', () => {
    expect(ONGLETS_BARRE.map((o) => o.cle)).toEqual(['discussions', 'statuts', 'appels', 'profil']);
    expect(ONGLETS_BARRE.map((o) => o.route)).toEqual(['/app/messages', '/status', '/app/calls', '/comm-profile']);
  });
  it('aucun onglet vers le profil métier V1 ni vers la vidéo', () => {
    const routes = ONGLETS_BARRE.flatMap((o) => [o.route, ...o.alias]).join(' ');
    expect(routes).not.toMatch(/\/profile\b|\/settings|video/i);
  });
  it('onglet actif, alias courts et sous-routes', () => {
    expect(ongletActif('/messages')).toBe('discussions');
    expect(ongletActif('/app/messages/abc')).toBe('discussions');
    expect(ongletActif('/calls')).toBe('appels');
    expect(ongletActif('/app/calls')).toBe('appels');
    expect(ongletActif('/status')).toBe('statuts');
    expect(ongletActif('/comm-profile')).toBe('profil');
    expect(ongletActif('/statusx')).toBeNull();
    expect(ongletActif('/notifications')).toBeNull();
  });
  it('masquée uniquement dans un fil ouvert', () => {
    expect(barreMasquee('/app/messages/123')).toBe(true);
    expect(barreMasquee('/app/messages')).toBe(false);
    expect(barreMasquee('/status')).toBe(false);
  });
  it('pastille', () => {
    expect(texteBadge(0)).toBeNull();
    expect(texteBadge(undefined)).toBeNull();
    expect(texteBadge(7)).toBe('7');
    expect(texteBadge(150)).toBe('99+');
  });
});

const T0 = Date.parse('2026-12-09T10:00:00Z');
const statut = (id: string, p: Partial<Statut> = {}): Statut => ({
  id, kind: 'TEXT', text: 'x', backgroundColor: '#1B4332', font: 'SANS', mediaUrl: null, mediaMimeType: null, durationMs: null, caption: null,
  privacy: 'ALL_CONTACTS', createdAt: new Date(T0).toISOString(), expiresAt: new Date(T0 + 24 * 3600e3).toISOString(), viewed: false, viewCount: 0, ...p,
} as Statut);
const auteur = (userId: string) => ({ userId, organizationId: null, displayName: userId, avatarUrl: null, mood: null });

describe('Statuts 24 h — logique Web (parité Mobile)', () => {
  it('le module Web est identique au module Mobile (hors en-tête)', () => {
    expect(corps('web/src/features/status/logiqueStatuts.ts')).toBe(corps('Mobile/src/features/status/logiqueStatuts.ts'));
    expect(corps('web/src/features/commProfile/logiqueProfil.ts')).toBe(corps('Mobile/src/features/commProfile/logiqueProfil.ts'));
  });

  it('un statut expiré n’est jamais affiché, un auteur vidé disparaît', () => {
    const liste: ListeStatuts = {
      mine: { author: auteur('moi'), statuses: [statut('m1', { expiresAt: new Date(T0 - 1).toISOString() })] },
      recent: [{ author: auteur('a'), statuses: [statut('a1', { expiresAt: new Date(T0 - 1).toISOString() })], lastAt: new Date(T0).toISOString(), allViewed: false }],
      viewed: [{ author: auteur('b'), statuses: [statut('b1', { viewed: true })], lastAt: new Date(T0).toISOString(), allViewed: true }],
    } as unknown as ListeStatuts;
    const f = filtrerExpires(liste, T0);
    expect(f.mine.statuses).toHaveLength(0);
    expect(f.recent).toHaveLength(0);
    expect(f.viewed.map((g) => g.author.userId)).toEqual(['b']);
  });

  it('marquer vu bascule le groupe complet vers « Vues »', () => {
    const liste = {
      mine: { author: auteur('moi'), statuses: [] },
      recent: [{ author: auteur('a'), statuses: [statut('a1')], lastAt: new Date(T0).toISOString(), allViewed: false }],
      viewed: [],
    } as unknown as ListeStatuts;
    const apres = marquerVuLocalement(liste, 'a1');
    expect(apres.recent).toHaveLength(0);
    expect(apres.viewed[0].statuses[0].viewed).toBe(true);
  });

  it('visionneuse : départ au premier non vu, progression bornée, durée vocale', () => {
    expect(indexDepart([{ viewed: true }, { viewed: false }])).toBe(1);
    expect(indexDepart([{ viewed: true }])).toBe(0);
    expect(progression(3000, 6000)).toBe(0.5);
    expect(progression(9000, 6000)).toBe(1);
    expect(dureeAffichage({ kind: 'AUDIO', durationMs: 20000 })).toBeGreaterThanOrEqual(20000);
    expect(tempsRestant(statut('x'), T0)).toMatch(/24|23/);
  });

  it('brouillon : texte vide, vocal > 60 s, audience choisie vide refusés', () => {
    expect(erreurBrouillon({ kind: 'TEXT', text: '  ' })).not.toBeNull();
    expect(erreurBrouillon({ kind: 'TEXT', text: 'Récolte prête' })).toBeNull();
    expect(erreurBrouillon({ kind: 'AUDIO', localUri: 'blob:x', durationMs: 61000 })).not.toBeNull();
    expect(erreurBrouillon({ kind: 'IMAGE', localUri: null })).not.toBeNull();
    expect(erreurBrouillon({ kind: 'TEXT', text: 'ok', privacy: 'SELECTED', audienceOrgIds: [] })).not.toBeNull();
  });

  it('contacts proposés : conversations directes ouvertes, sans doublon', () => {
    const c = contactsDepuisConversations([
      { subjectType: 'DIRECT', status: 'OPEN', title: 'Coop B', otherParticipants: ['org-b'] },
      { subjectType: 'DIRECT', status: 'OPEN', title: 'Coop B bis', otherParticipants: ['org-b'] },
      { subjectType: 'GROUP', status: 'OPEN', title: 'Groupe', otherParticipants: ['org-g'] },
      { subjectType: 'DIRECT', status: 'CLOSED', title: 'Fermée', otherParticipants: ['org-f'] },
    ]);
    expect(c).toEqual([{ organizationId: 'org-b', nom: 'Coop B' }]);
  });
});

describe('Profil de communication — formulaire Web', () => {
  const serveur = {
    displayName: null, mood: null,
    visibility: { lastSeen: 'CONTACTS' as const, readReceipts: true, statusPrivacy: 'ALL_CONTACTS' as const, statusAudienceOrgIds: [] },
    quietHours: { enabled: false, start: '22:00', end: '06:00', timezone: 'Africa/Abidjan' },
  };
  it('aucun changement → corps vide', () => {
    expect(differencesProfil(serveur, brouillonDepuisProfil(serveur))).toEqual({});
  });
  it('seuls les champs modifiés partent', () => {
    const b = { ...brouillonDepuisProfil(serveur), mood: 'Au champ', readReceipts: false, quietEnabled: true };
    expect(differencesProfil(serveur, b)).toEqual({ mood: 'Au champ', visibility: { readReceipts: false }, quietHours: { enabled: true } });
  });
  it('heures HH:MM', () => {
    expect(heureValide('06:30')).toBe(true);
    expect(heureValide('24:00')).toBe(false);
    expect(heureValide('6:30')).toBe(false);
  });
});

describe('Pages Web — audio uniquement, profil de communication', () => {
  const page = (n: string) => readFileSync(join(RACINE, 'web/src/pages/app', n), 'utf8');
  it('la page Statuts n’ouvre jamais la caméra', () => {
    expect(page('Statuts.tsx')).toMatch(/getUserMedia\(\{ audio: true, video: false \}\)/);
  });
  it('le profil n’appelle que /comm-profile, SMS et appareils Push', () => {
    const src = page('ProfilCommunication.tsx');
    expect(src).toMatch(/commProfileApi/);
    expect(src).not.toMatch(/profileApi\.|authApi\.|\/me\/profile/);
  });
});
