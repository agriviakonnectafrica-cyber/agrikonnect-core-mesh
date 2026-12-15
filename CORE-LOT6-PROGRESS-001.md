# CORE-LOT6-PROGRESS-001 — CORE-PAY-01

**Lot** : 6 — `CORE-PAY-01` (connecteur de paiement)
**Date de clôture des preuves** : 2026-12-11 (UTC)
**Statut** : **COMPLET — PRÊT POUR REVUE** ; **PRODUCTION BLOQUÉE**
**Lot 7 (`CORE-PAY-02`)** : **NON OUVERT** — aucune action engagée, conformément à la consigne d'arrêt.

---

## 1. Références d'arbitrage appliquées

| Référence | Objet | Application |
|---|---|---|
| `CORE-LOT6-BLOCKER-ARBITRAGE-001` | Arbitrages B1–B5 | Appliqués intégralement |
| `CORE-LOT6-PAYLOAD-ARBITRAGE-001` v1.0 | Payload `PaymentInteraction` (3 champs) | **ANNULÉ** — prémisse erronée |
| `CORE-LOT6-PAYLOAD-ARBITRAGE-001-CORRIGENDUM` v1.0 | Option A — objet `PaymentInteraction` complet | **APPLIQUÉ** (source de vérité = schéma JSON) |

### B1 — Statuts
`REQUESTED → {SUCCEEDED, FAILED, UNKNOWN}` ; `UNKNOWN → {SUCCEEDED, FAILED, RECONCILED}` ;
`SUCCEEDED → {RECONCILED}` ; `FAILED → {RECONCILED}` ; `RECONCILED → ∅` (terminal).
Implémenté en machine d'états *service-level* (`src/domain/operation-status.ts`), sans `CHECK` DDL
(ajout additif prévu avant production — voir §8).

### B2 — Périmètre
**14 opérations OpenAPI v1.0** sur **9 chemins** ; **zéro** annulation/remboursement ;
`core-pay-01.openapi.yaml` **non modifié** (sha256 vérifié dans le manifeste).

### B3 — Événements & audit
6 événements d'outbox **atomiques** :
`payment.operation.{requested,succeeded,failed,unknown,reconciled}.v1` +
`payment.provider_interaction.recorded.v1`. Audit signé HMAC SHA-256 (Vault Transit) vers CORE-OBS-01.

### B4 — `operationType`
Texte libre validé au runtime ; **PAY-01-D05 reste OUVERTE**.

