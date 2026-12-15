import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Audit R9 (Lot C, Phase 2 V1) — le socket des appels ne doit JAMAIS être ouvert
 * quand le temps réel est désactivé (DM-5) : sans Socket.IO côté serveur, chaque
 * tentative finit en 404 et le client se reconnecte indéfiniment.
 */
const etat = vi.hoisted(() => ({ tempsReel: false }));

const socketSimule = vi.hoisted(() => ({
  on: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
  removeAllListeners: vi.fn(),
}));
const io = vi.hoisted(() => vi.fn(() => socketSimule));

vi.mock('socket.io-client', () => ({ io }));
vi.mock('@/lib/config', async (original) => {
  const reel = await original<typeof import('@/lib/config')>();
  return {
    ...reel,
    get REALTIME_ENABLED() {
      return etat.tempsReel;
    },
  };
});

import { connecterTempsReel, deconnecterTempsReel } from '@/features/calls/realtime';
import { sessionStore } from '@/services/session';

const gestionnaires = { onIncoming: vi.fn(), onUpdated: vi.fn() };

describe('R9 — socket des appels et drapeau REALTIME_ENABLED', () => {
  beforeEach(async () => {
    io.mockClear();
    Object.values(socketSimule).forEach((f) => f.mockClear());
    await sessionStore.clear();
    sessionStore.set({ accessToken: 'jeton', refreshToken: 'refresh', expiresIn: 900 });
  });
  afterEach(async () => {
    deconnecterTempsReel();
    await sessionStore.clear();
  });

  it('temps réel désactivé : aucune connexion, fonction de déconnexion sans effet', () => {
    etat.tempsReel = false;

    const deconnecter = connecterTempsReel(gestionnaires);

    expect(io).not.toHaveBeenCalled();
    expect(() => deconnecter()).not.toThrow();
    expect(socketSimule.disconnect).not.toHaveBeenCalled();
  });

  it('temps réel désactivé : appels répétés (relance du module) → toujours aucune connexion', () => {
    etat.tempsReel = false;

    for (let i = 0; i < 5; i += 1) connecterTempsReel(gestionnaires);

    expect(io).not.toHaveBeenCalled();
  });

  it('temps réel activé : une connexion sur le chemin /realtime, événements d’appel écoutés', () => {
    etat.tempsReel = true;

    connecterTempsReel(gestionnaires);

    expect(io).toHaveBeenCalledTimes(1);
    expect(io.mock.calls[0]?.[1]).toMatchObject({ path: '/realtime' });
    const evenements = socketSimule.on.mock.calls.map((appel) => appel[0]);
    expect(evenements).toEqual(expect.arrayContaining(['call:incoming', 'call:updated', 'connect_error']));
  });

  it('temps réel activé mais sans session : aucune connexion (comportement antérieur conservé)', async () => {
    etat.tempsReel = true;
    await sessionStore.clear();

    connecterTempsReel(gestionnaires);

    expect(io).not.toHaveBeenCalled();
  });
});
