import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { barreMasquee, ONGLETS_BARRE, ongletActif, texteBadge } from '../src/lib/barreOnglets';
import { brouillonDepuisProfil, differencesProfil, heureValide } from '../src/features/commProfile/logiqueProfil';

/**
 * Barre basse Web, profil de communication et retrait des statuts 24 h et du
 * SMS de COMP-05 (décision du fondateur, 2026-12-16). Parité Mobile.
 */
const RACINE = join(__dirname, '..', '..');
/** Contenu sans le commentaire d'en-tête « Parité … » (seule différence admise). */
const corps = (chemin: string) => readFileSync(join(RACINE, chemin), 'utf8').replace(/\r\n/g, '\n').split('\n').filter((l) => !/Parité (Web|Mobile)/.test(l)).join('\n');

describe('Barre de navigation basse Web — exactement 3 onglets', () => {
  it('Discussions, Appels, Profil (communication) dans cet ordre, aucun onglet Statuts', () => {
    expect(ONGLETS_BARRE.map((o) => o.cle)).toEqual(['discussions', 'appels', 'profil']);
    expect(ONGLETS_BARRE.map((o) => o.route)).toEqual(['/app/messages', '/app/calls', '/comm-profile']);
  });
  it('aucun onglet vers le profil métier V1 ni vers la vidéo', () => {
    const routes = ONGLETS_BARRE.flatMap((o) => [o.route, ...o.alias]).join(' ');
    expect(routes).not.toMatch(/\/profile\b|\/settings|video|status/i);
  });
  it('onglet actif, alias courts et sous-routes', () => {
    expect(ongletActif('/messages')).toBe('discussions');
    expect(ongletActif('/app/messages/abc')).toBe('discussions');
    expect(ongletActif('/calls')).toBe('appels');
    expect(ongletActif('/app/calls')).toBe('appels');
    expect(ongletActif('/status')).toBeNull();
    expect(ongletActif('/comm-profile')).toBe('profil');
    expect(ongletActif('/callsx')).toBeNull();
    expect(ongletActif('/notifications')).toBeNull();
  });
  it('masquée uniquement dans un fil ouvert', () => {
    expect(barreMasquee('/app/messages/123')).toBe(true);
    expect(barreMasquee('/app/messages')).toBe(false);
    expect(barreMasquee('/comm-profile')).toBe(false);
  });
  it('pastille', () => {
    expect(texteBadge(0)).toBeNull();
    expect(texteBadge(undefined)).toBeNull();
    expect(texteBadge(7)).toBe('7');
    expect(texteBadge(150)).toBe('99+');
  });
});

describe('Profil de communication — formulaire Web (parité Mobile)', () => {
  const serveur = {
    displayName: null, mood: null,
    visibility: { lastSeen: 'CONTACTS' as const, readReceipts: true },
    quietHours: { enabled: false, start: '22:00', end: '06:00', timezone: 'Africa/Abidjan' },
  };
  it('le module Web est identique au module Mobile (hors en-tête)', () => {
    expect(corps('web/src/features/commProfile/logiqueProfil.ts')).toBe(corps('Mobile/src/features/commProfile/logiqueProfil.ts'));
  });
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

describe('Statuts 24 h et SMS retirés de COMP-05 (Web)', () => {
  const src = (n: string) => readFileSync(join(RACINE, 'web/src', n), 'utf8');
  it('la page et la logique des statuts n’existent plus', () => {
    expect(existsSync(join(RACINE, 'web/src/pages/app/Statuts.tsx'))).toBe(false);
    expect(existsSync(join(RACINE, 'web/src/features/status'))).toBe(false);
  });
  it('aucune route ni appel API vers /status, /statuses ou /sms', () => {
    expect(src('App.tsx')).not.toMatch(/['"]\/status['"]|sms-consent/);
    expect(src('services/endpoints.ts')).not.toMatch(/\/statuses|\/sms\/|smsApi|statusApi/);
  });
  it('le profil n’appelle que /comm-profile et les appareils Push, sans SMS', () => {
    const page = src('pages/app/ProfilCommunication.tsx');
    expect(page).toMatch(/commProfileApi/);
    expect(page).not.toMatch(/profileApi\.|authApi\.|\/me\/profile|smsApi|statusPrivacy/);
  });
  it('les préférences ne proposent plus le canal SMS', () => {
    expect(src('pages/app/NotificationPreferences.tsx')).not.toMatch(/'SMS'|smsApi/);
  });
});
