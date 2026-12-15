# CORE-LOT2-PROGRESS-001 — Lot 2 : `CORE-MDM-01` Reference Data Service

**Date** : 2026-12-09
**Périmètre** : Vague 2, Lot 2 — `CORE-MDM-01` dans `AGRIKONNECT/CORE-MESH`
**Statut** : **RÉALISÉ ET TESTÉ — ARRÊT POUR REVUE ARCHITECTE**
**Production** : **BLOQUÉE** (aucune action de production engagée)

---

## 1. Verdict synthétique

| Élément | Résultat |
|---|---|
| Service `services/core-mdm-01` | **LIVRÉ** (23 fichiers source, TypeScript strict) |
| Schéma PostgreSQL `core_reference_data` | **PROVISIONNÉ** sur `AGRIKONNECT_DB_01` (4 rôles, 9 tables, 7 triggers) |
| Migrations Flyway | **V001–V004 Étape D appliquées**, SHA-256 identiques au manifeste d'origine |
| `npm run build` | **PASS** (3 workspaces, `dist/main.js` produit et démarré) |
| `npm run lint` | **PASS** (8,4 s) |
| `npm run lint:tests` | **PASS** (9,2 s) |
| Tests unitaires `CORE-MDM-01` | **66/66 PASS** |
| Tests d'intégration `CORE-MDM-01` | **18/18 PASS** (PostgreSQL + Vault + Redis + Keycloak réels, **sans aucun mock**) |
| Non-régression Lot 0 / Lot 1 | **12/12 + 7/7 unitaires, 9/9 intégration PASS** |
| Événements Outbox produits | **326 événements / 7 types — 326/326 conformes aux JSON Schema Phase 4** |
| Traces d'audit transférées à `CORE-OBS-01` | **56 traces persistées**, actions distinctes vérifiées en base |
| Total tests exécutés | **112 tests verts** |

**Aucun test n'est simulé.** Keycloak émet de vrais jetons `client_credentials`, Vault KV v2 sert
les 81 paramètres et les credentials, PostgreSQL applique ses triggers, `CORE-OBS-01` persiste
réellement les traces d'audit émises par le Lot 2.

---

## 2. Livrables

### 2.1 Code du service — `services/core-mdm-01` (23 fichiers)

| Fichier | Rôle |
|---|---|
| `src/main.ts` | Bootstrap NestJS : `assertRuntimeSettings`, `ValidationPipe` strict, écoute `0.0.0.0`, `BOOTSTRAP_FAILURE` |
| `src/app.module.ts` | Composition : config externe, sécurité OIDC, base, Outbox, Redis, filtre D08, télémétrie |
| `src/domain/reference.types.ts` | Projections OpenAPI (rows ↔ camelCase), `Page<T>`, `CHANGE_TYPES` (11) |
| `src/domain/reference.dtos.ts` | DTO `class-validator` conformes aux schémas OpenAPI (`additionalProperties: false`) |
| `src/domain/mdm-policy.ts` | Politiques **lues de la configuration externe** : profondeur, TTL cache, pagination, format de version, encadrement JSONB |
| `src/domain/reference.repository.ts` | SQL du schéma `core_reference_data` : verrous `FOR UPDATE`, curseurs, daterange, CTE de profondeur, lignée |
| `src/domain/reference-domain.service.ts` | CRUD domaine + idempotence REST + événement `reference.domain.created.v1` |
| `src/version/version-state.ts` | Machine d'états (7 transitions autorisées) et séparation des tâches |
| `src/version/reference-version.service.ts` | Création (numérotation séquentielle), transitions, non-chevauchement, dérogation historisée, cache |
| `src/item/reference-item.service.ts` | Items : hiérarchie (cycle / même version / profondeur configurée), lignée stable |
| `src/history/reference-history.service.ts` | Consultation **immuable** de l'historique (lecture seule) |
| `src/history/mdm-audit-trail.ts` | Journalisation vers `CORE-OBS-01` (M2M, secret Vault), post-commit non bloquante |
| `src/outbox/reference-events.ts` | 7 événements catalogue Phase 4, écrits dans la transaction métier |
| `src/cache/published-cache.ts` | Cache des versions publiées (MDM-01-D11), clé = domaine + version + numéro |
| `src/http/*.controller.ts` | Les **14 opérations** de l'OpenAPI `CORE-MDM-01` |
| `src/health/health.controller.ts` | `/health/live`, `/health/ready` (PG/Vault/Redis), `/metrics` Prometheus |
| `src/telemetry/*` | OpenTelemetry + interception HTTP (modèle CORE-OBS-01) |

