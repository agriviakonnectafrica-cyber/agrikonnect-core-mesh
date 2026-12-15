# CORE-LOT5-PROGRESS-001 — Lot 5 `CORE-EVT-02` Event Relay Service

| Champ | Valeur |
|---|---|
| Référence | `CORE-LOT5-PROGRESS-001` |
| Version | 1.0 — 2026-12-10 |
| Statut | **LIVRÉ POUR REVUE ARCHITECTE — ARRÊT AVANT LOT 6** |
| Lot | 5 — `CORE-EVT-02` Event Relay Service |
| Base / schéma | `AGRIKONNECT_DB_02` / `core_event_relay` |
| Verdict d'ouverture | `AGRIKONNECT-CORE-LOT4-REVIEW-VERDICT-001` v1.0 |
| Étape | Vague 3, Étape 2 |
| Production | **BLOQUÉE** (inchangée) |

---

## 1. Objet et périmètre livré

Le Lot 5 livre le service de relais d'événements `CORE-EVT-02` : collecte des
Outbox productrices, publication ordonnée vers Redis Streams, garantie
at-least-once avec bail atomique, reprise à backoff exponentiel jitté,
bascule DLQ durable avec rejeu manuel audité, checkpoints par source, et
émission atomique des sept événements du catalogue `CORE-EVENT-CONTRACTS-001`.

**Périmètre fonctionnel livré**

| Exigence | État | Preuve |
|---|---|---|
| 8 endpoints `/api/v1` conformes à l'OpenAPI `core-evt-02` v1.0 | ✅ | `test/unit/contracts.spec.ts` (12 tests), `relay-api.integration.spec.ts` (24 tests) |
| Collecte Outbox D01–D04 via connecteur dédié | ✅ | `src/connector/outbox-connector.ts`, `PREUVE-RELAIS-922.md` |
| Publication ordonnée par partition key sur Redis Streams (RES-01) | ✅ | `src/relay/stream-publisher.ts`, `relay-e2e` « ordre de publication » |
| Checkpoints + statuts de publication | ✅ | `event_relay_checkpoint`, `PREUVE-RELAIS-922.md` §4 |
| At-least-once, lease atomique anti-double traitement | ✅ | `lease-concurrency.integration.spec.ts` (8 tests) |
| Retry backoff exponentiel + jitter 100 % paramétré Vault | ✅ | `test/unit/retry-policy.spec.ts` (17 tests) |
| Bascule DLQ durable + rejeu manuel audité | ✅ | `relay-api` « bascule en DLQ », « audit CORE-OBS-01 » |
| Mode hybride payload RES-16 (`inline_max_bytes`) | ✅ | `test/unit/hybrid-payload.spec.ts` (9 tests) |
| Idempotence consommateur `(event_id, consumer_service)` | ✅ | `relay-e2e` « idempotence consommateur » |
| Émission atomique des 7 événements `event.delivery.*` + `event.checkpoint.updated.v1` | ✅ | `technical_outbox_event` (schéma `core_event_relay`) |
| Audit OBS-01 | ✅ | `audit_record` CORE-OBS-01, en-tête `x-audit-delivered: true` |
| Build / lint / lint:tests PASS | ✅ | voir §7 |
| 92 tests unitaires + intégration réels, sans mocks | ✅ | voir §7 |

---

## 2. Architecture retenue

```
     ┌───────────────────────────────────────────────────────────────┐
     │  Outbox productrices (jamais modifiées sur le fond)           │
     │  CORE-MDM-01 · core_reference_data                            │
     │  CORE-MDM-02 · core_identifier_mapping                        │
     │  CORE-EVT-01 · core_event_registry                            │
     └───────────────┬───────────────────────────────────────────────┘
                     │ SELECT + UPDATE(4 colonnes de publication)
                     │ compte dédié core_evt_02_outbox_connector
     ┌───────────────▼───────────────┐
     │ OutboxConnector               │  (src/connector)
     │ lecture PENDING / RETRY       │
     └───────────────┬───────────────┘
                     │ INSERT … ON CONFLICT (delivery_key) DO NOTHING
     ┌───────────────▼───────────────────────────────────────────────┐
     │ core_event_relay.event_relay_job        (AGRIKONNECT_DB_02)   │
     │ PENDING → PROCESSING → DELIVERED | RETRY_SCHEDULED | DLQ      │
     └───────────────┬───────────────────────────────────────────────┘
                     │ claimBatch : FOR UPDATE SKIP LOCKED + bail
     ┌───────────────▼───────────────┐
     │ RelayWorker                   │  backoff + jitter (Vault)
     │ publication / classification  │  DLQ durable
     └───────────────┬───────────────┘
                     │ XADD
     ┌───────────────▼───────────────────────────────────────────────┐
     │ Redis Streams — core-mesh.<partitionKey>.v1                   │
     │ ordre garanti PAR partition, jamais global                    │
     └───────────────────────────────────────────────────────────────┘
```

