# CORE-LOT3-PROGRESS-001 — Lot 3 : `CORE-MDM-02` Identifier Mapping Service

**Date** : 2026-12-09
**Périmètre** : Vague 2, Lot 3 — `CORE-MDM-02` dans `AGRIKONNECT/CORE-MESH`
**Statut** : **RÉALISÉ ET TESTÉ — ARRÊT POUR REVUE ARCHITECTE**
**Production** : **BLOQUÉE** (aucune action de production engagée)

---

## 1. Verdict synthétique

| Élément | Résultat |
|---|---|
| Service `services/core-mdm-02` | **LIVRÉ** (22 fichiers source TypeScript strict, 2 861 lignes) |
| Schéma PostgreSQL `core_identifier_mapping` | **PROVISIONNÉ** sur `AGRIKONNECT_DB_01` (4 rôles, 8 tables, 3 triggers append-only) |
| Migrations Flyway | **V001–V004 Étape D appliquées**, SHA-256 identiques au manifeste `CORE-ETAPE-D-EVIDENCE-001` |
| `npm run build` | **PASS** (`dist/main.js` + 22 fichiers JS) |
| `npm run lint` | **PASS** (`tsc -p tsconfig.build.json --noEmit`) |
| `npm run lint:tests` | **PASS** (`tsc -p tsconfig.test.json --noEmit`) |
| Tests unitaires `CORE-MDM-02` | **61/61 PASS** |
| Tests d'intégration `CORE-MDM-02` | **50/50 PASS** (PostgreSQL + Vault + Redis + Keycloak réels, **sans aucun mock**) |
| Total tests exécutés | **111 tests verts** |
| Événements Outbox produits | **227 événements / 6 types — 227/227 conformes aux JSON Schema Phase 4** |
| Traces d'audit transférées à `CORE-OBS-01` | **229 traces** (pagination complète, 229/229 signées HMAC) |
| Idempotence REST concurrente | **PASS** — 2 POST simultanés sur la même clé → 1 agrégat, 1 événement, aucun 5xx |

**Aucun test n'est simulé.** Keycloak émet de vrais jetons `client_credentials` sur le realm
`agrikonnect-test`, Vault KV v2 sert les 81 paramètres et les credentials, PostgreSQL applique
ses triggers d'immutabilité, `CORE-OBS-01` persiste réellement les traces d'audit du Lot 3.

---

## 2. Livrables

### 2.1 Code du service — `services/core-mdm-02` (22 fichiers)

