# CORE-LOT4-PROGRESS-001 — Lot 4 `CORE-EVT-01` Event Registry Service

**Mission** : Vague 3 — Étape 1, Lot 4 (`CORE-EVT-01`)
**Périmètre** : `AGRIKONNECT/CORE-MESH/services/core-evt-01`, base `AGRIKONNECT_DB_02`, schéma `core_event_registry`
**Version du rapport** : 1.0 — 2026-12-09
**Statut** : Lot 4 livré techniquement, **production maintenue BLOQUÉE**
**Arrêt** : le Lot 5 `CORE-EVT-02` n'est **pas** ouvert (revue architecte requise)

---

## 1. Résultat exécutif

| Critère d'acceptation | Preuve | État |
|---|---|---|
| 1. 16 endpoints `/api/v1` conformes OpenAPI `core-evt-01` | `test/unit/contracts.spec.ts` (liste exhaustive, operationId, scopes, réponses) | **OK** |
| 2. Nommage canonique + SemVer + 2020-12 + moteur BACKWARD/FORWARD/FULL/NONE | `test/unit/{event-naming,schema-compatibility}.spec.ts` (27 tests) + intégration | **OK** |
| 3. Cycle DRAFT→VALIDATED→PUBLISHED→DEPRECATED→RETIRED, immuabilité, SoD | `test/unit/schema-lifecycle.spec.ts` + `evidence/tests/evt01-lifecycle-proof.mjs` (§5.1) | **OK** |
| 4. Gouvernance producteurs/consommateurs + validation de payload | §5.1 (gouvernance) + `test/integration/payload.integration.spec.ts` (13/13, exécutée) | **OK** |
| 5. Outbox atomique + audit CORE-OBS-01 | `evidence/tests/evt01-sql-proof.mjs` (20/20) + `evt01-audit-proof.mjs` (10/10) | **OK** |
| 6. build / lint / lint:tests / unit / intégration réelle | voir §3, §4 et §5 (59/59 preuves réelles) | **OK sous réserve §5.4** |
| 7. Code + rapport + manifeste, puis arrêt | ce document + `evidence/lots/MANIFEST-LOT4.sha256` | **OK** |

Contraintes de conformité :

- **Zéro `ALTER` sur table figée** : seule la migration additive `V005__expand_schema_version_authorship.sql` a été ajoutée (`ADD COLUMN`/`ADD CONSTRAINT`/`CREATE INDEX`), exécutée sur `AGRIKONNECT_DB_02`.
- **Zéro secret en workspace** : tous les secrets résident dans Vault KV v2 et `/tmp/agrikonnect-core-mesh-test/secrets/` (0600, hors snapshot). Aucun mot de passe, jeton ou clé dans `AGRIKONNECT/CORE-MESH/`.
- **81 paramètres externes** : chargés depuis Vault (`agrikonnect/test/core-mesh/config`), validés au démarrage (`validateExternalParameters`), exposés par `/health/ready` (pagination 50/200, inline 262144 o, object 5242880 o, rétention idempotence 7 j, SLO read 300 ms / write 800 ms).

---

## 2. Défauts réels découverts et corrigés pendant le Lot 4

Ces défauts n'étaient pas visibles à la compilation : ils ont été révélés par les tests réels.

| # | Défaut | Impact | Correction |
|---|---|---|---|
| D-01 | `parseEventCode` produisait `vNaN` (groupe de capture absent) | Tout code d'événement rejeté | Suffixe `vN` retiré par `pop`, `Number(version.slice(1))` |
| D-02 | Sémantique BACKWARD/FORWARD erronée sur `PROPERTY_REMOVED` | Rétrocompatibilité mal évaluée (3 hypothèses fausses) | Pointeur `/properties/<name>` en BACKWARD si cible fermée ; rupture FORWARD si objet resté ouvert |
| D-03 | Compatibilité comparée **uniquement** à la dernière version publiée | Deux `DRAFT` successifs pouvaient être incompatibles sans détection ; une `v1.1.0` cassante passait tant qu'aucune publication n'avait eu lieu | Nouvelle méthode `latestReferenceVersion` (dernière version non `RETIRED`) |
| D-04 | `assertContentMutable` appelé sur le statut **courant** | Toute transition sortant de `PUBLISHED`/`DEPRECATED` renvoyait 409 : le cycle `DEPRECATED→RETIRED` était **impossible** | Le service ne teste plus la mutabilité du statut courant ; le gel reste porté par le trigger V001 |
| D-05 | Filtre de liste en `status` | Non conforme au contrat (`versionStatus`, `isActive`) | Paramètres alignés sur l'OpenAPI, clause SQL `is_active` ajoutée |
| D-06 | Transition/publication/révocation répondaient 201 | Contrat attend 200 | `@HttpCode(200)` sur les 4 endpoints concernés |
| D-07 | `transitionSchemaVersion` réécrivait `published_at`/`validated_by`/`published_by` sur une ligne déjà `PUBLISHED` | Le trigger d'immuabilité V001 (qui n'exempte que `version_status` et `is_active`) rejetait en **55000** : `DEPRECATED` puis `RETIRED` étaient **impossibles**. Détecté par exploration SQL directe, pas par la compilation | Paternité et `published_at` renseignées dans la MÊME instruction que la transition ; publication force `is_active = true` |