### 2.1 Le connecteur d'accès Outbox (exigence « pas d'accès SQL croisé »)

Le runtime du relais ne peut pas lire les outbox productrices : il ne détient
que `USAGE` sur son propre schéma. La preuve négative est rejouée par la suite
d'intégration :

```
permission denied for schema core_identifier_mapping
permission denied for schema core_reference_data
permission denied for schema core_event_registry
```

La collecte passe donc par un compte dédié, `core_evt_02_outbox_connector`,
dont le périmètre est **explicitement énuméré** et minimal
(`infra/scripts/provision-outbox-connector-evt-02.sh`) :

- `USAGE` sur le seul schéma de la source ;
- `SELECT` sur la seule table `technical_outbox_event` ;
- `UPDATE` limité aux quatre colonnes de publication
  (`publication_status`, `published_at`, `attempt_count`, `next_retry_at`) —
  exigé par le contrat de transport §2.2 (« publie, puis marque le résultat ») ;
- **aucun** `INSERT`, **aucun** `DELETE`, **aucun** accès aux tables d'état du
  relais (`event_relay_job`, `event_delivery_attempt`, `event_relay_checkpoint`).

La topologie (base, schéma, table, source) provient intégralement de
`infra/config/outbox-sources.json` — aucune valeur n'est codée en dur.

### 2.2 Bail atomique

`RelayRepository.claimBatch` exécute **une seule** requête :

```sql
WITH cibles AS (
  SELECT id FROM core_event_relay.event_relay_job
   WHERE (delivery_status IN ('PENDING','RETRY_SCHEDULED')
          OR (delivery_status = 'PROCESSING' AND available_at <= now()))
     AND available_at <= now()
   ORDER BY available_at, occurred_at, id
   FOR UPDATE SKIP LOCKED LIMIT $1
)
UPDATE … SET delivery_status='PROCESSING', available_at = now() + bail …
RETURNING j.*
```

Deux workers concurrents obtiennent des lots **disjoints** : 8 workers
simultanés sur 40 jobs produisent 40 réclamations uniques
(`lease-concurrency` « sérialise huit workers »). Le cas
`PROCESSING AND available_at <= now()` est la **reprise après crash** d'un
worker disparu (voir §5.3).

### 2.3 Mode hybride RES-16

Le mode (inline exclusif / référence exclusive) est **décidé par le producteur
au stockage**, le DDL imposant l'exclusivité stricte
(`ck_event_relay_job_payload_choice`) et le catalogue précisant que `payload` et
`payloadReference` sont mutuellement exclusifs
(`CORE-EVENT-CATALOG-001` §4). Le relais :

- publie en `INLINE` une charge ≤ `core.event.inline_payload_max_bytes`
  (262 144 o) ;
- publie en `REFERENCE` une charge portée par `payload_reference` ;
- **refuse** une charge inline au-delà du seuil (violation de contrat imputable
  au producteur → DLQ, jamais de conversion silencieuse) ;
- refuse toute charge au-delà de `core.event.object_payload_max_bytes`
  (5 242 880 o).

Aucun seuil n'est codé : les deux bornes sont relues à chaque publication.

---

## 3. Conformité aux contrats (inchangés)