| Fichier | Rôle |
|---|---|
| `src/main.ts` | Bootstrap NestJS : validation des réglages runtime, `ValidationPipe` strict, écoute `0.0.0.0`, `BOOTSTRAP_FAILURE` |
| `src/app.module.ts` | Composition : configuration externe, OIDC, PostgreSQL, Outbox, Redis, filtre D08, télémétrie |
| `src/domain/mapping.types.ts` | Projections OpenAPI (rows ↔ camelCase), catalogues fermés (7 statuts, 4 méthodes, 7 types d'identifiant, 5 types de validation, 3 résolutions) |
| `src/domain/mapping-policy.ts` | Politiques **lues de la configuration externe** : SLA conflit, bornes d'import D14, pagination RES-10, TTL cache, budgets SLO |
| `src/lifecycle/mapping-state.ts` | Machine d'états (7 statuts, transitions contrôlées), `decideInitialStatus` (D03/D04/D05/D09), règles SoD (D07), réactivation (D08) |
| `src/namespace/namespace.service.ts` | Namespaces : code unique, propriétaire explicite, type d'identifiant, statuts `ACTIVE/SUSPENDED/RETIRED` (D01/D06/D15) |
| `src/namespace/namespace-policy-table.ts` | Politique de partage de cible **par namespace** (donnée externe `CORE_NAMESPACE_POLICIES_FILE`, D04) |
| `src/mapping/mapping.service.ts` | Création, lecture, mise à jour, transitions, idempotence REST, émission Outbox atomique |
| `src/mapping/mapping.repository.ts` | SQL du schéma `core_identifier_mapping` : verrous `FOR UPDATE`, détection de collisions normalisées, pagination par curseur |
| `src/mapping/resolution.service.ts` | Résolution **directe et inverse** (cache de résolution), décisions de conflit (D09/D10), événement `resolved` |
| `src/mapping/history.service.ts` | Historique **append-only** avant/après, validations, consultation immuable (D13) |
| `src/outbox/mapping-events.ts` | Les **8 types** `identifier.mapping.*.v1` du catalogue Phase 4, écrits dans la transaction métier (D12) |
| `src/audit/mapping-audit-trail.ts` | Journalisation vers `CORE-OBS-01` (M2M, secret Vault), post-commit non bloquante |
| `src/http/*.controller.ts` | Les **14 opérations** de l'OpenAPI `CORE-MDM-02` |
| `src/http/replay-context.ts` | Propagation du drapeau de rejeu → en-tête contractuel `Idempotency-Replayed` |
| `src/health/health.controller.ts` | `/health/live`, `/health/ready` (PG/Vault/Redis), `/metrics` Prometheus |
| `src/telemetry/*` | OpenTelemetry + interception HTTP (modèle CORE-OBS-01) |

### 2.2 Infrastructure

| Fichier | Rôle |
|---|---|
| `infra/sql/mdm-02/V001..V004` | Migrations Étape D copiées **sans modification** (301 lignes, SHA-256 vérifiés) |
| `infra/scripts/provision-test-postgres-mdm-02.sh` (v2) | Rôles `core_mdm_02_{owner,migrator,runtime,readonly}`, schéma, migrations, journal `technical_schema_migration` (SHA réels via `sha256sum`) — **idempotent** |
| `infra/scripts/provision_mdm_02_test_services.py` | Vault KV v2 (credentials + 7 clients M2M), Keycloak (4 scopes, 7 clients), settings runtime, politiques de namespace — **une seule commande idempotente** |
| `infra/scripts/verify-mdm02-evidence.mjs` | Vérification AJV 2020-12 de **chaque** enveloppe et payload Outbox + privilèges + append-only, **verdict global bloquant** (`rc ≠ 0` si une assertion échoue) |
| `infra/scripts/prove-mdm02-idempotency.mjs` | Preuve d'idempotence REST : rejeu séquentiel, **course** de deux POST strictement simultanés, unicité Outbox |

### 2.3 Preuves (`evidence/tests/`)

`mdm02-unit.log`, `mdm02-integration-lifecycle.log`, `mdm02-integration-infrastructure.log`,
`mdm02-integration-audit.log`, `mdm02-idempotency-race.log`, `mdm02-lint.log`,
`mdm02-lint-tests.log`, `mdm02-build.log`, `mdm02-db-final.txt`, `mdm02-roles-matrix.txt`,
`mdm02-obs-audit.txt`. Manifeste d'intégrité : `evidence/lots/MANIFEST-LOT3.sha256`
(vérifiable par `bash evidence/lots/VERIFY-LOT3.sh`).

---

## 3. Conformité aux contrats

### 3.1 OpenAPI `CORE-MDM-02` — 14 opérations exposées à l'identique

`GET|POST /api/v1/identifier-namespaces`, `GET|PATCH /api/v1/identifier-namespaces/{id}`,
`GET|POST /api/v1/identifier-mappings`, `GET|PATCH /api/v1/identifier-mappings/{id}`,
`GET /api/v1/identifier-mappings/{id}/history`, `GET|POST /api/v1/identifier-mappings/{id}/validations`,
`POST /api/v1/identifier-mappings/{id}/resolution`, `GET /api/v1/identifier-mapping-history/{id}`,
`GET /api/v1/identifier-mapping-validations/{id}`.

Le test unitaire `contracts.spec.ts` lit **le fichier OpenAPI réel** et vérifie l'égalité exacte
des chemins, verbes, `operationId` et scopes requis. Chaque opération est en outre couverte par au
moins un test d'intégration réel.

### 3.2 Schémas Phase 4 — vérification sur les données réelles

`mdm02-db-final.txt` valide, par AJV 2020-12, **chaque ligne réellement écrite** dans
`technical_outbox_event` contre `payloads.schema.json#/$defs/<définition>` :

| Événement | Conformes |
|---|---|
| `identifier.mapping.created.v1` | **124/124** |
| `identifier.mapping.validated.v1` | **61/61** |
| `identifier.mapping.conflict_detected.v1` | **23/23** |
| `identifier.mapping.deactivated.v1` | **10/10** |
| `identifier.mapping.resolved.v1` | **6/6** |
| `identifier.mapping.reactivated.v1` | **3/3** |

Enveloppe : **227/227** lignes portent `schemaVersion`, `partitionKey`,
`dataClassification=confidentiel`, `producerInstance` et `traceparent` W3C valide ;
`types hors catalogue MDM-02 = 0`.

### 3.3 Arbitrages MDM-02 (15/15 approuvés le 2026-12-08)

| Arbitrage | Mise en œuvre | Preuve |
|---|---|---|
| **D01** namespace identifiant interne stable, code unique, propriétaire explicite | `identifier_namespace` (`id` UUIDv7, `uq_identifier_namespace_namespace_code`, `owner_reference`, `namespace_status`) | intégration `Namespaces` |
| **D02** normalisation documentée et versionnée | normalisation par type/namespace, `rule_version` conservée, valeur originale immuable | `mapping-policy.spec` (normalisation) + intégration (casse EXTERNAL_CODE) |
| **D03** une source = une correspondance active par namespace | décision initiale `PENDING_VALIDATION`, unicité des statuts actifs, verrou de ligne | unit `decideInitialStatus` + intégration « doublon strict → 409 » |
| **D04** partage de cible régit par la politique du namespace | `findCollisions` + `NamespacePolicyTable`, `CONFLICT/TARGET_SHARED_WITHOUT_POLICY` par défaut | 3 tests d'intégration (refus, refus par défaut, autorisation explicite) |
| **D05** unicité des correspondances actives + périodes explicites | contrainte fonctionnelle au niveau service sur `(namespace, source, statut actif)` ; **aucune contrainte d'exclusion déclarative en base** | `mdm02-db-final.txt` : colonnes réelles = pas de `daterange` (voir §9.2) |
| **D06** types d'identifiant définis par namespace | `identifier_type` porté par le namespace, catalogue fermé de 7 types | unit (catalogues) + intégration (type inconnu → 422) |
| **D07** validation par un rôle distinct du créateur | `violatesSegregationOfDuties` + contrôles de scope par cible | 2 tests SoD (403) avec clients composites « editor-validator » / « editor-resolver » |
| **D08** réactivation après nouvelle vérification | `validated_at > suspended_at` exigé, sinon 409 | intégration « suspend puis refuse la réactivation » |
| **D09** détection de conflit, jamais de résolution automatique | collisions → `CONFLICT` + événement `conflict_detected`, SLA externe `core.mdm2.conflict_target` | intégration D04/D09 (5 cas) |
| **D10** résolution avec justification documentée | `justification` obligatoire (422 si vide/absente), historisée | intégration (justification vide → 422) |
| **D11** règles de normalisation explicites, valeur originale conservée | `source_identifier` original + normalisation calculée + `rule_version` | intégration « normalise sans réécrire la valeur originale » |
| **D12** événements versionnés, Outbox fiable | écriture Outbox **dans la transaction métier**, 8 types du catalogue | `infrastructure` : rollback complet, enveloppe, couverture catalogue |
| **D13** historique append-only avant/après | `identifier_mapping_history` + triggers `trg_*_append_only` (3), runtime sans `UPDATE`/`DELETE` | `lifecycle` (refus moteur) + `mdm02-db-final.txt` (privilèges) |
| **D14** importation préparée — bornes définies | bornes `core.mdm2.import_max_rows` / `import_max_bytes` exposées et testées ; **endpoint d'import non livré** (voir §9.1) | `mapping-policy.spec` |
| **D15** références externes namespacées, aucune fusion automatique | namespaces par système/environnement, refus de réécrire une cible (422) | intégration D15 (2 cas) |

---

## 4. Séparation des tâches (MDM-02-D07, réserve D13)

La règle appliquée reprend celle validée pour le Lot 2 : **la séparation porte sur la paternité
du contenu**, pas sur l'enchaînement des actions de cycle de vie.

| Décision | Contrainte appliquée |
|---|---|
| `VALIDATED` | l'acteur validant **ne peut pas** être `created_by` de la correspondance |
| `CONFLICT_RESOLVED` / `REJECTED` | l'acteur résolvant **ne peut pas** être `created_by` |
| `SUSPENDED` / `REVOKED` / `REACTIVATED` | réservé au scope `edit` ; aucune contrainte d'auteur |
| Preuve négative | deux clients composites (`editor-validator`, `editor-resolver`) prouvent que le refus vient de la règle SoD et **non** d'un scope manquant : `403 SOD_VIOLATION` |

Matrice complète (rôles PG, scopes OIDC, règles) : `evidence/tests/mdm02-roles-matrix.txt`.

---

## 5. Configuration externe (zéro valeur métier codée en dur)

Clés consommées via `ExternalConfigService` (Vault KV v2, 81 paramètres) :

- `core.mdm2.conflict_target` → SLA de traitement d'un conflit (5 jours ouvrés)
- `core.mdm2.import_max_rows` (50 000) / `core.mdm2.import_max_bytes` (26 214 400) → bornes D14
- `core.pagination.default_limit` / `core.pagination.max_limit` → pagination RES-10 (50 / 200)
- `core.mdm.cache_ttl` → TTL du cache de résolution
- `core.slo.api.read_p95_ms` / `write_p95_ms` → budgets SLO exposés en readiness

Les **politiques de partage de cible** (D04) sont une donnée d'environnement
(`CORE_NAMESPACE_POLICIES_FILE`, fichier `0600` produit par le provisioning) et non une
constante du code. Les catalogues de statuts/types sont **fermés** par le modèle physique
approuvé : ils sont vérifiés, pas paramétrables.

---

## 6. Sécurité et isolation — mesures réelles

| Contrôle | Résultat |
|---|---|
| `core_mdm_02_runtime` détient `DELETE` sur une table | **aucune** (0/8) |
| `core_mdm_02_runtime` peut `UPDATE` l'historique ou les validations | **non** (0) |
| `core_mdm_02_readonly` peut lire les 5 tables Confidentiel | **non** (0/5) |
| `core_mdm_02_runtime` accède à `core_reference_data` / `core_audit_event` | **non** (isolation croisée vérifiée dans les deux sens) |
| `core_mdm_01_runtime` accède à `core_identifier_mapping` | **non** |
| Rôles `rolsuper` / `rolcreatedb` / `rolcreaterole` | **f / f / f** pour les 4 rôles |
| `DatabaseService.assertOwnSchema` | bloque tout schéma étranger (`core_audit_event.*`, `public.*`) |
| Triggers append-only actifs | **3/3** (`trg_*_append_only`) |
| Jetons : 401 sans jeton, 403 scope insuffisant, 401 signature forgée | **PASS** (HTTP réel hors Jest) |

Aucun secret n'est présent dans le workspace : credentials produits par le provisioning dans
`/tmp/agrikonnect-core-mesh-test/secrets/` (mode `0600`) et lus depuis Vault.

---

## 7. Exécution réelle du service packagé (`dist/main.js`)

```
GET  /health/live                                     → 200 {"status":"UP",...}
GET  /health/ready                                    → 200 (postgresql/vault/redis UP)
POST /api/v1/identifier-mappings (sans jeton)         → 401 UNAUTHENTICATED
POST /api/v1/identifier-mappings (Reader)             → 403 FORBIDDEN
PATCH /api/v1/identifier-mappings/{id} (Reader)       → 403 FORBIDDEN
POST .../resolution (Reader)                          → 403 FORBIDDEN
POST /api/v1/identifier-mappings (Editor)             → 201 + ETag + X-Correlation-Id
GET  /api/v1/identifier-mappings/{id}                 → 200
POST .../validations (Validator)                      → 201 → PENDING_VALIDATION puis ACTIVE
```

### 7.1 Idempotence REST et concurrence (MDM-02-D12 / contrat `Idempotency-Replayed`)

`mdm02-idempotency-race.log`, produit par `prove-mdm02-idempotency.mjs` :

```
OK   1re réponse Idempotency-Replayed=false (reçu false)
OK   rejeu Idempotency-Replayed=true (reçu true)
     course terminée en 19 ms — codes 201 / 201
OK   aucune réponse 5xx (reçu 201, 201)
OK   les deux requêtes aboutissent à 201 (rejeu transparent)
OK   un seul agrégat créé (ids identiques)
OK   exactement une réponse marquée rejouée (reçu false, true)
OK   une seule ligne Outbox IDENTIFIER_MAPPING_CREATED (reçu 1)
VERDICT : PASS
```

Deux requêtes **strictement simultanées** sur la même `Idempotency-Key` : la seconde attend le
verrou de l'enregistrement d'idempotence (`FOR UPDATE`/`SKIP LOCKED` de V002) puis rejoue la
réponse mémorisée. Aucun doublon métier, aucune double émission d'événement.

---

## 8. État final de la base (services arrêtés, état gelé)

```
base              AGRIKONNECT_DB_01     schéma core_identifier_mapping    8 tables
rôles             core_mdm_02_{owner, migrator, runtime, readonly}
namespaces        37      correspondances 124
statuts           ACTIVE 57, PENDING_VALIDATION 43, CONFLICT 17, REVOKED 4, SUSPENDED 3
historique        289 lignes (append-only, 0 altération)
validations       65
outbox            227 événements sur 6 types — 227/227 conformes AJV (Phase 4)
idempotence       243 enregistrements
audit OBS-01      229 traces CORE-MDM-02 (229/229 signées)
migrations        V001–V004 journalisées (rangs 1–4, environnement TEST_ETAPE_D)
```

Vérification reproductible : `node infra/scripts/verify-mdm02-evidence.mjs` → `VERDICT : PASS (5/5 assertions)`.
Checkpoint SQL : `/tmp/agrikonnect-core-mesh-test/checkpoints/core_identifier_mapping.dump.sql` (334 Ko).

---

## 9. Limites déclarées et réserves ouvertes

1. **Import préparé D14 (endpoint non livré)** — l'arbitrage D14 demande un import en deux temps
   (aperçu des anomalies/conflits, rapport, confirmation). L'OpenAPI `CORE-MDM-02` **ne définit
   aucune opération d'import** : seules les bornes de volumétrie (`import_max_rows`,
   `import_max_bytes`) sont exposées et testées. La livraison de l'endpoint suppose une évolution
   contractuelle (GATE-E), hors périmètre du lot. *Point soumis à arbitrage.*
