/**
 * Adaptateur de test CONTRÔLÉ (PAY-01-D10).
 *
 * Périmètre strict : il remplace UNIQUEMENT le distant fournisseur, qui n'a pas
 * d'existence en environnement de test. Toutes les autres dépendances
 * (PostgreSQL `AGRIKONNECT_DB_01`, Vault KV v2, Redis, Keycloak, CORE-OBS-01)
 * restent RÉELLES. Aucun mock d'infrastructure n'est utilisé.
 *
 * Le comportement est déclaratif : chaque appel est enregistré, et le résultat
 * est piloté par une file d'attentes explicites. Toute consommation non prévue
 * échoue bruyamment plutôt que d'inventer une réponse.
 */
import { PaymentProviderAdapterPort, ProviderRequestContext, ProviderResponse, ProviderError } from './provider-port';

export type ScriptedResult = ProviderResponse | { error: ProviderError };

export class ControlledTestProviderAdapter implements PaymentProviderAdapterPort {
  readonly adapterCode = 'CONTROLLED_TEST_V1';
  private readonly queue: ScriptedResult[] = [];
  private readonly calls: ProviderRequestContext[] = [];

  /** Programme un résultat (réponse ou erreur) pour le prochain appel. */
  enqueue(result: ScriptedResult): void {
    this.queue.push(result);
  }

  /** Programme `count` réponses identiques. */
  enqueueMany(count: number, result: ScriptedResult): void {
    for (let i = 0; i < count; i += 1) this.queue.push(result);
  }

  /** Nombre d'appels effectivement reçus (traçabilité des assertions). */
  get callCount(): number {
    return this.calls.length;
  }

  /** Historique des contextes d'appel — utile pour vérifier les timeouts appliqués. */
  get receivedCalls(): readonly ProviderRequestContext[] {
    return this.calls;
  }

  reset(): void {
    this.queue.length = 0;
    this.calls.length = 0;
  }

  async execute(context: ProviderRequestContext): Promise<ProviderResponse> {
    this.calls.push(context);
    const next = this.queue.shift();
    if (next === undefined) {
      throw new ProviderError(
        'Adaptateur de test : aucun résultat programmé pour cet appel. Programmer explicitement le comportement attendu.',
        'DEFINITIVE',
        'UNSCRIPTED_CALL'
      );
    }
    if ('error' in next) throw next.error;
    return next;
  }
}