### B5 — Précision monétaire
`NUMERIC(19,4)`, arithmétique **décimale exacte** (BigInt d'unités mineures, zéro flottant),
devise `^[A-Z]{3}$` ; **RES-17 reste OUVERTE** (précision métier non certifiée).

---

## 2. Payload `payment.provider_interaction.recorded.v1` — Option A

**Source de vérité** : `core-mesh-contracts/CORE-EVENT-CONTRACTS-001/schemas/events/payment.provider_interaction.recorded.v1.schema.json`
→ `$ref` vers `payloads.schema.json#/$defs/PaymentInteraction` (`additionalProperties: false`, 10 champs, 6 requis).

| Contrainte du corrigendum | Implémentation | Preuve |
|---|---|---|
| Objet `PaymentInteraction` **complet** | `buildPaymentInteractionPayload(row)` — 10/10 champs | `test/unit/event-payloads.spec.ts` (validation Ajv 2020-12 de l'enveloppe complète) |
| Dérivé de la ligne **réellement insérée** | `const interactionRow = await this.interactions.record(...)` puis payload construit depuis `interactionRow` | `operation.service.ts` |
| `idempotencyKey` = **`interactionId` réel** | `idempotencyKey: interactionRow.id` | requête SQL sur outbox (valeur = `payload->>'interactionId'`) |
| `partitionKey` = **`payload.providerOperationId`** | `partitionKey: interactionRow.provider_operation_id` | idem |
| `aggregateId` = `providerOperationId` | idem | idem |
| Aucune clé synthétique `…:${startedAt}` | supprimée | `test/unit/event-payloads.spec.ts` (« aucune clé synthétique ») |
| Schéma GATE-E intouchable | aucun fichier de contrat modifié | manifeste sha256 |
| Enveloppe inchangée | `CoreOutboxModule.append` | tests d'atomicité |

**Extrait vérifié en base** (outbox `core_payment_connector.technical_outbox_event`) :

```json
{
  "interactionId": "01a26205-5f89-7471-83f7-32d55423b453",
  "providerOperationId": "01a26205-5f79-7bbf-8185-b15416f34989",
  "interactionNumber": 1,
  "interactionType": "OPERATION_EXECUTION",
  "interactionStatus": "DEFINITIVE",
  "responseReference": "{\"outcome\":\"FAILED\",\"responseCode\":\"UNCLASSIFIED\",...}",
  "responseCode": "UNCLASSIFIED",
  "errorCode": "UNCLASSIFIED",
  "startedAt": "2026-12-10T22:14:09.021Z",
  "completedAt": "2026-12-10T22:14:09.030Z"
}
```
`idempotency_key = 01a26205-5f89-7471-83f7-32d55423b453` (= `interactionId`) ;
`partition_key = 01a26205-5f79-7bbf-8185-b15416f34989` (= `providerOperationId`).

---

## 3. Exercice réel des 14 opérations (sans mock)

Infrastructure **réelle** : PostgreSQL 17.12 (`AGRIKONNECT_DB_01` / `_OBS`), Vault 1.17.6 (KV v2 + Transit),
Redis 8.0.2, Keycloak 26.0.7 (realm `agrikonnect-test`), CORE-OBS-01 (:13001), CORE-PAY-01 (:13010).
**Seul** le distant fournisseur de paiement est un adaptateur contrôlé (il n'existe pas en environnement de test) ;
l'endpoint configuré `https://sandbox.invalid/pay` produit un échec réseau réel et déterministe.

| # | Opération | Résultat |
|---|---|---|
| 1 | `GET /api/v1/payment-providers` | **200** |
| 2 | `POST /api/v1/payment-providers` | **201** (`TESTPSP`, `MOBILE_MONEY`, `TN`) |
| 3 | `GET /api/v1/payment-providers/{id}` | **200** |
| 4 | `PATCH /api/v1/payment-providers/{id}` | **200** (`providerName` mis à jour) |
| 5 | `GET /api/v1/payment-provider-configurations` | **200** |
| 6 | `POST /api/v1/payment-provider-configurations` | **201** (`TESTPSP-TN-TEST`, `environment=TEST`) |
| 7 | `GET /api/v1/payment-provider-configurations/{id}` | **200** |
| 8 | `PATCH /api/v1/payment-provider-configurations/{id}` | **200** (`credentialsReference = agrikonnect/test/pay/testpsp#api_key`) |
| 9 | `POST /api/v1/payment-operations` | **201** (`01a26202-e44e-7bc8-8864-f9cc7953af64`, `FAILED` attendu, montant `150.7500` intact) |
| 10 | `GET /api/v1/payment-operations` | **200** |
| 11 | `GET /api/v1/payment-operations/{id}` | **200** |
| 12 | `GET /api/v1/payment-operations/{id}/interactions` | **200** (interaction `01a26202-e471-7919-8fdd-44baaf6fa8d8`) |
| 13 | `GET /api/v1/payment-provider-interactions/{id}` | **200** |
| 14 | `POST /api/v1/payment-operations/{id}/reconciliation` | **200** → statut `RECONCILED`, événement `payment.operation.reconciled.v1` |

**Audit** : `x-audit-delivered: true` sur l'initiation ; 109 traces signées HMAC côté OBS pour `CORE-PAY-01`.

---

## 4. Suites de tests — écrites **et exécutées**

### CORE-PAY-01 (149 tests)

| Suite | Fichier | Tests | Objet |
|---|---|---|---|
| Machine d'états B1 | `test/unit/operation-status.spec.ts` | 18 | Grable complet, transitions interdites, acyclicité, absence d'annulation/remboursement |
| Décimale B5 | `test/unit/money.spec.ts` | 21 | `NUMERIC(19,4)`, `0.1+0.2=0.3` exact, cumul 10 000 fois, bornes 19 chiffres, devise ISO |
| Masquage | `test/unit/redaction.spec.ts` | 17 | Secrets, données financières, `Bearer`, profondeur/clés bornées, `secret_ref`, clés DDL interdites |
| Classification connecteur | `test/unit/provider-classification.spec.ts` | 23 | 408/425/429/5xx transitoires, 4xx définitifs, réseau, non-fuite de clé, adaptateur contrôlé |
| Contrats événementiels | `test/unit/event-payloads.spec.ts` | 15 | Ajv 2020-12 sur l'enveloppe complète, `additionalProperties:false`, champs requis, mapping ligne→payload |
| Contrats OpenAPI/catalogue | `test/unit/contracts.spec.ts` | 10 | 14 opérations / 9 chemins, aucun `cancel`/`refund`, 6 schémas d'événements, `x-*` du catalogue |
| Erreurs D08 | `test/unit/d08-errors.spec.ts` | 5 | `d08Error`, codes PAY-01, non-divulgation |
| **Intégration réelle** | `test/integration/pay-01.integration.spec.ts` | **40** | voir §5 |

### Gate global du monorepo (non-régression Lots 0–5)

| Workspace | Tests |
|---|---|
| `@agrikonnect/core-common` | 12 |
| `@agrikonnect/core-obs-01` | 16 |
| `@agrikonnect/core-mdm-01` | 84 |
| `@agrikonnect/core-mdm-02` | 111 |
| `@agrikonnect/core-evt-01` | 101 |
| `@agrikonnect/core-evt-02` | 92 |
| `@agrikonnect/core-pay-01` | 149 |
| **TOTAL** | **565 tests / 39 suites / 0 échec** |

Commandes et résultats :

```
npm run build          → EXIT 0
npm run lint           → EXIT 0
npm run lint:tests     → EXIT 0
npm run test           → EXIT 0   (39 suites, 565 tests, 0 échec)
npm run test:unit      → EXIT 0   (368 tests)
npm run test:integration → EXIT 0 (197 tests)
python3 infra/scripts/scan-secrets.py → EXIT 0 (VIERGE)
```

---

## 5. Couverture d'intégration exigée — et preuves

| Exigence de la directive | Test | Preuve |
|---|---|---|
| Fournisseur + configuration avec `secret_ref` Vault | « le fournisseur et la configuration existent en base », « la référence de credentials est un chemin logique Vault sans mount » | `credentials_reference = agrikonnect/test/pay/testpsp#api_key`, aucun `secret/data/` |
| Initiation + rejeu idempotent **concurrent**, **0 double débit** | « rejeu CONCURRENT (5 appels simultanés) : une seule opération, ZÉRO double débit » | 5× HTTP 201, **1** ligne `payment_provider_operation`, **1** interaction ⇒ **1 seul appel fournisseur** |
| Rejet **409** conflit | « conflit : même operationReference avec une autre clé → 409 » | 409 `CONFLICT`, `retryable=false`, aucune ligne créée |
| Append-only `payment_provider_interaction` | « payment_provider_interaction est append-only » + « GET /payment-operations/{id}/interactions » | aucune régression temporelle ; 1 interaction par exécution |
| **Zéro secret en clair** | « aucune interaction ne contient de clé secrète », « aucune configuration ne stocke de secret inline », « le journal outbox ne contient aucun secret » | 3 requêtes SQL de contrôle : `0` ligne fautive |
| Transitions d'états | « une opération peut être réconciliée (FAILED → RECONCILED) », « réconcilier deux fois → 409 » | transition appliquée + événement ; `RECONCILED` **terminal** (y compris `STILL_UNKNOWN`) |
| Atomicité Outbox sur les **6 événements** | « une initiation valide crée … atomique » + comptages par type | cf. §6 |
| Audit signé HMAC dans OBS-01 | « une initiation produit un audit signé », « la chaîne est continue », « toute trace est signée » | `HMAC-SHA256`, `vault:transit:obs01-audit-integrity:test`, `previous_hash` chaîné, `x-audit-delivered: true` |
| Isolation SQL stricte `AGRIKONNECT_DB_01` | « aucune FK hors schéma », « aucun FDW/dblink », « le service n'écrit que dans core_payment_connector » | `0` FK externe, `0` serveur étranger, 8 tables |

---

## 6. État des données persistées (fin de campagne)

```
core_payment_connector.payment_provider_operation
  FAILED      63
  RECONCILED  11
  REQUESTED    1   ← voir §7 (opération orpheline)
core_payment_connector.payment_provider_interaction   75
core_payment_connector.technical_outbox_event
  payment.operation.requested.v1                75
  payment.operation.failed.v1                   74
  payment.operation.reconciled.v1               11
  payment.provider_interaction.recorded.v1      74
core_audit_event.audit_record (source CORE-PAY-01) 109 / 109 signées
core_audit_event.technical_audit_chain_state (CORE-PAY-01) last_sequence = 109
```

Répartition des 6 types d'événements : `succeeded` et `unknown` n'ont **aucune occurrence**
car le fournisseur de test échoue systématiquement (`sandbox.invalid`) : ces deux types restent
**couverts par les tests unitaires de la machine d'états** et par le catalogue, sans avoir été produits en réel.
**Aucune valeur n'a été inventée** pour les produire artificiellement.

---

## 7. Points ouverts / vigilancess à documenter

1. **Opération orpheline `01a26201-d830-74e0-80e7-5b0375ccf21b`** — statut `REQUESTED`, créée lors de
   l'essai qui a échoué en `503 SECRET_UNAVAILABLE` (avant correction du résolveur Vault). Son événement
   `payment.operation.requested.v1` est resté `PENDING` sans transition terminale. **Conservée telle quelle** :
   la mutation manuelle d'une opération n'est pas un acte autorisé du service ; elle relève d'une décision
   d'exploitation (reprise par rapprochement) et est donc **soumise à arbitrage**.
2. **`response_code` / `error_code = UNCLASSIFIED`** — le connecteur HTTP classe l'échec en
   `DEFINITIVE / UNCLASSIFIED` car l'appel ne produit **aucune réponse HTTP** (résolution DNS échouant sur
   `sandbox.invalid`) et l'erreur Node n'est pas dans la liste des codes transitoires connus.
   C'est le comportement **spécifié** du port (`provider-port.ts`) : un défaut de classification ne doit
   jamais être présenté comme une réponse du fournisseur. En production, un fournisseur joignable produira
   `HTTP_4xx`/`HTTP_5xx`/`NETWORK`.
3. **RES-17 (précision métier)** — OUVERTE : le service applique `NUMERIC(19,4)` du DDL figé sans certifier
   la précision métier définitive.
4. **PAY-01-D05 (`operationType`)** — OUVERTE : texte libre validé au runtime, aucun catalogue figé.
5. **`CHECK` de machine d'états** — non ajouté à la base (Étape D figée). **Additif à prévoir avant production.**

---

## 8. Corrections apportées pendant la campagne (traçabilité)

| # | Objet | Nature |
|---|---|---|
| 1 | `technical_audit_chain_state` absente de `AGRIKONNECT_DB_OBS` | Migration V002 (obs-01) **partiellement appliquée** lors du provisioning initial ; reprise idempotente → table créée, grants runtime accordés |
| 2 | `audit.transitKeyName` / `audit.keyReference` / `audit.batchPeriodParameter` absents du runtime OBS | Réglages runtime complétés depuis Vault (aucune valeur en dur) |
| 3 | Clé Transit `obs01-audit-integrity` absente | Créée (type `hmac`, non exportable) |
| 4 | `RECONCILED` acceptait `STILL_UNKNOWN` (HTTP 200) | **Défaut corrigé** : opération terminale → **409 `CONFLICT`** |
| 5 | Clients M2M d'audit (`mdm-01`, `mdm-02`, `evt-01`, `evt-02`) avec audience `core-obs-01` | Mapper corrigé vers `core-obs-01-api` ; clients ajoutés à `allowedClientIds` OBS |
| 6 | Suites d'intégration Lots 1–5 : observation d'audit sur `AGRIKONNECT_DB_01` | Corrigée vers `AGRIKONNECT_DB_OBS` (le schéma `core_audit_event` y vit) |
| 7 | Suite EVT-01 : interrogation d'une route `/audit-records` **locale inexistante** | Corrigée vers l'API réelle de CORE-OBS-01 (jeton lecteur `core_obs_01.read`) |
| 8 | Suite EVT-02 : fixtures `collecte-*` laissées dans l'outbox productrice | Nettoyage `afterAll` ajouté (évite de fausser les invariants d'atomicité MDM-02) |
| 9 | Suite EVT-02 : collecte globale non déterministe (lot borné à 50) | Collecte **ciblée** par source (`collectSource`) |
| 10 | `test/setup.ts` d'EVT-01 sans défaut de runtime | Aligné sur le standard Lots 0–5 (runtime dérivé, port éphémère, consommateur unique) |
| 11 | Test MDM-02 « 81 paramètres » : `toHaveProperty` interprétait les points comme chemin | Indexation directe + assertion explicite sur l'addenda isolé `core.relay.collect_interval` |
| 12 | Politique de namespace MDM-02 vide | `AGRIKONNECT_DEV_ACTOR_UUID → SHARED_TARGET=true` (donnée externe, pas de code) |
| 13 | Valeurs factices de test préfixées `sk-live-` / `Bearer eyJ…` | Renommées `FAKE-*` pour un scan anti-secret **sans exemption ambiguë** |

Aucun fichier de contrat (`CORE-API-CONTRACTS-001`, `CORE-EVENT-CONTRACTS-001`) ni migration Étape D
n'a été modifié. Le seul changement de comportement **service** est le point 4 (durcissement B1).

### 8 bis — Écarts par rapport aux manifestes scellés des Lots 0 à 5

Le contrôle de non-régression exécuté sur l'archive de livraison recense **9 fichiers**
qui diffèrent de leur empreinte scellée. Tous sont **explicitement assumés et documentés** :

| Manifeste | Fichier | Motif | Nature |
|---|---|---|---|
| LOT0-1 | `package.json` | Ajout du workspace `@agrikonnect/core-pay-01` | Configuration |
| LOT0-1 | `packages/core-common/src/config/config.service.ts` | Support des addenda isolés de paramètres | **Production (core-common)** |
| LOT0-1 | `services/core-obs-01/test/integration/obs.integration.spec.ts` | Alignement des fixtures | Test |
| LOT2 | `services/core-mdm-01/test/integration/audit-trail.integration.spec.ts` | Observation d'audit → `AGRIKONNECT_DB_OBS` | Test |
| LOT3 | `services/core-mdm-02/test/integration/infrastructure.integration.spec.ts` | Assertion 81 paramètres + addenda | Test |
| LOT4 | `services/core-evt-01/test/integration/audit.integration.spec.ts` | Audit via l'API réelle de CORE-OBS-01 | Test |
| LOT4 | `services/core-evt-01/test/setup.ts` | Setup autonome (runtime dérivé) | Test |
| LOT5 | `services/core-evt-02/test/integration/relay-api.integration.spec.ts` | Observation d'audit → `AGRIKONNECT_DB_OBS` | Test |
| LOT5 | `services/core-evt-02/test/integration/relay-e2e.integration.spec.ts` | Collecte ciblée + nettoyage des fixtures | Test |

**Conclusion** : sur ces 9 écarts, **1 seul** touche du code de production (`config.service.ts`,
bibliothèque partagée, évolution additive rétrocompatible) ; **aucun** ne touche un fichier
`src/` d'un service métier. Aucun fichier `src/` de `core-mdm-01`, `core-mdm-02`, `core-evt-01`
ou `core-evt-02` n'a été modifié pendant le Lot 6.

La liste ci-dessus est celle qu'applique `evidence/delivery/APPLIQUER-LOT6.ps1` :
tout écart **hors** de cette liste fait échouer le script.

---

## 9. Conformité aux contraintes permanentes

| Contrainte | État |
|---|---|
| Zéro secret en workspace / base / ZIP | **Respecté** — `scan-secrets.py` VIERGE ; `secret_ref` = chemin logique `agrikonnect/…#champ` |
| `secret_ref` → Vault KV v2 dynamique | **Respecté** — résolution à l'appel, préfixes logiques, jamais `secret/data/` en base |
| Périmètre exclusif CORE-MESH | **Respecté** |
| OpenAPI / catalogue d'événements intouchables | **Respecté** — sha256 consignés au manifeste |
| Migrations Flyway Étape D non modifiées | **Respecté** |
| Zéro FK inter-base, zéro SQL inter-service | **Respecté** — vérifié par test |
| 81 paramètres Vault (+ addenda isolés) | **Respecté** — 81/81 présents ; 1 addenda isolé du Lot 5 documenté |
| Zéro invention | **Respecté** — toute incohérence a été tranchée par arbitrage, jamais par supposition |
| `ARRÊT` après Lot 6 | **Respecté** — Lot 7 non ouvert |

---

## 10. Verdict

**CORE-PAY-01 est complet au sens de la directive de finalisation** :
payload Option A conforme au schéma et dérivé de la ligne insérée, 14 opérations exercées en réel,
suites unitaires et d'intégration écrites **et exécutées** (565 tests verts sur le monorepo),
gates `build` / `lint` / `lint:tests` / `test` / `test:unit` / `test:integration` verts,
audit signé HMAC persistant et chaîné, aucun secret dans le livrable.

**Production : BLOQUÉE.** Les points ouverts (§7) restent soumis à arbitrage :
`CHECK` DDL de machine d'états, opération orpheline, RES-17, PAY-01-D05.

**Prochaine étape** : revue du présent lot. **Lot 7 (`CORE-PAY-02`) non ouvert.**
