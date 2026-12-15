# CORE-LOT8-PROGRESS-001 — CORE-INT-01 External Integration Service

**Date d'émission :** 11 décembre 2026
**Lot :** 8 — `CORE-INT-01` (COMP-06)
**Base :** `AGRIKONNECT_DB_02` / schéma `core_external_integration`
**Statut :** **IMPLÉMENTÉ, TESTÉ, GATES VERTS — ARRÊT POUR REVUE ARCHITECTE**
**Production :** **BLOQUÉE** (R2–R5 Lot 7, R2–R6 Lot 6, autorisation finale distincte non données)

---

## 1. Examens préalables (rappel de la règle de blocage)

| Élément examiné | Constat | Effet |
|---|---|---|
| `CORE-API-CONTRACTS-001/openapi/core-int-01.openapi.yaml` | `1.0.0-proposal`, 12 chemins, **19 opérations** | base du contrôleur et du test de contrat |
| `CORE-EVENT-CONTRACTS-001/event-catalog.json` | **8 événements** `integration.*.v1` | base de `event-payloads.ts` |
| `CORE-EVENT-CONTRACTS-001/schemas/payloads.schema.json` | `IntegrationExecution` + `IntegrationError` | champs dérivés, pas réécrits |
| `core-mesh-etape-d/migrations/int-01/V001–V004` | 7 tables + 2 techniques, **aucun CHECK** sur les statuts de définition | blocage n°1 |
| `CORE-PHYSICAL-DESIGN-001/07-core-external-integration` | bail/retry **absents** du DDL ; `result_summary` non spécifié | blocage n°2 et n°3 |
| `AGRIKONNECT-CORE-ERD-001-v1.1` §5.7 | INT-01-D01..D18 | périmètre respecté |
| `infra/config/81-parameters.json` | 7 `core.integration.*` + 6 `core.retry.*` | zéro constante en dur |