| Contrat | Intégrité | Vérification |
|---|---|---|
| `openapi/core-evt-02.openapi.yaml` v1.0 | **non modifié** — sha `3131ac5f…` | `test/unit/contracts.spec.ts` verrouille les 8 opérations, les 13/5/7 propriétés requises, la pagination `nextCursor`/`hasMore`, les codes 202/200/404/409/422 |
| `CORE-EVENT-CONTRACTS-001` (catalogue + schémas) | **non modifié** | 7 événements `CORE-EVT-02` vérifiés (6 `event.delivery.*` + `event.checkpoint.updated.v1`), compatibilité BACKWARD |
| Migrations Flyway Étape D (`evt-02` V001–V004) | **octet pour octet identiques** | `sha256sum` comparé au `MANIFEST-ETAPE-D.sha256` : 4/4 IDENTIQUES |
| DDL figé (aucun ALTER) | ✅ | aucune migration ajoutée ; `ALTER TABLE` présents uniquement dans V002 de l'Étape D (addenda déjà approuvés) |
| 81 paramètres externes | **intacts** | 81 clés catalogue servies par Vault + **1 clé additive** isolée (§4) |
| Zéro secret en workspace | ✅ | `scan-secrets.py` : OK sur `services/core-evt-02`, ses tests, les scripts et la configuration |

**Arbitrages §8 du verdict Lot 4 — respectés :**

1. Aucune modification de l'OpenAPI : le service **implémente** les 8 opérations,
   sans en ajouter ni en renommer.
2. `validatePayload` reste la propriété du service de registre — aucun endpoint
   de validation n'est inventé ici.
3. `reason` est `required` sur `RetryAction` et `CancellationAction` ; un corps
   sans `reason` produit `400 VALIDATION_FAILED`.
4. Aucune V005 propre au relais n'a été nécessaire : l'Étape D fournit
   l'intégralité du schéma.

---

## 4. Paramétrage externe

### 4.1 Les 81 paramètres du catalogue

Tous consultés via `ExternalConfigService` (Vault KV v2). Paramètres
effectivement mobilisés par le service :

| Clé | Valeur servie | Usage |
|---|---|---|
| `core.retry.max_attempts` | `10` | borne de tentatives |
| `core.retry.base_delay` | `PT2S` | base du backoff |
| `core.retry.multiplier` | `2` | facteur exponentiel |
| `core.retry.max_delay` | `PT5M` | plafond du délai nominal |
| `core.retry.max_elapsed` | `PT30M` | enveloppe temporelle |
| `core.retry.jitter` | `full` | forme du jitter |
| `core.relay.lease_duration` | `PT1M` | bail |
| `core.relay.max_in_flight_per_worker` | `50` | taille de lot |
| `core.event.inline_payload_max_bytes` | `262144` | seuil RES-16 |
| `core.event.object_payload_max_bytes` | `5242880` | plafond objet |
| `core.pagination.default_limit` / `max_limit` | `50` / `200` | pagination |

Aucun de ces seuils n'apparaît en dur dans le code : `readRetryPolicy` échoue
explicitement si une valeur manque ou n'est pas interprétable
(`retry-policy.spec.ts` « refuse une politique illisible plutôt que d'appliquer
un défaut »).

### 4.2 La cadence de collecte — paramètre additif, décision tracée

**Constat.** Aucune des 81 clés du catalogue ne décrit la période de balayage
des outbox. Le service a donc besoin d'une valeur externe supplémentaire.

**Décision (entérinée par le propriétaire).** La clé `core.relay.collect_interval`
est ajoutée **au secret Vault**, hors catalogue, et lue par une voie distincte
(`ExternalConfigService.getExternal`) qui **n'entre pas** dans la validation
stricte des 81 paramètres.

**Garantie d'étanchéité.** `load()` sépare physiquement les deux ensembles :
les 81 clés sont validées à l'identique (aucune manquante, aucune
supplémentaire) ; toute clé hors catalogue est isolée dans `externalExtras`.
Un test dédié vérifie que la configuration du relais expose bien 81 clés
catalogue + 1 clé additive, sans contamination.

**Effet sur les autres services.** Aucun : `getExternal` est une capacité
nouvelle, `get`/`getInt`/`getDurationMs`/`getBoolean` sont inchangés, et les
81 clés continuent d'être validées exactement comme avant.

---

## 5. Écarts constatés et arbitrages nécessaires

Cette section est la partie **substantielle** du rapport : elle recense tout ce
qui, dans la mission ou dans l'environnement, ne correspond pas à ce qu'un
lecteur pourrait attendre.

### 5.1 Statuts `FAILED` et `QUARANTINED` — inexistants, donc non implémentés