2. **D05 — périodes de validité non déclaratives** — la table `identifier_mapping` de l'Étape D
   (figée) ne porte **pas** de colonnes `valid_from/valid_to` ni de contrainte d'exclusion
   `daterange`. L'unicité « une source = une correspondance active » est donc appliquée
   **au niveau service** (décision `PENDING_VALIDATION`/`CONFLICT` + verrou de ligne), pas par
   une contrainte déclarative. Toute période de validité exige un `ALTER` de la table, hors
   périmètre. *Écart le plus significatif du lot, soumis à arbitrage.*
3. **`emittedAt` dans l'enveloppe** — même limite que le Lot 2 : `technical_outbox_event` (figée)
   ne stocke pas `emittedAt` ; `created_at` en est la matérialisation.
4. **Outbox publisher** — les 227 événements sont en `publication_status = 'PENDING'` ; la
   publication vers Redis Streams relève du lot `CORE-EVT`.
5. **Cache de résolution** — cache mémoire par instance, TTL externe `core.mdm.cache_ttl` ;
   aucun cache distribué (même réserve que D11 côté Lot 2).
6. **`x-gate: GATE-E PENDING_APPROVAL`** — l'OpenAPI consommé est toujours marqué proposition ;
   le service en suit les schémas à la lettre.