**Blocages levés le 11 déc. 2026** par `CORE-LOT8-BLOCKER-ARBITRAGE-001-ADDENDUM-001` :
① statuts `DRAFT/ACTIVE/INACTIVE/ARCHIVED` (vocabulaire d'implémentation, **pas** de transfert mdm/evt) ;
② **migration additive `V005`** sur `integration_execution` (banc de test uniquement, V001–V004 intouchés) ;
③ `result_summary = {totalRecords, succeededRecords, failedRecords, errorCount, truncated}`, « résumé minimisé, sans payload métier sensible ».

---

## 2. Réalisé

### 2.1 Code — `services/core-int-01`

| Couche | Fichiers | Rôle |
|---|---|---|
| domaine | `status-catalog.ts` | machine B8 fermée, catalogue définitions, transitions |
| domaine | `event-payloads.ts` | 8 événements, flux, clés d'idempotence Outbox |
| domaine | `execution-policy.ts` | résumé (arbitrage ③), backoff/jitter, décision retry/DLQ |
| domaine | `transformation.ts` | 9 opérations, validation bornée, empreinte de version |
| domaine | `redaction.ts` | expurgation, clés interdites, référence de credential |
| domaine | `int-errors.ts` | 20 codes D08 stables |
| domaine | `integration.service.ts` | orchestration : création, B8, bail, retry, cancellation |
| persistance | `integration.repository.ts` | SQL paramétré, `FOR UPDATE SKIP LOCKED`, aucun accès hors schéma |
| HTTP | `integration.controller.ts` | **19 opérations**, scopes, D08 |
| HTTP | `integration.dtos.ts` | validation stricte (`class-validator`) |
| HTTP | `integration.presenter.ts` | curseurs opaques, bail **jamais** exposé, credential tronqué |
| audit | `integration-audit-trail.ts` | Transit **HMAC** (clé `int01-audit-integrity`) → CORE-OBS-01 |
| télémétrie | `integration.metrics.ts` | 5 compteurs `core_int_01_*` initialisés à zéro |
| santé | `health.controller.ts` | `/health/live`, `/health/ready` (PG + Vault réels) |
| amorçage | `app.module.ts`, `main.ts` | DI, filtre D08, validation globale |

### 2.2 Migration V005 — `core-mesh-etape-d/migrations/int-01/V005__expand_execution_lease_and_retry.sql`

Strictement **additive** (aucun `DROP`, aucun `ALTER COLUMN TYPE`, aucun `RENAME`) :

- 5 colonnes : `attempt_count` (NOT NULL DEFAULT 0), `lease_owner`, `lease_expires_at`, `next_retry_at`, `last_error_code` ;
- 4 CHECK : `ck_…_attempt_count` (≥ 0), `ck_…_lease_pair` (bail = paire), `ck_…_lease_running` (bail seulement si `RUNNING`), `ck_…_retry_scheduled` (échéance seulement si `QUEUED`/`RETRY_SCHEDULED`) ;
- 2 index partiels : `idx_integration_execution_claimable`, `idx_integration_execution_lease` ;
- 5 `COMMENT` + 1 `INSERT` dans `technical_schema_migration` (version `V005`, rang 5, env `TEST_ETAPE_D`).

> **Note de transparence.** `last_error_code` est une **colonne additionnelle** au-delà des 4 colonnes listées au littéral de l'arbitrage ②. Elle est justifiée par le diagnostic DLQ sans jointure (le code d'erreur doit être lisible sur l'exécution échouée). Documentée dans l'en-tête de V005 et soumise à revue.

### 2.3 Tests

| Suite | Nombre | Nature |
|---|---|---|
| `test/unit/b8-state-machine.spec.ts` | 22 | machine B8 fermée, puits terminaux, définitions |
| `test/unit/retry-backoff-dlq.spec.ts` | 19 | backoff borné, jitter, épuisement, catégories |
| `test/unit/transformation-versioning.spec.ts` | 24 | règles, déterminisme, **versionnement strict** |
| `test/unit/redaction-d08.spec.ts` | 16 | expurgation, clés interdites, D08 |
| `test/unit/events-outbox-idempotency.spec.ts` | 22 | 8 événements, clés Outbox, résumé → issue |
| `test/unit/contracts.spec.ts` | 29 | **OpenAPI 19 ops**, catalogue, migrations, 81 paramètres |
| **Total unitaire INT-01** | **132** | |
| `test/integration/int-01.integration.spec.ts` | **35** | PostgreSQL, Vault, Keycloak, OBS **réels** |
| `test/helpers/bench-up.sh` | — | reconstruction **idempotente** du banc complet |

---

## 3. Testé — résultats mesurés

### 3.1 Gates (9 workspaces)

| Gate | Commande | Résultat |
|---|---|---|
| `build` | `npm run build` | **EXIT=0** (9/9, `dist/main.js` produit pour INT-01) |
| `lint` | `npm run lint` | **EXIT=0** (9/9, `tsc --noEmit`) |
| `lint:tests` | `npm run lint:tests` | **EXIT=0** (9/9, `tsconfig.test.json`) |
| `test:unit` | `npm run test:unit` | **EXIT=0 — 621/621** |

Décomposition unitaire : `[12, 7, 66, 61, 61, 52, 109, 121, 132]`
→ **lots 0→7 : 489/489, exactement le total du Lot 7 (aucune régression)**
→ **CORE-INT-01 : 132/132**

### 3.2 Intégration réelle — 35/35

Infrastructure effectivement sollicitée (aucun mock) :

| Dépendance | Version / port | Preuve |
|---|---|---|
| PostgreSQL | 17.12 — `:55433`, `AGRIKONNECT_DB_02` | 5 migrations appliquées, 9 tables |
| Vault | 1.15.6 — `:18200` | KV v2 (81 paramètres + credentials), Transit HMAC |
| Keycloak | 26.0.7 — `:18080` | realm `agrikonnect-test`, clients M2M, 3+1 scopes |
| Redis | `:56380` | PONG |
| CORE-OBS-01 | `:13001` | **314 actes d'audit reçus** |
| CORE-INT-01 | `:13030` | processus séparé, `dist/main.js` |

Preuves enregistrées :
- `evidence/lot8/r1-lot8-db-evidence.log`
- `evidence/lot8/r1-lot8-audit-evidence.log`

Points vérifiés en conditions réelles :

1. **Santé** : `/health/ready` → `postgresql: UP`, `vault: UP`.
2. **Contrat** : 19 opérations, codes 200/201/202/400/404/409/412/422 conformes.
3. **B8** : `QUEUED → RUNNING` refusé vers un état terminal ; états terminaux sans sortie ; auto-transition interdite.
4. **Bail atomique** : deux priseurs concurrents → **un seul** obtient la ligne (`UPDATE 0` pour le second).
5. **Retry/DLQ** : `FAILED → QUEUED` (202), `lease_owner` libéré, `next_retry_at` posé, événement `retry_scheduled.v1` émis ; `RUNNING` refuse la reprise (409).
6. **Idempotence** : rejeu séquentiel et **5 rejeux concurrents** → un seul enregistrement, un seul identifiant.
7. **Outbox** : exactement 1 événement `queued.v1` PENDING par création, dans la même transaction.
8. **Snapshot versionné** : `transformation_rules_snapshot->>'version' = '1.0.0'` figé à la création.
9. **Aucun secret en base** : `configuration_snapshot ?| ARRAY['password','secret','token','private_key','client_secret']` → **0 violation**.
10. **Aucune fuite d'API** : `credentialsReference` retournée `"core…"` (jamais le chemin complet).
11. **Audit** : `CORE-INT-01.external_integration.operation`, `HMAC-SHA256`, `vault-transit:1`, signature 53 car., **chaîne continue jusqu'à 314**.
12. **Isolation SQL** : aucune table hors schéma, aucune table métier, `DELETE` refusé au rôle runtime.
13. **PARTIALLY_SUCCEEDED** traçable : `{100, 97, 3, 3, false}` relu intact.
14. **Pagination** : curseur opaque, page 2 sans chevauchement, `limit` clampé (RES-10 TBD).

### 3.3 Défauts découverts et corrigés pendant les tests

| # | Défaut | Correction |
|---|---|---|
| 1 | `cancellation` renvoyait **202**, contrat = **200** | `@HttpCode(200)` |
| 2 | `assertUuid` levait un `Error` nu → D08 le requalifiait **500** | `d08Error(404, …)` |
| 3 | curseur doublement enveloppé (`{v,k:"<json>"}`) → **500** page 2 | `decodeListCursor` déroule les deux niveaux, 400 si invalide |
| 4 | annulation avant démarrage violait `ck_…_times` → **422** | `started_at = COALESCE(started_at, $2)` + `GREATEST` |
| 5 | retry réémettait `queued.v1` → collision Outbox → **409** | émission de `retry_scheduled.v1` (clé `<id>:RETRY_SCHEDULED`) |
| 6 | référence d'exécution dupliquée masquée par la limite de concurrence | contrôle préalable + mapping `uq_integration_execution_reference` |
| 7 | `notBefore` du DTO ignoré | propagé jusqu'à `next_retry_at` |

### 3.4 Périmètre des non-régressions

Les intégrations des lots 0→7 (pay-02, evt, mdm, obs) **ne sont pas ré-exécutées** ici : leurs bancs dédiés (fournisseurs, webhooks, outbox EVT-02) ne sont pas provisionnés dans cet environnement. La non-régression est établie par **489/489 unitaires identiques au Lot 7**, plus `build`/`lint`/`lint:tests` verts sur les 8 workspaces antérieurs. **Point à couvrir en revue** : ré-exécution complète des intégrations sur le banc client.

---

## 4. Restant

1. **Revue architecte** (arrêt obligatoire) — décisions en attente sur `last_error_code` et sur l'ordre de précédence concurrence/référence.
2. Ré-exécution des **intégrations des lots 0→7** sur le banc client complet (non provisionné ici).
3. Levée des réserves de production : **R2–R5 Lot 7**, **R2–R6 Lot 6**, autorisation finale distincte.
4. Vérification client de l'archive (procédure de surcouche §7).

---

## 5. Décisions d'implémentation soumises à revue

| Décision | Justification | Alternative rejetée |
|---|---|---|
| Statuts de définition en **applicatif** (`DRAFT/ACTIVE/INACTIVE/ARCHIVED`) | aucun CHECK en base (Physical Design l. 81/114/153) | transférer le cycle mdm/evt (exclu par l'addendum) |
| `last_error_code` en colonne dédiée | diagnostic DLQ sans jointure | jointure sur `integration_error` à chaque lecture |
| **Référence d'exécution vérifiée avant** la limite de concurrence | distinguer « changez de référence » de « réessayez plus tard » | laisser la limite répondre 409 puis l'unicité |
| Retry émet `retry_scheduled.v1` (et non `queued.v1`) | la clé Outbox `<id>:QUEUED` est déjà prise par la création | clé suffixée arbitrairement (ferait diverger le catalogue) |
| `limit` **clampé** au lieu de 400 hors bornes | le contrat déclare la borne haute « TBD (RES-10) » | inventer un 400 sur une borne non approuvée |
| `started_at` posé à l'annulation | contrainte `ck_…_times` de V001 | assouplir la contrainte (donc modifier une table figée) |

---

## 6. Risques

| Risque | Impact | Mitigation en place |
|---|---|---|
| `last_error_code` hors littéral de l'arbitrage ② | refus de revue possible | documenté dans V005 + rapport ; retrait trivial (colonne unique) |
| Worker d'exécution **non livré** (INT-01 expose `processExecution`, l'appelant fournit les enregistrements) | périmètre : INT-01 ne possède pas les données métier | conforme au mandat ; à confirmer en revue |
| Banc reconstruit 2 fois (reset sandbox) | reproductibilité | `test/helpers/bench-up.sh` idempotent ajouté |
| Vault Transit : HMAC (et non signature asymétrique) | conforme au socle (`transit/hmac`) | clé `aes256-gcm96`, HMAC-SHA256 |
| Intégrations lots 0→7 non ré-exécutées | couverture partielle de la non-régression | signalé explicitement §3.4 |

---

## 7. Fichiers livrés

```
services/core-int-01/                     (nouveau workspace, 9e)
  package.json, tsconfig*.json, jest.config.js
  src/  (7 domaine, 1 persistance, 3 http, 1 audit, 1 télémétrie, 1 santé, 2 amorçage, 1 config)
  test/ (6 unitaires, 1 intégration, helpers/bench-up.sh, chemins.ts, setup.ts)
core-mesh-etape-d/migrations/int-01/
  V005__expand_execution_lease_and_retry.sql     (nouveau — seule migration ajoutée)
  V001…V004                                       (INTOUCHÉES, vérifiées bit-à-bit)
infra/scripts/scan-secrets.py                    (racines étendues + exemptions de banc)
package.json (racine)                            (9e workspace dans build/test/lint)
package-lock.json                                (régénéré : 550 entrées, 9 workspaces)
evidence/lot8/                                   (2 journaux de preuve)
```

---

## 8. Prochaines actions

1. **STOP — revue architecte.** Aucune clôture, aucune production.
2. Après avis : produire `MANIFEST-LOT8.sha256`, `INSTALL-LOT8.sh` (surcouche), archive horodatée + `.sha256`.
3. Après avis : planifier la ré-exécution des intégrations 0→7 sur banc client.

---

## 9. Verdict d'étape

**CORE-INT-01 est conforme au contrat (19 opérations, 8 événements), aux migrations Étape D (V005 additive), aux 81 paramètres Vault, et sans secret.** Les gates `build`/`lint`/`lint:tests` sont verts sur **9 workspaces** ; **621/621** unitaires (489 lots 0→7 + 132 INT-01) ; **35/35** intégrations contre PostgreSQL/Vault/Keycloak/OBS réels.

**Recommandation : CONFORME SOUS RÉSERVE** — la réserve étant la revue architecte et la ré-exécution des intégrations antérieures sur le banc client.

**Arrêt demandé ici, conformément au mandat.**