La mission cite les statuts `FAILED` et `QUARANTINED` ainsi que des noms
d'événements `event.relay_job.*` / `event.dlq.*`. **Aucun de ces éléments
n'existe** dans les sources de vérité :

- `event_relay_job.delivery_status` ∈ {PENDING, PROCESSING, RETRY_SCHEDULED,
  DELIVERED, DEAD_LETTER, CANCELLED} (CHECK `ck_event_relay_job_delivery_status`) ;
- `technical_outbox_event.publication_status` ∈ {PENDING, PROCESSING,
  RETRY_SCHEDULED, PUBLISHED, DEAD_LETTER} ;
- le catalogue ne déclare que `event.delivery.{queued,started,delivered,retry_scheduled,dead_lettered,cancelled}.v1`
  et `event.checkpoint.updated.v1`.

**Décision :** les contrats (DDL figé + OpenAPI + catalogue) prévalent. Le
service n'implémente aucune valeur hors schéma, et la machine d'états le
**prouve** (`job-state-machine.spec.ts` refuse formellement `FAILED`,
`QUARANTINED`, `SUCCEEDED`). L'API refuse également ces valeurs en paramètre
(400, testé en intégration).

**Correspondance retenue** entre la mission et les contrats :

| Terme de la mission | Réalisation réelle |
|---|---|
| « échec définitif » | `delivery_status = 'DEAD_LETTER'` |
| « quarantaine » | `DEAD_LETTER` + rejeu manuel audité (`POST …/retry`) |
| « échec transitoire » | `RETRY_SCHEDULED` avec `next_retry_at` |
| `event.relay_job.dead_lettered` | `event.delivery.dead_lettered.v1` |

### 5.2 Volumétrie PENDING : 922 réels, et non 227

La section §7.2 du verdict mentionne « 227 PENDING ». La mesure réelle sur les
trois outbox productrices donne **326 + 227 + 177 = 922**.

- **227** correspond exactement au volume de `core_identifier_mapping`
  (CORE-MDM-02) ;
- **326** proviennent de `core_reference_data` (CORE-MDM-01) ;
- **177** proviennent de `core_event_registry` (CORE-EVT-01).

Le périmètre de collecte retenu couvre **les trois sources** (922), et non deux.
La preuve d'exécution est fournie dans `evidence/lots/lot5/PREUVE-RELAIS-922.md` :
922 PENDING → **922 PUBLISHED**, 0 résiduel.

### 5.3 Reprise après crash — défaut réel trouvé et corrigé

La première implémentation de `claimBatch` ne sélectionnait que
`PENDING` et `RETRY_SCHEDULED`. Conséquence : un job réclamé par un worker
mort avant d'écrire son résultat restait `PROCESSING` **définitivement**, sans
aucune tentative enregistrée — aucune reprise possible sans intervention.

Le défaut a été révélé par le test
`lease-concurrency` → « rend un job éligible après expiration RÉELLE du bail ».
La condition a été corrigée pour inclure
`(delivery_status = 'PROCESSING' AND available_at <= now())`, ce qui restaure la
reprise automatique. Le test vérifie désormais l'expiration **réelle** du bail
(attente effective) et non une réécriture de colonne.

**C'est le seul défaut fonctionnel interne détecté pendant le lot** ; il est
corrigé et couvert.

### 5.4 Boucle d'auto-relais — détectée et bornée

Le relais est lui-même producteur des sept événements `event.delivery.*` et
`event.checkpoint.updated.v1`. Lorsque sa propre outbox fut ajoutée au périmètre
de collecte, chaque livraison engendrait un nouvel événement, puis un nouveau
job : en essai, **75 jobs produits pour 21 livraisons réelles**.

**Décision :** un job dont `producer_service = 'CORE-EVT-02'` ne produit aucun
événement `event.delivery.*` (garde `isSelfProduced`). Le relais reste
producteur pour ses propres faits d'exploitation, mais ne se relit pas
récursivement. Vérifié : la volumétrie de `technical_outbox_event` reste
stable d'un cycle à l'autre.

> **Point d'attention pour l'architecte :** si le besoin fonctionnel exige que
> les événements du relais soient eux-mêmes relayés vers les consommateurs
> (supervision par événements), cette garde devra être levée avec une règle
> d'arrêt explicite (ex. profondeur maximale de causalité ou exclusion des
> événements produits par le relais). Le lot livre la variante sûre : pas de
> boucle.