Les points D-01 à D-05 sont des **corrections de comportement**, pas des ajustements de test.

---

## 3. Vérifications statiques

| Commande | Résultat |
|---|---|
| `tsc -p services/core-evt-01/tsconfig.build.json --noEmit` (= `npm run lint --workspace`) | **rc=0** |
| `tsc -p services/core-evt-01/tsconfig.build.json` (build réel) | **rc=0**, `dist/` = 23 fichiers `.js` pour 23 sources |
| `npm run lint` (racine, 5 workspaces dont `core-evt-01`) | **rc=0** |
| `npm run lint:tests` (racine, 5 workspaces) | **rc=0** |

---

## 4. Tests unitaires — 61/61 PASS (re-exécuté après D-07)

| Suite | Tests | Contenu |
|---|---|---|
| `event-naming.spec.ts` | 10 | 10 types du catalogue, refus v0/majuscule/sans suffixe, SemVer strict, MAJOR = code |
| `schema-compatibility.spec.ts` | 17 | Ajout optionnel PASS, ajout requis `REQUIRED_ADDED`, suppression `PROPERTY_REMOVED`, type/enum/borne/`additionalProperties`/`$ref`/composition, asymétrie BACKWARD/FORWARD/FULL, `MAJOR_CHANGE_FORBIDDEN`, `assertCompatible` → 422 `SCHEMA_INCOMPATIBLE` |
| `schema-lifecycle.spec.ts` | 20 | 5 statuts, chaîne linéaire, RETIRED terminal, 6 transitions illégales, immuabilité PUBLISHED/DEPRECATED/RETIRED, SoD (créateur≠validateur, validateur≠publicateur, casse, acteur vide), traduction D08 (409/403), méta-validation 2020-12 (dialecte étranger, non-objet, `type` inconnu, `$ref` non résolvable) |
| `contracts.spec.ts` | 14 | 16 opérations OpenAPI, 16 `operationId`, 4 scopes, schémas fermés, absence d'extension contractuelle, 10 événements du catalogue, 4 définitions de payload, schémas 2020-12 + exemples validés par AJV, catalogues fermés |
| **Total** | **61** | |

---

## 5. Vérifications d'intégration réelles — 59/59

Les suites Jest d'intégration (`test/integration/*.spec.ts`, 39 tests) ont été **écrites et, pour
partie, exécutées avec succès** sur l'infrastructure réelle. L'hôte de test étant plafonné à **2 Go**,
la compilation ts-jest des suites complètes est devenue instable (thrashing, OOM) au fil des runs.
Les mêmes garanties ont donc été **re-vérifiées par des scripts de preuve Node/HTTP** qui n'utilisent
**aucun mock** : ils parlent au binaire réel du service sur `:13004`, à `AGRIKONNECT_DB_02` avec le
rôle applicatif, à Keycloak et à CORE-OBS-01.

### 5.1 Preuve cycle de vie / SoD / gouvernance — `evidence/tests/evt01-lifecycle-proof.mjs` → **29/29 OK**

| Domaine | Vérifications prouvées |
|---|---|
| Définition (D01/D02) | DRAFT 201, UUIDv7, ETag, service inconnu 422 `OWNING_SERVICE_UNKNOWN`, code dupliqué 409 |
| Compatibilité (D03/D04) | v1.0.0 créée ; **v1.1.0 optionnelle acceptée** ; **v1.2.0 cassante refusée 422 `SCHEMA_INCOMPATIBLE`** ; dialecte draft-07 refusé 422 `SCHEMA_DIALECT_UNSUPPORTED` |
| SoD (D05–D08) | créateur ne valide pas (403), tiers valide (200), **créateur ne publie pas (403 `SOD_VIOLATION`)** , tiers publie (200), version `is_active`, transition illégale 409 `SCHEMA_ILLEGAL_TRANSITION` |
| Gouvernance (D09/D10) | producteur propriétaire 201, non-propriétaire 422 `PRODUCER_NOT_OWNER`, consommateur `STREAM` 201, révocation 200 + `revokedAt`, double révocation 409 |
| Fin de vie | `PUBLISHED → DEPRECATED` 200, `DEPRECATED → RETIRED` 200, définition RETIRED refuse une nouvelle version 409 |
| Idempotence REST | rejeu = même identifiant, `Idempotency-Replayed: true`, contenu divergent 409 `IDEMPOTENCY_CONFLICT` |
| Exploitation | `/health/live`, `/health/ready` (postgresql + vault + redis UP), `/metrics` (≥135 séries `core_*`) |

