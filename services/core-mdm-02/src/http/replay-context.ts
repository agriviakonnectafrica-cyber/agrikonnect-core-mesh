import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Propagation de l'indicateur de rejeu d'idempotence vers la couche HTTP.
 *
 * `IdempotencyService.execute()` renvoie `replayed` ; la valeur doit être
 * exposée par l'en-tête `Idempotency-Replayed` exigé par le contrat
 * (`components/headers/Idempotency-Replayed`).
 *
 * Un `AsyncLocalStorage` ne couvre que le code exécuté DANS son callback : la
 * valeur est donc restituée explicitement par `withReplayState` plutôt que lue
 * après coup (sinon le drapeau serait perdu au retour dans le contrôleur).
 */
interface ReplayState {
  replayed: boolean;
}

const storage = new AsyncLocalStorage<ReplayState>();

export function markReplayed(): void {
  const state = storage.getStore();
  if (state) state.replayed = true;
}

export interface ReplayScopedResult<T> {
  result: T;
  replayed: boolean;
}

export async function withReplayState<T>(operation: () => Promise<T>): Promise<ReplayScopedResult<T>> {
  const state: ReplayState = { replayed: false };
  const result = await storage.run(state, operation);
  return { result, replayed: state.replayed };
}