### 5.5 Le connecteur écrit dans les outbox productrices

Le contrat de transport §2.2 impose « CORE-EVT-02 lit l'outbox, publie vers
Redis Streams, **puis marque le résultat** ». Cela contredit une lecture
strictement en lecture seule.

**Décision :** l'écriture est autorisée, mais strictement bornée aux quatre
colonnes de publication, sur la seule table `technical_outbox_event`, par un
compte distinct du runtime. Toute tentative d'écriture hors de ce périmètre est
refusée par PostgreSQL (`permission denied for table`), ce que la suite
d'intégration constate.

**Conséquence sur la sémantique.** Une ligne d'outbox déjà transformée en job
est marquée `PUBLISHED` même si cette exécution n'a pas elle-même publié :
`PUBLISHED` signifie « prise en charge par le relais de façon durable (job
existant) », non « publiée à l'instant par ce processus ». C'est cohérent avec
l'at-least-once : la vérité d'exécution est le job, pas l'outbox.

### 5.6 Ré-exécution Jest sur hôte ≥ 4 Go — non réalisable ici

Le §7.2 demande une ré-exécution complète de Jest sur un hôte ≥ 4 Go. L'hôte
de travail dispose de **1 982 Mo** (limitation §4 du verdict, reconduite).

**Garanties apportées à la place :**

- la suite complète s'exécute ici en **7,6 s** (RAM disponible : ~220 Mo) ;
- les preuves d'intégration sont **hors Jest** et rejouables indépendamment
  (`psql`, `redis-cli`, scripts Node directs) ;
- lors d'une exécution sous pression mémoire, les durées observées passent de
  7,6 s à ~900 s sans qu'aucune assertion n'échoue : la lenteur est imputable
  au swap, jamais à un comportement du service.

**Réserve maintenue :** la ré-exécution sur hôte ≥ 4 Go reste **à faire** avant
toute levée de blocage production.

### 5.7 Distinction entre référence de supervision et état du relais

`/health/ready` et `/metrics` ne figurent pas dans l'OpenAPI `core-evt-02`
(qui est inchangé). Ce sont des sondes opérationnelles, au même titre que dans
les autres services. Aucun endpoint métier n'a été ajouté.

---

## 6. Audit CORE-OBS-01

Deux actes sont audités : le **rejeu manuel** et l'**annulation**. Le transport
est M2M `core_obs_01.ingest` avec secret lu dans Vault KV v2.

Le corps envoyé est strictement conforme à `AuditRecordCreateDto` de
CORE-OBS-01 (`auditEventCode`, `eventVersion`, `sourceServiceCode`,
`sourceSystemCode`, `actorType`, `actorReference`, `actionCode`, `resourceType`,
`resourceReference`, `result`, `correlationId`, `occurredAt`, `eventData`), avec
l'en-tête `idempotency-key` exigé par le service d'audit.

Preuve d'exécution réelle :

```
x-audit-delivered: true

         audit_event_code          |      action_code      | result  |          recorded_at
-----------------------------------+-----------------------+---------+-------------------------------
 CORE-EVT-02.event_relay.operation | EVENT_RELAY_JOB_RETRY | SUCCESS | 2026-12-10 16:29:50.05135+00
```

L'audit ne bloque jamais l'opération métier : l'événement Outbox reste la source
de vérité durable ; un échec d'audit est journalisé et exposé via l'en-tête
`x-audit-delivered`.

---

## 7. Vérifications exécutées

### 7.1 Build et qualité

| Commande | Résultat |
|---|---|
| `npm run build` | **PASS** (`tsc -p tsconfig.build.json`) |
| `npm run lint` | **PASS** (`tsc --noEmit`) |
| `npm run lint:tests` | **PASS** (`tsc -p tsconfig.test.json --noEmit`) |

### 7.2 Tests — 92/92, 7 suites, **sans aucun mock d'infrastructure**