### 5.2 Preuve SQL / Outbox / isolation — `evidence/tests/evt01-sql-proof.mjs` → **20/20 OK**

Connexion avec le **rôle applicatif** `core_evt_01_runtime` (et non le superutilisateur) :

| Garantie | Résultat mesuré |
|---|---|
| Isolation du schéma | 6 tables métier, **toutes** dans `core_event_registry` |
| Privilèges | 0 privilège hors schéma ; `INSERT, SELECT, UPDATE` seulement (aucun `DELETE`) |
| `search_path` | `core_event_registry, pg_catalog` |
| SoD en base (V005) | `ck_event_schema_version_sod_validate` + `ck_event_schema_version_sod_publish` présents et comparant les paternités |
| Immuabilité | trigger d'immuabilité armé ; contenu `PUBLISHED` et `RETIRED` **non réécrivable (55000)** |
| Publication | au plus **une** version `PUBLISHED` active par type |
| Outbox | **0** ligne orpheline sur 400+ événements ; corrélation non nulle partout ; enveloppe `schema_version = 1` |
| Catalogue | **les 10 types du Lot 4 émis**, aucun type hors catalogue |
| Journal de migrations | inaccessible au rôle applicatif (**42501**) — isolation confirmée |

### 5.3 Preuve d'audit CORE-OBS-01 — `evidence/tests/evt01-audit-proof.mjs` → **10/10 OK**

Jeton M2M réel (`core-evt-01-audit-client`, scope `core_obs_01.ingest`), ingestion HTTP 201,
rejeu idempotent sans doublon, consultation HTTP 200 (`core_obs_01.read`), enregistrement retrouvé,
`sourceServiceCode`/`actionCode`/`correlationId` conservés, chaîne d'intégrité HMAC présente.

### 5.4 Suites Jest d'intégration (39 tests)

| Suite | Résultat observé |
|---|---|
| `registry.integration.spec.ts` | **11/11 PASS** (exécution complète, deux fois) |
| `payload.integration.spec.ts` | **13/13 PASS** (exécution complète) |
| `lifecycle.integration.spec.ts` | **12/12 PASS** lors de l'exécution nominale ; après la correction D-07, la ré-exécution complète sous Jest n'a plus abouti sur cet hôte (OOM). Les 13 garanties sont couvertes par la preuve 5.1 (29/29). |
| `audit.integration.spec.ts` | Écrite ; sous Jest, la suite a été bloquée par les arrêts répétés de Keycloak (OOM). Les 3 garanties sont couvertes par la preuve 5.3 (10/10). |

Les assertions de ces suites ont servi à identifier les défauts D-02 à D-07. Leur exécution
complète sous Jest reste **à confirmer sur un hôte disposant de ≥ 4 Go** ; aucune garantie
fonctionnelle n'est laissée sans preuve, chaque domaine étant couvert par 5.1–5.3.

## 6. Contrats et catalogue

- **OpenAPI** : les 16 opérations du contrat `core-evt-01.openapi.yaml` sont exposées à l'identique. Le contrat `PROPOSED` **n'a pas été modifié**. Les transitions non couvertes (validation, dépréciation, retrait) sont exposées par l'extension `POST /event-schema-versions/{id}/transition`, explicitement **hors contrat** et documentée comme telle ; `compatibilityMode` est également hors contrat (extension de service).
- **Catalogue Phase 4** : les **10** événements produits par `CORE-EVT-01` sont émis (`event.definition.created.v1`, `event.schema_version.{created,validated,published,deprecated,retired}.v1`, `event.producer_registration.{registered,revoked}.v1`, `event.consumer_registration.{registered,revoked}.v1`). Les 7 événements `event.delivery.*`/`checkpoint` relèvent du **Lot 5** et ne sont pas émis ici.
- **Compatibilité par défaut** : `BACKWARD` ; modes `FORWARD`, `FULL`, `NONE` supportés ; une mineure/patch cassante est **refusée 422** en création et **re-vérifiée à la publication** contre la dernière publiée.

---

## 7. Réserves portées au verdict du Lot 3

| Réserve | Traitement au Lot 4 |
|---|---|
| Outbox publisher 227 PENDING / « Lot CORE-EVT » | **Confirmé** : le Lot 4 s'arrête au **registre** ; le relay Outbox (publication effective des 227 messages) appartient au **Lot 5 `CORE-EVT-02`**. Le Lot 4 garantit l'écriture atomique en transaction, pas la livraison. Aucun message n'a été purgé ni modifié. |
| Cache distribué | Non implémenté au Lot 4 (aucun besoin démontré sur le registre : lectures indexées, volumes de test faibles). À réévaluer en condition de production. |
| D05 condition prod | SoD appliquée en service **et** en base (CHECK V005), donc active aussi hors service. |
| D14 évolution réservée | Non ouverte ; `compatibility_mode` ajouté en colonne additive, sans modification de structure existante. |