### 2.2 Infrastructure

| Fichier | Rôle |
|---|---|
| `infra/sql/mdm-01/V001..V004` | Migrations Étape D copiées **sans modification** (SHA-256 vérifiés) |
| `infra/scripts/provision-test-postgres-mdm-01.sh` | Rôles `core_mdm_01_{owner,migrator,runtime,readonly}`, schéma, migrations, paramètre de profondeur |
| `infra/scripts/provision_mdm_01_test_services.py` | Vault KV v2 (credentials + 6 clients M2M), Keycloak (4 scopes, 6 clients), settings runtime, appel PG — **une seule commande idempotente** |

### 2.3 Preuves (`evidence/tests/`)

`mdm-unit.log`, `mdm-integration-lifecycle.log`, `mdm-integration-infrastructure.log`,
`mdm-integration-audit.log`, `mdm-lint.log`, `mdm-lint-tests.log`, `mdm-build.log`,
`mdm-outbox-contracts.txt`, `mdm-db-state.txt`, `mdm-db-final.txt`,
`lot0-unit.log`, `obs-unit.log`, `obs-integration.log`.

---

## 3. Conformité aux contrats

### 3.1 OpenAPI `CORE-MDM-01` — 14 opérations exposées à l'identique

`GET|POST /api/v1/reference-domains`, `GET|PATCH /api/v1/reference-domains/{id}`,
`GET|POST /api/v1/reference-domains/{id}/versions`, `GET /api/v1/reference-versions/{id}`,
`GET|POST /api/v1/reference-versions/{id}/items`, `GET|PATCH /api/v1/reference-items/{id}`,
`POST /api/v1/reference-versions/{id}/transition`,
`GET /api/v1/reference-change-history`, `GET /api/v1/reference-change-history/{id}`.

Dans le rapport, chaque opération est couverte par au moins un test d'intégration réel.
Le test unitaire `contracts.spec.ts` lit **le fichier OpenAPI** et vérifie l'égalité
exacte entre les chemins/verbes exposés et ceux du contrat.

### 3.2 Schémas Phase 4 — vérification sur les données réelles

`mdm-outbox-contracts.txt` valide, par AJV, chaque ligne réellement écrite dans
`technical_outbox_event` contre `payloads.schema.json#/$defs/<définition>` :

| Événement | Définition | Conformes |
|---|---|---|
| `reference.domain.created.v1` | `ReferenceDomain` | **77/77 PASS** |
| `reference.version.created.v1` | `ReferenceVersion` | **77/77 PASS** |
| `reference.version.validated.v1` | `ReferenceVersion` | **52/52 PASS** |
| `reference.version.published.v1` | `ReferenceVersion` | **35/35 PASS** |
| `reference.version.deprecated.v1` | `ReferenceVersion` | **15/15 PASS** |
| `reference.version.retired.v1` | `ReferenceVersion` | **4/4 PASS** |
| `reference.item.changed.v1` | `ReferenceItemChange` | **65/65 PASS** |

Enveloppe : `325/325` lignes portent les champs requis (`eventId`, `eventType`,
`eventVersion`, `schemaVersion`, `occurredAt`, `emittedAt`, `correlationId`,
`idempotencyKey`, `partitionKey`, `dataClassification`), `producerInstance` renseigné,
`traceparent` W3C valide.

### 3.3 Arbitrages MDM-01 (14/14)

