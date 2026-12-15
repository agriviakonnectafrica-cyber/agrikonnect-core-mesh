/**
 * Compteurs métier CORE-PAY-02 exposés sur `/metrics`.
 *
 * Aucune étiquette ne porte de donnée sensible : ni identifiant de reçu, ni
 * code fournisseur brut en cardinalité non bornée, ni empreinte de payload.
 * Seules des dimensions FERMÉES sont utilisées (statut, verdict, raison).
 *
 * Les séries sont INITIALISÉES à zéro au démarrage : un tableau de bord qui
 * interroge `/metrics` avant le premier webhook doit voir la métrique exister,
 * pas une absence ambiguë qui ressemble à une panne d'instrumentation.
 */
import { Injectable, OnModuleInit } from '@nestjs/common';
import { metrics } from '@agrikonnect/core-common';
import { ReceiveWebhookResult } from '../domain/webhook-receipt.service';

const RECEIPTS = 'core_pay_02_webhook_receipts_total';
const RECEIPTS_HELP = 'Webhooks recus, ventiles par issue.';
const QUARANTINED = 'core_pay_02_webhook_quarantined_total';
const QUARANTINED_HELP = 'Webhooks mis en quarantaine.';
const REJECTIONS = 'core_pay_02_webhook_rejections_total';
const REJECTIONS_HELP = 'Rejets controles.';

@Injectable()
export class WebhookMetrics implements OnModuleInit {
  onModuleInit(): void {
    // Séries de référence, à zéro : elles existent dès le démarrage.
    metrics.counter(RECEIPTS, RECEIPTS_HELP, {
      verdict: 'NONE',
      receipt_status: 'NONE',
      replayed: 'false',
      quarantined: 'false'
    }, 0);
    metrics.counter(QUARANTINED, QUARANTINED_HELP, { reason: 'NONE' }, 0);
    metrics.counter(REJECTIONS, REJECTIONS_HELP, { reason: 'NONE' }, 0);
  }

  /** Compteur principal : reçus traités, ventilé par issue. */
  observeReceipt(result: ReceiveWebhookResult): void {
    metrics.counter(RECEIPTS, RECEIPTS_HELP, {
      verdict: result.signatureVerdict.code,
      receipt_status: result.receipt.receipt_status,
      replayed: result.replayed ? 'true' : 'false',
      quarantined: result.quarantined ? 'true' : 'false'
    });
    if (result.quarantined) {
      metrics.counter(QUARANTINED, QUARANTINED_HELP, {
        reason: result.quarantineReason ?? 'UNKNOWN'
      });
    }
  }

  observeRejection(reason: string): void {
    metrics.counter(REJECTIONS, REJECTIONS_HELP, { reason });
  }
}
