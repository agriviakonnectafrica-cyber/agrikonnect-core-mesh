# CORE-PAY-01 — Procédure R3 : opération bloquée en `REQUESTED`

**Statut :** réserve R3 du PV-LOT6-001 **close** (décision du fondateur, 2026-12-15).
**Portée :** exploitation de CORE-PAY-01, toutes versions consommatrices.

## 1. Clôture de l'orpheline historique

L'opération `01a26201-d830-74e0-80e7-5b0375ccf21b` n'a existé que dans la base de
test du Lot 6. Cette base a été recréée à neuf par le banc reproductible
(`banc-complet`, 2026-12-15) et l'opération n'a jamais existé en production.
Elle est classée **artefact de test**. Aucune action de données n'est requise.

## 2. Symptôme d'un vrai cas

Une opération reste en `REQUESTED` quand le processus s'est arrêté entre
l'enregistrement de la demande et l'appel au fournisseur (redémarrage, panne).
Signe : `requested_at` ancien, aucune interaction `OPERATION_EXECUTION`.

```sql
-- Lecture seule (rôle readonly) : opérations REQUESTED depuis plus de 15 minutes.
SELECT id, operation_reference, requested_at
  FROM core_payment_connector.payment_provider_operation o
 WHERE operation_status = 'REQUESTED'
   AND requested_at < now() - interval '15 minutes'
   AND NOT EXISTS (SELECT 1 FROM core_payment_connector.payment_provider_interaction i
                    WHERE i.provider_operation_id = o.id AND i.interaction_type = 'OPERATION_EXECUTION');
```

## 3. Traitement : uniquement par l'API, jamais en SQL direct

Le SQL direct contournerait l'outbox et l'audit. Toute correction passe par
l'API, avec un jeton portant le scope `core_pay_01.operate`.

1. **Constater** : `POST /api/v1/payment-operations/{id}/reconciliation` avec
   `{ "outcome": "STILL_UNKNOWN", "note": "Procédure R3 : <motif>" }`.
   L'opération passe en `UNKNOWN`, l'événement `payment.operation.unknown.v1`
   est écrit dans l'outbox, et l'action est auditée dans CORE-OBS-01.
2. **Vérifier chez le fournisseur** (console ou relevé), avec `operation_reference`.
3. **Rapprocher** sur la même route :
   - si le paiement existe chez le fournisseur : `{ "outcome": "MATCHED", "externalOperationReference": "<réf. fournisseur>", "evidenceReference": "<pièce>" }` ;
   - s'il n'existe pas : `{ "outcome": "NOT_FOUND", "evidenceReference": "<pièce>" }`.

   L'opération passe en `RECONCILED`, son état final, avec l'événement
   `payment.operation.reconciled.v1`.

Un rapprochement direct depuis `REQUESTED` est refusé (409). Aucun événement du
catalogue ne l'exprime. La base l'interdit aussi (garde V005).

## 4. Preuves

`services/core-pay-01/test/integration/r3-orpheline.integration.spec.ts` (banc réel) :
- refus du rapprochement direct ;
- passage `REQUESTED → UNKNOWN` avec son événement ;
- clôture `UNKNOWN → RECONCILED` ;
- idempotence du constat.
