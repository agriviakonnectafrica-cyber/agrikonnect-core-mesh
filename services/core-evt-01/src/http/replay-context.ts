import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Propagation de l'indicateur de rejeu d'idempotence vers la couche HTTP.
 *
 * Même mécanique que les Lots 2 et 3, avec la leçon du Lot 3 appliquée : un
 * `AsyncLocalStorage` ne couvre QUE le code exécuté dans son callback. La valeur
 * est donc restituée explicitement par `withReplayState` (jamais relue après un
 * `await` dans le contrôleur, où le contexte est déjà perdu).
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
