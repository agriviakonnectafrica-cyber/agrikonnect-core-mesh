import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * AG-03 (audit global V1) — désynchronisation client / serveur des appels.
 * Une erreur de TRANSPORT à la lecture de `GET /calls/config` ne doit plus
 * laisser les appels indisponibles pour toute la session ; une RÉPONSE du
 * serveur (enabled false, 403 module coupé) fait foi et n'est pas relancée.
 */
const config = vi.hoisted(() => vi.fn());
vi.mock('@/features/calls/callsApi', () => ({ callsApi: { config, list: vi.fn().mockResolvedValue({ data: [] }) } }));
vi.mock('@/features/calls/realtime', () => ({ connecterTempsReel: vi.fn(), deconnecterTempsReel: vi.fn() }));
vi.mock('@/features/calls/ringtone', () => ({ demarrerSonnerie: vi.fn(), arreterSonnerie: vi.fn() }));

import { DELAI_RELECTURE_CONFIG_MS, doitRelireConfig } from '@/features/calls/configAppels';
import { useCalls } from '@/features/calls/useCalls';
import { RequestError } from '@/services/types';

const desactive = { enabled: false, reasons: ['CALLS_DISABLED'], audioOnly: true, maxParticipants: 2, ringTimeoutSeconds: 45 };

beforeEach(() => {
  vi.useFakeTimers();
  config.mockReset();
  useCalls.getState().arreter();
});
afterEach(() => {
  useCalls.getState().arreter();
  vi.useRealTimers();
});

describe('AG-03 — règle de relecture', () => {
  it('transport (statut 0 / absent) et 5xx : relire ; 401, 403, 404 : la réponse fait foi', () => {
    expect(doitRelireConfig(new RequestError(0, 'réseau'))).toBe(true);
    expect(doitRelireConfig(new Error('réseau'))).toBe(true);
    expect(doitRelireConfig(new RequestError(503, 'démarrage'))).toBe(true);
    expect(doitRelireConfig(new RequestError(403, 'module coupé'))).toBe(false);
    expect(doitRelireConfig(new RequestError(401, 'session'))).toBe(false);
    expect(doitRelireConfig(new RequestError(404, 'absent'))).toBe(false);
  });
});

describe('AG-03 — démarrage des appels Web', () => {
  it('API injoignable au démarrage : nouvel essai après le délai, puis l’état du serveur est appliqué', async () => {
    config.mockRejectedValueOnce(new RequestError(0, 'réseau')).mockResolvedValueOnce({ data: desactive });
    await useCalls.getState().demarrer();
    expect(config).toHaveBeenCalledTimes(1);
    expect(useCalls.getState().demarre).toBe(false);

    await vi.advanceTimersByTimeAsync(DELAI_RELECTURE_CONFIG_MS);
    expect(config).toHaveBeenCalledTimes(2);
    expect(useCalls.getState().config).toEqual(desactive);
    expect(useCalls.getState().demarre).toBe(true);
  });

  it('403 (module coupé par l’administration) : aucune relance', async () => {
    config.mockRejectedValue(new RequestError(403, 'module coupé'));
    await useCalls.getState().demarrer();
    await vi.advanceTimersByTimeAsync(DELAI_RELECTURE_CONFIG_MS * 3);
    expect(config).toHaveBeenCalledTimes(1);
    expect(useCalls.getState().config).toBeNull();
  });

  it('déconnexion pendant l’attente : la relecture programmée est annulée', async () => {
    config.mockRejectedValue(new RequestError(0, 'réseau'));
    await useCalls.getState().demarrer();
    useCalls.getState().arreter();
    await vi.advanceTimersByTimeAsync(DELAI_RELECTURE_CONFIG_MS * 2);
    expect(config).toHaveBeenCalledTimes(1);
  });
});