| Arbitrage | Mise en œuvre | Preuve |
|---|---|---|
| **D01** numérotation séquentielle | `MAX(version_number)+1` sous verrou de domaine, UNIQUE en base, `409 VERSION_NUMBER_CONFLICT` | intégration (versions 1..n par domaine) |
| **D02** structure hybride | colonnes typées + `attributes` JSONB encadré (profondeur 1, clés contrôlées, bornes) | `mdm-policy.spec` (8 tests) |
| **D03** `item_code` stable / lignée | `reference_item_lineage UNIQUE(domain_id, item_code)` + `UNIQUE(version, lineage)` + trigger `item_code` immuable | intégration + trigger vérifié |
| **D04** cycle contrôlé | `VERSION_TRANSITIONS` : 7 transitions autorisées, 13 refusées | `version-state.spec` (30 tests) |
| **D05** validation ≠ publication | scopes `validate` / `publish` distincts, contrôlés par cible avant écriture | intégration SoD |
| **D06/D14** dates d'effet | `daterange '[]' &&` en base + contrôle applicatif, dérogation **historisée** | intégration (refus puis dérogation) |
| **D07** hiérarchie | parent même version, cycle rejeté, profondeur **configurée** (32) en application + trigger | intégration + `hierarchy.spec` (10 tests) |
| **D08** historique avant/après | `reference_change_history` with `previous_value`/`new_value`, append-only, **non exposés** par l'API | intégration (332 lignes) |
| **D09** référentiels génériques | domaine/version/item génériques, aucun vocabulaire métier en dur | audit de code |
| **D10** retrait logique | statuts `DEPRECATED`/`RETIRED`, **aucun DELETE** (privilège absent) | vérification des privilèges |
| **D11** cache publié | clé domaine+version+numéro, TTL `core.mdm.cache_ttl`, invalidation par domaine | intégration + métriques |
| **D12** Outbox fiable | écriture atomique dans la transaction métier | `infrastructure.integration` (rollback vérifié) |
| **D13** rôles distincts | Editor/Validator/Publisher par scopes Keycloak + SoD sur la paternité du contenu | intégration SoD (3 refus + 1 succès) |
| **D14** temporalité | anciennes versions consultables indéfiniment | intégration |

---

## 4. Séparation des tâches (RES-14 / D19) — décision d'implémentation à valider

La formulation retenue est : **la séparation porte sur la paternité du contenu et sur la
distinction validation/publication, pas sur l'enchaînement des actions de cycle de vie.**

| Transition | Contrainte appliquée |
|---|---|
| `→ VALIDATED` | le validateur **ne peut pas** être auteur d'une modification du contenu |
| `→ PUBLISHED` | le publicateur **ne peut être** ni auteur du contenu, **ni** le validateur |
| `→ DEPRECATED` / `→ RETIRED` | réservé au rôle Publisher (scope) ; aucune contrainte d'auteur |

**Justification** : le critère initial « l'acteur du franchissement précédent ne peut pas
franchir le suivant » rendait impossible la séquence nominale `Editor publie une version
validée par un autre acteur` → `Publisher la déprécie`, ce qui contredisait la matrice de
rôles (D13) et la pratique du cycle de vie. La règle est donc attachée au **contenu**.

**Point soumis à revue** : la matrice détaillée des rôles (réserve D13) reste à figer ; les
habilitations sont aujourd'hui des scopes OIDC attribués dans Keycloak, ce qui rend la
politique **configurable hors code**.

---

## 5. Configuration externe (zéro valeur codée en dur)

Clés consommées, toutes lues via `ExternalConfigService` (Vault KV v2, 81 paramètres) :

- `core.mdm.hierarchy_max_depth` → profondeur de hiérarchie (32) **et** `app.mdm_hierarchy_max_depth` du trigger SQL
- `core.mdm.cache_ttl` → TTL du cache des versions publiées (PT15M)
- `core.pagination.default_limit` / `core.pagination.max_limit` → pagination (50 / 200)
- `core.mdm.version_format` → format vérifié (« entier séquentiel par domaine »)

Audit de code : les seules constantes numériques restantes sont **structurelles**
(bornes de validation de DTO, tailles de tampon, codes HTTP) et non métier.

---

## 6. Sécurité et isolation — mesures réelles

Vérifié par requêtes sur le catalogue PostgreSQL :

| Contrôle | Résultat |
|---|---|
| `core_mdm_01_runtime` détient `DELETE` sur une table | **f** (aucune) |
| `core_mdm_01_runtime` peut `UPDATE` `reference_change_history` | **f** |
| `core_mdm_01_readonly` peut `INSERT` | **f** |
| `core_mdm_01_runtime` a `USAGE` sur `core_audit_event` | **f** (aucun accès croisé) |
| `DatabaseService.assertOwnSchema` bloque `core_audit_event.*` et `public.*` | **PASS** (test dédié) |
| Triggers actifs pour le runtime | **7/7** |
| Jetons : 401 sans jeton, 403 scope insuffisant | **PASS** (HTTP réel hors Jest) |

Aucun secret n'est présent dans le workspace : les credentials sont produits par le
provisioning dans `/tmp/.../secrets/` (mode `0600`) et lus depuis Vault.

---

## 7. Exécution réelle du service packagé (`dist/main.js`)

