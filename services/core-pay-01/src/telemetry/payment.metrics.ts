/**
 * Alertes et métriques du service de paiement.
 *
 * Aucun identifiant sensible n'est exposé : les compteurs sont agrégés par
 * statut et par code d'erreur normalisé.
 */
import { Injectable } from '@nestjs/common';
import { metrics } from '@agrikonnect/core-common';

@Injectable()
export class PaymentMetrics {


  operationInitiated(outcome: string): void {
    metrics.counter('core_pay_01_operation_initiated_total', 'Opérations initiées par issue', { outcome });
  }

  operationReplayed(): void {
    metrics.counter('core_pay_01_operation_replayed_total', 'Rejeux idempotents', {});
  }

  providerCall(classification: string): void {
    metrics.counter('core_pay_01_provider_call_total', 'Appels fournisseur par classification', { classification });
  }

  secretResolution(failed: boolean): void {
    metrics.counter('core_pay_01_secret_resolution_total', 'Résolutions de secret', { result: failed ? 'FAILED' : 'OK' });
  }
}