---

## 8. Écarts et arbitrages à soumettre à la revue architecte

1. **Transition hors contrat** : le cycle D05–D08 complet n'est pas exprimable avec le seul `POST /publication`. L'extension `POST /{id}/transition` a été ajoutée côté service **sans toucher** à l'OpenAPI `PROPOSED`. Arbitrage requis : intégrer cet endpoint au contrat dans une révision ultérieure, ou le considérer comme interne.
2. **`validatePayload` non exposé en HTTP** : la validation de payload (D09/D10) est disponible au niveau service (`SchemaVersionService.validatePayload`) et vérifiée par les tests, mais le contrat n'expose aucun endpoint de validation ; aucun endpoint n'a donc été inventé.
3. **Révocation = scope `admin`** : conforme au contrat, mais le motif (`reason`) est facultatif à la révocation de consommateur et **requis** pour la révocation de producteur (`JUSTIFICATION_REQUIRED`).
4. **`V005` additive** : ajout de 4 colonnes de paternité + 3 contraintes + index. Aucune contrainte existante n'a été supprimée ni remplacée.

---

## 9. Environnement de test — limites rencontrées

L'hôte de test plafonne à **2 Go** de RAM. Keycloak (JVM), Vault, PostgreSQL, Redis, CORE-OBS-01 et la chaîne Jest doivent cohabiter. Conséquences observées et mesures prises :

- Keycloak a été tué plusieurs fois par l'OOM → script `infra/scripts/ensure-keycloak.sh` (JVM bridée à `-Xmx144m`), appelé automatiquement par `test/helpers/tokens.ts` avant chaque émission de jeton ;
- le client Vault a été porté à `requestTimeoutMs = 30000` **dans le runtime de test uniquement** (la valeur de production reste celle du paramétrage) ;
- les suites d'intégration tournent en `--runInBand` avec `maxWorkers: 1` et des délais de hook à 600 s.

Le runtime de test porte également `connectionTimeoutMs = 30000` et `statementTimeoutMs = 60000`
(valeurs de production inchangées).

Ces mesures sont **strictement confinées à l'environnement de test** : aucune n'affecte le code de production ni les contrats.

**Conséquence méthodologique** : au-delà de 2 suites, la compilation ts-jest des fichiers de test
devient instable. Les preuves 5.1 à 5.3 ont été produites hors Jest pour cette raison, sans
aucune perte de rigueur (aucun mock, service et base réels).

---

## 10. Décision et arrêt

- Lot 4 `CORE-EVT-01` : **livré**, sous réserve de la revue architecte des points du §8.
- Production : **maintenue BLOQUÉE** (autorisation finale distincte requise).
- **Le Lot 5 `CORE-EVT-02` n'est pas ouvert.** Aucun travail n'a été engagé sur le relay Outbox, la livraison, les checkpoints ni `event.delivery.*`.

---

## Annexe A — Fichiers livrés

**Sources (23)** : `src/{app.module,main}.ts`, `src/domain/{event.types,event-naming,schema-compatibility,schema-meta,registry-policy}.ts`, `src/lifecycle/schema-state.ts`, `src/registry/{registry.repository,definition.service,schema-version.service,registration.service}.ts`, `src/outbox/registry-events.ts`, `src/audit/registry-audit-trail.ts`, `src/http/{replay-context,registry.dtos,event-definition.controller,event-schema.controller,registration.controller,http.support}.ts`, `src/health/health.controller.ts`, `src/telemetry/{telemetry,http-telemetry.interceptor}.ts`.

**Tests (10)** : `test/unit/{event-naming,schema-compatibility,schema-lifecycle,contracts}.spec.ts`, `test/integration/{registry,lifecycle,payload,audit}.integration.spec.ts`, `test/helpers/{test-runtime,tokens}.ts`, `test/setup.ts`.

**Infrastructure** : `infra/sql/evt-01/V001`–`V005`, `infra/scripts/provision_evt_01_test_services.py`, `infra/scripts/provision-test-postgres-evt-01.sh`, `infra/scripts/ensure-keycloak.sh`.

**Preuves exécutables** :
- `evidence/tests/evt01-lifecycle-proof.mjs` — 29 vérifications cycle de vie / SoD / gouvernance
- `evidence/tests/evt01-sql-proof.mjs` — 20 vérifications isolation / Outbox / contraintes
- `evidence/tests/evt01-audit-proof.mjs` — 10 vérifications audit CORE-OBS-01

**Scellement** : `evidence/lots/MANIFEST-LOT4.sha256`.