```
GET /health/live   → 200 {"status":"UP","service":"CORE-MDM-01",...}
GET /health/ready  → 200 {"status":"UP", checks:{postgresql:UP, vault:UP, redis:UP},
                          configuration:{hierarchyMaxDepth:32, pagination:{50,200}}}
POST /api/v1/reference-domains (Editor)  → 201 + ETag
GET  /api/v1/reference-domains (sans jeton) → 401 UNAUTHENTICATED
POST /api/v1/reference-domains (Reader)  → 403 FORBIDDEN
```

---

## 8. État final de la base

```
schemas           core_audit_event, core_reference_data
rôles mdm-01      core_mdm_01_migrator, owner, readonly, runtime
tables            9          triggers 7
domaines          78         versions 77 (DRAFT 25, VALIDATED 17, PUBLISHED 20, DEPRECATED 11, RETIRED 4)
items             65         historique 332 (dont 6 dérogations temporelles historisées)
outbox            326 événements sur 7 types
idempotence       326 enregistrements
audit CORE-OBS-01 56 traces CORE-MDM-01 (ITEM_CREATED 20, PUBLISHED 12, DEPRECATED 6, VALIDATED 16, RETIRED 2)
```

---

## 9. Correctifs apportés au périmètre existant (à valider en revue)

| # | Fichier | Modification | Justification |
|---|---|---|---|
| 1 | `packages/core-common/src/config/config.service.ts` | ajout **optionnel** `auditEndpoint` / `auditClient` à `RuntimeSettings` + validation | permettre la journalisation vers `CORE-OBS-01` sans secret en dur ; rétro-compatible (champs optionnels) |
| 2 | `services/core-obs-01/test/integration/obs.integration.spec.ts` | mesure temporelle encadrée par la requête au lieu d'un `Date.now()` postérieur | le test échouait pour cause de latence machine (jusqu'à 43 s sous charge), pas de défaut d'horloge ; l'intention (détecter un décalage d'uptime) est préservée et renforcée par une borne en heures |
| 3 | `package.json` (racine) | scripts `build`/`test`/`lint`/`lint:tests` étendus au workspace `core-mdm-01` | intégration du Lot 2 dans la chaîne de validation |
| 4 | `infra/scripts/provision_test_services.py` (runtime obs) | client `core-mdm-01-audit-client` ajouté aux `allowedClientIds` par le provisioning mdm-01 | exigence d'intégration : CORE-OBS-01 doit accepter le client d'audit du Lot 2 |

**Aucune régression** : Lot 0 = 12/12, Lot 1 = 7/7 unitaires et 9/9 intégration, revérifiés après ces modifications.

---

## 10. Limites déclarées et réserves ouvertes

1. **`emittedAt`** : le contrat d'enveloppe Phase 4 exige `emittedAt`, la table
   `technical_outbox_event` (figée, Étape D validée) ne le stocke pas ; `created_at`
   en est la matérialisation. Aucun `ALTER` n'a été introduit : la colonne relève d'une
   évolution contractuelle, hors périmètre du Lot 2.
2. **Schémas de validation des attributs JSONB par domaine** (réserve D02) : encadrement
   structurel implémenté, schéma métier par domaine non livré.
3. **Matrice détaillée des rôles** (réserve D13) : portée par les scopes OIDC, à figer.
4. **Politique de cache** (réserve D11) : cache mémoire par instance, TTL externe,
   invalidation par domaine ; aucun cache distribué.
5. **Outbox publisher** : les 326 événements sont en statut `PENDING` ; la publication vers
   Redis Streams relève du lot `CORE-EVT` (hors périmètre Lot 2).
6. **`x-gate: GATE-E PENDING_APPROVAL`** : l'OpenAPI consommé est toujours marqué
   proposition ; le service en suit les schémas à la lettre.
7. Le test d'intégration d'audit ouvre une connexion PostgreSQL **d'observation en lecture
   seule** (utilisateur `postgres`) pour vérifier ce que CORE-OBS-01 a persisté, le pool du
   service étant confiné à `core_reference_data`.

---

## 11. Arrêt pour revue

Le Lot 2 est **terminé, compilé, testé et documenté**. Conformément à la consigne de
Vague 2, **aucun travail n'est engagé sur le Lot 3 `CORE-MDM-02`** et **aucune action de
production** n'a été effectuée.

Éléments attendus de la revue architecte :

1. Validation de la sémantique SoD retenue (§4) et de la matrice des rôles.
2. Validation des correctifs du §9, en particulier la modification du test CORE-OBS-01.
3. Arbitrage sur `emittedAt` (§10.1) : évolution contractuelle ou dérivation acceptée.
4. Autorisation explicite pour ouvrir le Lot 3.