7. **Accès d'observation** — le test d'audit ouvre une connexion PostgreSQL **en lecture seule**
   (utilisateur `postgres`) pour vérifier ce que CORE-OBS-01 a persisté ; le pool du service reste
   confiné à `core_identifier_mapping`. Le journal de migration, lui, est illisible par le runtime
   **et** par le migrator (privilège du propriétaire uniquement) : il est contrôlé via le
   provisioning idempotent.

---

## 10. Correctifs apportés au périmètre existant (à valider en revue)

| # | Fichier | Modification | Justification |
|---|---|---|---|
| 1 | `package.json` (racine) | scripts `build`/`test`/`test:unit`/`test:integration`/`lint`/`lint:tests` étendus au workspace `core-mdm-02` | intégration du Lot 3 dans la chaîne de validation |
| 2 | `infra/scripts/provision_test_services.py` (runtime OBS) | client `core-mdm-02-audit-client` ajouté aux `allowedClientIds` par le provisioning mdm-02 | CORE-OBS-01 doit accepter le client d'audit du Lot 3 |
| 3 | `infra/scripts/verify-mdm02-evidence.mjs` | verdict global bloquant ajouté (avant : les assertions pouvaient afficher `ÉCHEC` avec `rc = 0`) | l'évidence doit être auto-falsifiante, pas seulement descriptive |

**Aucune régression introduite** : les livrables du Lot 2 (`CORE-LOT2-PROGRESS-001.md`,
`MANIFEST-LOT2.sha256`) n'ont **pas** été régénérés ; la chaîne Lot 0/1/2 n'a subi aucune
modification de code.

---

## 11. Arrêt pour revue

Le Lot 3 est **terminé, compilé, testé et documenté**. Conformément à la consigne de Vague 2,
**aucune action de production** n'a été effectuée et **aucun travail n'est engagé sur le lot
suivant**.

Éléments attendus de la revue architecte :

1. **Arbitrage prioritaire sur D05** (§9.2) : accepter l'unicité applicative sur la table figée
   ou autoriser une migration additive `valid_from/valid_to` + contrainte d'exclusion.
2. **Arbitrage sur D14** (§9.1) : évolution contractuelle pour l'import préparé, ou maintien des
   seules bornes.
3. Validation de la sémantique SoD retenue (§4) et de la matrice des rôles.
4. Validation du correctif §10.3 (durcissement du script d'évidence).