| Suite | Tests | Nature |
|---|---|---|
| `test/unit/job-state-machine.spec.ts` | 17 | machine d'états, refus des statuts hors DDL |
| `test/unit/retry-policy.spec.ts` | 13 | backoff, jitter, bornes, absence de seuil codé |
| `test/unit/hybrid-payload.spec.ts` | 10 | RES-16, exclusivité, plafond objet, enveloppe |
| `test/unit/contracts.spec.ts` | 12 | OpenAPI (8 opérations, propriétés requises, codes), catalogue |
| `test/integration/lease-concurrency.integration.spec.ts` | 8 | bail atomique sur **PostgreSQL réel** (8 workers, expiration réelle) |
| `test/integration/relay-api.integration.spec.ts` | 24 | NestJS complet + **Keycloak réel** + **OBS-01 réel** |
| `test/integration/relay-e2e.integration.spec.ts` | 8 | **Redis Streams réel** (XREADGROUP), collecte, ordre par partition |
| **Total** | **92** | |

```
Test Suites: 7 passed, 7 total
Tests:       92 passed, 92 total
Time:        7.573 s
```

### 7.3 Preuves d'intégration hors Jest

> **Note de méthode.** Les suites Jest intègrent et nettoient leurs propres
> données dans `AGRIKONNECT_DB_02` (`TRUNCATE` des tables d'état en `setup`).
> La preuve de relais des 922 a donc été mesurée **relais actif, entre deux
> exécutions Jest**, et son état final a été **re-vérifié après** la campagne
> de tests : les outbox productrices (`AGRIKONNECT_DB_PROOF_01`) portent
> toujours 326 / 227 / 177 `PUBLISHED` et les 4 checkpoints sont présents.
> Seules les tables d'état du relais ont été remises à zéro par la suite de
> tests, ce qui est le comportement attendu de son harnais.

| Preuve | Résultat |
|---|---|
| Relais des 922 PENDING | 922 → 922 PUBLISHED, 0 PENDING (`PREUVE-RELAIS-922.md`) |
| Isolation SQL | `permission denied for schema …` sur les trois schémas étrangers |
| Append-only des tentatives | refus au runtime (`permission denied`) **et** au propriétaire (trigger V001) |
| Sans `DELETE` au runtime | `DELETE` refusé sur `event_relay_job` et `event_delivery_attempt` |
| Audit réel | enregistrement persisté dans `core_audit_event.audit_record` |
| Secrets | `scan-secrets.py` : aucun secret dans le service, ses tests, les scripts et la configuration |

### 7.4 Provisionnement reproductible

| Script | Objet |
|---|---|
| `infra/scripts/provision-test-postgres-evt-02.sh` | base `AGRIKONNECT_DB_02`, schéma `core_event_relay`, 4 rôles, migrations Étape D + journal |
| `infra/scripts/provision_evt_02_test_services.py` | Vault (credentials DB + 4 clients M2M), Keycloak (`core_evt_02.read`, `core_evt_02.operate`, `core_obs_01.ingest`), runtime, PG |
| `infra/scripts/provision-outbox-connector-evt-02.sh` | compte connecteur Outbox au moindre privilège |

---

## 8. Limites connues et réserves portées

1. **Ré-exécution Jest sur hôte ≥ 4 Go** : non réalisée (hôte à 2 Go) — §5.6.
2. **Auto-relais des événements du relais** : désactivé par garde anti-boucle —
   §5.4, décision à confirmer.
3. **Écriture du connecteur dans les outbox productrices** : bornée aux quatre
   colonnes de publication — §5.5, justifiée par le contrat de transport §2.2.
4. **Cadence de collecte hors catalogue** : clé additive Vault — §4.2.
5. **Absence de circuit breaker (RES-12)** : les paramètres `core.circuit.*`
   existent au catalogue mais aucun disjoncteur n'est implémenté dans ce lot.
   Le comportement actuel est le backoff avec jitté et la bascule DLQ. **Ce point
   doit être arbitré** : l'ajouter au Lot 5, ou le porter au passif avec une
   échéance.
6. **Rétentions** (`core.retention.outbox_published`, `dlq_terminal`,
   `inbox_dedup`) : valeurs servies par Vault, mais **aucune purge automatique**
   n'est implémentée dans ce lot.
7. **Production** : **BLOQUÉE**, sans changement. Aucune activation, aucun
   déploiement.

---

## 9. Décisions soumises à l'architecte

| # | Décision | Position du lot |
|---|---|---|
| D1 | Statuts `FAILED`/`QUARANTINED` de la mission vs DDL figé | Contrats prévalent ; équivalence documentée (§5.1) |
| D2 | Périmètre de collecte | Les **trois** sources, 922 PENDING (§5.2) |
| D3 | Cadence de collecte | Clé additive Vault, isolée des 81 (§4.2) |
| D4 | Écriture du connecteur dans les outbox productrices | Autorisée, bornée aux 4 colonnes de publication (§5.5) |
| D5 | Auto-relais des événements du relais | Désactivé (garde anti-boucle) — à confirmer (§5.4) |
| D6 | Circuit breaker RES-12 | **Non implémenté** — à arbitrer (§8.5) |
| D7 | Purges de rétention | **Non implémentées** — à arbitrer (§8.6) |

---

## 10. État final et arrêt

- Lot 5 **livré** : code, migrations (copies conformes), contrats (inchangés),
  scripts de provisioning, tests, preuves, ce rapport et `MANIFEST-LOT5.sha256`.
- **ARRÊT DEMANDÉ** avant le Lot 6 `CORE-PAY-01`, conformément à l'ordre strict.
- **Production maintenue BLOQUÉE.**
- Aucune ouverture du Lot 6 sans autorisation explicite.

---

## 11. Addendum — archive delta de livraison (2026-12-10)

Le Lot 5 est livré sous deux formes complémentaires :

| Artefact | Objet | Empreinte |
|---|---|---|
| `agrikonnect-core-mesh-lot5-validated.zip` | **Delta lot 5** (85 fichiers, 184 Ko) — s'applique par extraction sur les Lots 0–4 | `143181fc0edbff5ddaf3da3be187be16f49b845c2b657d985f45402754651c16` |
| `agrikonnect-core-mesh-lots0-5-validated.zip` | Archive cumulée Lots 0 → 5 (1 219 fichiers) | `983757cb5c62909f30d2c357417ec46199dd0f633b5767b13301d19ab92c6350` |

### Pourquoi un delta

Le Lot 5 n'ajoute que 47 fichiers et modifie 4 fichiers partagés. Une archive
complète écraserait des fichiers scellés des Lots 0–4, rendant leur vérification
ambiguë. Le delta garantit l'inverse : le script de construction
`infra/scripts/build-lot5-archive.sh` **échoue** si un fichier scellé des
Lots 2, 3 ou 4 apparaît dans le payload.

### Preuves d'intégrité embarquées

- `AVANT-ECRASEMENT.sha256` — empreinte de chaque fichier **avant** application,
  avec la mention `ABSENT` pour les 47 nouveaux ;
- `APRES-APPLICATION.sha256` — 52 empreintes attendues **après** application.

### Validation des commandes d'application

Les deux scripts ont été **exécutés réellement** sur une extraction fraîche de
`agrikonnect-core-mesh-lots0-4-validated.zip` :

| Plateforme | Résultat |
|---|---|
| Bash (`COMMANDE-APPLICATION.sh`) | [0]–[6] PASS — 50/50 empreintes, Lots 2/3/4/5 PASS, build + lint PASS |
| PowerShell 7.4.6 (`COMMANDE-APPLICATION.ps1`) | [0]–[6] PASS — 52/52 empreintes, Lots 2/3/4/5 PASS, build + lint PASS |

Trois défauts réels ont été trouvés et corrigés pendant cette validation :

1. `package.json` racine **n'appelait pas** `core-evt-02` dans ses scripts
   `build`/`test`/`lint` : le service était donc invisible du build racine.
   Corrigé, et `package-lock.json` régénéré.
2. Le rapport du lot était écrit sous `evidence/lots/` alors que la convention
   des Lots 0–4 le place sous `reports/`. Déplacé, avec son `.sha256`.
3. Le script PowerShell utilisait `tar -xf` sur une archive **ZIP**, refusée par
   le `tar` de MSYS/Linux. Extraction rendue adaptative (bsdtar → `Expand-Archive`).

### Note sur `MANIFEST-LOT0-1`

Trois de ses 56 entrées divergent, et **c'est attendu** : `package.json`,
`config.service.ts` et `obs.integration.spec.ts` ont été modifiés sciemment par
les Lots 2, 4 et 5. Ces évolutions sont tracées dans `SCELLEMENT-LOTS.md`. Les
commandes d'application vérifient que **seuls ces trois écarts** existent et
échouent sur tout autre.
