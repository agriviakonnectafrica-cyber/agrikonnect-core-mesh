# CORE-PHYSICAL-DESIGN-001 — CORE-INT-01 — `core_external_integration`

| Champ | Valeur |
|---|---|
| Référence | AGRIKONNECT-CORE-PHYSICAL-DESIGN-001 |
| Version | 1.0 — proposition Phase 2 |
| Statut | PROPOSED / PENDING_APPROVAL pour les choix ouverts |
| Service | CORE-INT-01 — External Integration Service |
| Composant | COMP-05 |
| Base physique cible | AGRIKONNECT_DB_02 |
| Schéma / propriétaire logique | core_external_integration |
| Périmètre | CORE-MESH exclusivement ; aucun objet métier des Blocs 1/2/3 |
| DDL associé | `DDL_PROPOSITION.sql` — NON EXÉCUTÉ |

> **STATUT : PROPOSED — PROPOSITION NON APPROUVÉE.** DDL non exécuté, migration non exécutée, aucun code de production. Aucune création de base, de schéma ou de rôle n'est réalisée par ce livrable. GATE-D, GATE-E et GATE-F restent requises selon leur objet.

## 1. Objet et limites

Définitions, configurations versionnées, transformations versionnées, exécutions et erreurs sans propriété des données métier.

Le dossier couvre **5 entités logiques** issues de l'ERD/du dictionnaire et **2 tables techniques proposées** (`technical_outbox_event`, `technical_schema_migration`). Les tables techniques ne sont pas comptées comme entités logiques validées et leur présence reste à arbitrer au GATE-C.

Les noms de colonnes absents des fiches sources et nécessaires à la conception sont explicitement identifiés comme ajouts dans les notes. Aucun texte intégral d'ADR n'est reconstitué. Les choix encore ouverts ne sont pas transformés en décisions approuvées.

## 2. Placement et évaluation DB-C01..DB-C09

| Critère | Intitulé | Évaluation | Lecture |
|---|---|---|---|
| DB-C01 | Propriété / bloc dominant | M (Bloc 2/3) | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C02 | Volume et volumétrie | M-É | Reprise de la matrice de placement ; hypothèse qualitative à confirmer, pas une mesure. |
| DB-C03 | Sensibilité / classification | M | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C04 | Disponibilité / RPO/RTO | M | Reprise de la matrice de placement ; hypothèse qualitative à confirmer, pas une mesure. |
| DB-C05 | Dépendances / proximité consommateurs | M | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C06 | Migration et isolation | M | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C07 | Volatilité / temporalité | M-É (exécutions) | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C08 | Cohérence transactionnelle | M | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C09 | Exploitation | M | Reprise de la matrice de placement ; hypothèse qualitative à confirmer, pas une mesure. |

Les évaluations F/M/É reprennent la matrice de placement. Elles décrivent un enjeu relatif, pas une mesure de production. Les définitions officielles détaillées des critères ne figurent pas dans le corpus joint ; la mission les déclare validés, tandis que `CORE-PHYSICAL-DB-MAP-001` les présente encore comme un cadre candidat. Cette divergence documentaire est conservée et signalée, sans bloquer la production des propositions.

## 3. Types, identifiants et conventions

- Identifiants techniques : `uuid`, générés en **UUIDv7 côté application**, sans `DEFAULT` en base (D01). Les références interservices restent des UUID/textes logiques sans FK.
- Instants : `timestamptz`, stockage et échanges en UTC (D03). Les dates d'effet sans heure utilisent `date` lorsque le modèle le justifie.
- Nommage : anglais, minuscules, `snake_case`, tables au singulier, PK `id`, préfixes `idx_`, `uq_`, `fk_`, `ck_` (D02). Le préfixe `technical_` identifie les tables techniques proposées.
- Montants : `numeric(19,4)` et devise en code à trois lettres, **PROPOSED** et subordonnés à RES-17. Aucun calcul monétaire en virgule flottante.
- JSONB : limité aux définitions, paramètres non secrets, snapshots, états et contextes explicitement décrits ; validation applicative et minimisation obligatoires. Les index GIN sont des options à mesurer, pas des obligations de production.
- Les valeurs de statuts reprises de l'ERD restent candidates. Les autres catalogues de statuts ne sont pas inventés.

## 4. Schéma physique proposé

### 4.1 Inventaire

| Table | Origine | Classification proposée | Rétention |
|---|---|---|---|
| integration_definition | Entité logique | Interne | Durée TBD (RES-08) |
| connector_configuration | Entité logique | Secret | Durée TBD (RES-08) |
| transformation_definition | Entité logique | Confidentiel | Durée TBD (RES-08) |
| integration_execution | Entité logique | Confidentiel | Exécutions et résultats minimisés : durée TBD (RES-08/RES-21). |
| integration_error | Entité logique | Confidentiel | Erreurs historisées ; durée TBD (RES-08/RES-21). |
| technical_outbox_event | Technique PROPOSED | Confidentiel | Lignes publiées : purge/archivage TBD (RES-08/RES-12) ; aucune durée fixée. |
| technical_schema_migration | Technique PROPOSED | Interne | Journal indépendant conservé pour traçabilité ; durée TBD (RES-08). |

### 4.2 Dictionnaire physique et contraintes

#### 1. `integration_definition` — INTEGRATION_DEFINITION

**Source :** ERD v1.1 §5.7 ; DICT-001 §4.7 ; GATE-A §3  
**Classification proposée :** Interne (matrice fine RES-13 à approuver)  
**Privilège runtime :** `rw` ; **append-only :** non  
**Rétention :** Durée TBD (RES-08)

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| integration_code | text | NOT NULL | — | — |
| integration_name | text | NOT NULL | — | — |
| integration_type | text | NOT NULL | — | — |
| external_system | text | NOT NULL | — | — |
| direction | text | NOT NULL | — | — |
| status | text | NOT NULL | — | — |
| created_at | timestamptz | NOT NULL | — | — |
| updated_at | timestamptz | NOT NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_integration_definition | id |
| UNIQUE | uq_integration_definition_integration_code | integration_code |
| CHECK | ck_integration_definition_direction | direction IN ('INBOUND','OUTBOUND','BIDIRECTIONAL') — Valeurs candidates à confirmer avec INT-01-D01. |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| — | — | Index de PK/UNIQUE seulement | — | — |

#### 2. `connector_configuration` — CONNECTOR_CONFIGURATION

**Source :** ERD v1.1 §5.7 ; DICT-001 §4.7 ; GATE-A §3  
**Classification proposée :** Secret (matrice fine RES-13 à approuver)  
**Privilège runtime :** `rw` ; **append-only :** non  
**Rétention :** Durée TBD (RES-08)

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| integration_definition_id | uuid | NOT NULL | — | — |
| configuration_code | text | NOT NULL | — | — |
| configuration_version | integer | NOT NULL | 1 | Ajout PROPOSED pour versionner la configuration exacte. |
| environment | text | NOT NULL | — | — |
| endpoint_reference | text | NOT NULL | — | — |
| credentials_reference | text | NOT NULL | — | — |
| configuration_parameters | jsonb | NOT NULL | '{}'::jsonb | — |
| status | text | NOT NULL | — | — |
| created_at | timestamptz | NOT NULL | — | — |
| updated_at | timestamptz | NOT NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_connector_configuration | id |
| FK intra-schéma | fk_connector_configuration_integration_definition | integration_definition_id → integration_definition(id) |
| UNIQUE | uq_connector_configuration_version | integration_definition_id, configuration_code, environment, configuration_version |
| UNIQUE | uq_connector_configuration_id_definition | id, integration_definition_id — Support de cohérence entre définition et configuration. |
| CHECK | ck_connector_configuration_version_positive | configuration_version > 0 |
| CHECK | ck_connector_configuration_no_inline_secret | NOT (configuration_parameters ?\| ARRAY['password','secret','token','private_key','client_secret']) |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| — | — | Index de PK/UNIQUE seulement | — | — |

Notes de conception :
- `configuration_version` est un ajout PROPOSED.
- Seules des références Vault sont conservées pour les credentials.

#### 3. `transformation_definition` — TRANSFORMATION_DEFINITION

**Source :** ERD v1.1 §5.7 ; DICT-001 §4.7 ; GATE-A §3  
**Classification proposée :** Confidentiel (matrice fine RES-13 à approuver)  
**Privilège runtime :** `rw` ; **append-only :** non  
**Rétention :** Durée TBD (RES-08)

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| integration_definition_id | uuid | NOT NULL | — | — |
| transformation_code | text | NOT NULL | — | — |
| transformation_version | text | NOT NULL | — | — |
| source_format | text | NOT NULL | — | — |
| target_format | text | NOT NULL | — | — |
| transformation_rules | jsonb | NOT NULL | — | — |
| status | text | NOT NULL | — | — |
| created_at | timestamptz | NOT NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_transformation_definition | id |
| FK intra-schéma | fk_transformation_definition_integration_definition | integration_definition_id → integration_definition(id) |
| UNIQUE | uq_transformation_definition_code_version | integration_definition_id, transformation_code, transformation_version |
| UNIQUE | uq_transformation_definition_id_integration | id, integration_definition_id — Support de cohérence avec l'exécution. |
| CHECK | ck_transformation_definition_rules_object | jsonb_typeof(transformation_rules) = 'object' |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| idx_transformation_definition_rules_jsonb | gin | transformation_rules | — | — |

#### 4. `integration_execution` — INTEGRATION_EXECUTION

**Source :** ERD v1.1 §5.7 ; DICT-001 §4.7 ; GATE-A §3  
**Classification proposée :** Confidentiel (matrice fine RES-13 à approuver)  
**Privilège runtime :** `rw` ; **append-only :** non  
**Rétention :** Exécutions et résultats minimisés : durée TBD (RES-08/RES-21).

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| integration_definition_id | uuid | NOT NULL | — | — |
| connector_configuration_id | uuid | NOT NULL | — | — |
| transformation_definition_id | uuid | NULL | — | Ajout PROPOSED pour matérialiser la relation ERD optionnelle. |
| execution_reference | text | NOT NULL | — | — |
| execution_status | text | NOT NULL | — | — |
| correlation_id | uuid | NOT NULL | — | — |
| requesting_service | text | NOT NULL | — | — |
| configuration_snapshot | jsonb | NOT NULL | — | Ajout PROPOSED : configuration non secrète exacte utilisée. |
| transformation_rules_snapshot | jsonb | NULL | — | Ajout PROPOSED : règles exactes utilisées si transformation. |
| result_summary | jsonb | NULL | — | Ajout PROPOSED : résumé minimisé, sans payload métier sensible. |
| queued_at | timestamptz | NOT NULL | — | Ajout PROPOSED pour matérialiser l'état QUEUED. |
| started_at | timestamptz | NULL | — | — |
| completed_at | timestamptz | NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_integration_execution | id |
| FK intra-schéma | fk_integration_execution_definition | integration_definition_id → integration_definition(id) |
| FK intra-schéma | fk_integration_execution_configuration_definition | connector_configuration_id, integration_definition_id → connector_configuration(id, integration_definition_id) |
| FK intra-schéma | fk_integration_execution_transformation_definition | transformation_definition_id, integration_definition_id → transformation_definition(id, integration_definition_id) |
| UNIQUE | uq_integration_execution_reference | execution_reference |
| CHECK | ck_integration_execution_status | execution_status IN ('QUEUED','RUNNING','SUCCEEDED','PARTIALLY_SUCCEEDED','FAILED','CANCELLED','RETRY_SCHEDULED') |
| CHECK | ck_integration_execution_transformation_pair | (transformation_definition_id IS NULL AND transformation_rules_snapshot IS NULL) OR (transformation_definition_id IS NOT NULL AND transformation_rules_snapshot IS NOT NULL) |
| CHECK | ck_integration_execution_times | (started_at IS NULL OR started_at >= queued_at) AND (completed_at IS NULL OR started_at IS NOT NULL AND completed_at >= started_at) |
| CHECK | ck_integration_execution_snapshot_no_inline_secret | NOT (configuration_snapshot ?\| ARRAY['password','secret','token','private_key','client_secret']) |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| idx_integration_execution_status_queued | btree | execution_status, queued_at | — | — |
| idx_integration_execution_correlation | btree | correlation_id | — | — |
| idx_integration_execution_definition | btree | integration_definition_id, queued_at | — | — |
| idx_integration_execution_configuration | btree | connector_configuration_id | — | — |
| idx_integration_execution_transformation | btree | transformation_definition_id | — | — |
| idx_integration_execution_result_jsonb | gin | result_summary | — | — |
| idx_integration_execution_connector_configuration_id_in_8cf5a2b | btree | connector_configuration_id, integration_definition_id | — | Index automatique proposé pour la clé étrangère. |
| idx_integration_execution_transformation_definition_id__212d322 | btree | transformation_definition_id, integration_definition_id | — | Index automatique proposé pour la clé étrangère. |

Notes de conception :
- Les snapshots de configuration/règles conservent la version exacte utilisée sans stocker de credential.
- La cohérence définition/configuration/transformation est garantie par FK composites intra-schéma.

#### 5. `integration_error` — INTEGRATION_ERROR

**Source :** ERD v1.1 §5.7 ; DICT-001 §4.7 ; GATE-A §3  
**Classification proposée :** Confidentiel (matrice fine RES-13 à approuver)  
**Privilège runtime :** `append` ; **append-only :** oui  
**Rétention :** Erreurs historisées ; durée TBD (RES-08/RES-21).

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| integration_execution_id | uuid | NOT NULL | — | — |
| error_code | text | NOT NULL | — | — |
| error_category | text | NOT NULL | — | — |
| error_message | text | NOT NULL | — | Message masqué et minimisé, sans secret. |
| retryable | boolean | NOT NULL | false | — |
| occurred_at | timestamptz | NOT NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_integration_error | id |
| FK intra-schéma | fk_integration_error_execution | integration_execution_id → integration_execution(id) |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| idx_integration_error_execution_occurred | btree | integration_execution_id, occurred_at | — | — |
| idx_integration_error_retryable | btree | retryable, occurred_at | — | — |

#### 6. `technical_outbox_event` — TECHNICAL_OUTBOX_EVENT

**Source :** Proposition technique D09/D08 — hors 30 entités logiques  
**Classification proposée :** Confidentiel (matrice fine RES-13 à approuver)  
**Privilège runtime :** `rw` ; **append-only :** non  
**Rétention :** Lignes publiées : purge/archivage TBD (RES-08/RES-12) ; aucune durée fixée.

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| event_type | text | NOT NULL | — | — |
| event_version | integer | NOT NULL | — | — |
| aggregate_type | text | NOT NULL | — | — |
| aggregate_id | uuid | NOT NULL | — | — |
| payload | jsonb | NULL | — | — |
| payload_reference | text | NULL | — | — |
| correlation_id | uuid | NOT NULL | — | — |
| causation_id | uuid | NULL | — | — |
| idempotency_key | text | NOT NULL | — | — |
| publication_status | text | NOT NULL | 'PENDING' | — |
| attempt_count | integer | NOT NULL | 0 | — |
| occurred_at | timestamptz | NOT NULL | — | — |
| available_at | timestamptz | NOT NULL | — | — |
| next_retry_at | timestamptz | NULL | — | — |
| published_at | timestamptz | NULL | — | — |
| created_at | timestamptz | NOT NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_technical_outbox_event | id |
| UNIQUE | uq_technical_outbox_event_idempotency | idempotency_key |
| CHECK | ck_technical_outbox_event_version_positive | event_version > 0 |
| CHECK | ck_technical_outbox_event_payload_choice | (payload IS NOT NULL AND payload_reference IS NULL) OR (payload IS NULL AND payload_reference IS NOT NULL) |
| CHECK | ck_technical_outbox_event_status | publication_status IN ('PENDING','PROCESSING','RETRY_SCHEDULED','PUBLISHED','DEAD_LETTER') |
| CHECK | ck_technical_outbox_event_attempt_count | attempt_count >= 0 |
| CHECK | ck_technical_outbox_event_publication | (publication_status = 'PUBLISHED' AND published_at IS NOT NULL) OR (publication_status <> 'PUBLISHED') |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| idx_technical_outbox_event_ready | btree | publication_status, available_at, occurred_at | published_at IS NULL | — |
| idx_technical_outbox_event_aggregate | btree | aggregate_type, aggregate_id, occurred_at | — | — |
| idx_technical_outbox_event_correlation | btree | correlation_id | — | — |
| idx_technical_outbox_event_payload_jsonb | gin | payload | — | — |

Notes de conception :
- Table technique PROPOSED pour atomicité état métier + événement.
- Le nombre de schémas où l'instancier est à confirmer au GATE-C ; le DDL type est fourni dans chaque dossier.
- Redis Streams transporte les messages, mais ne remplace pas l'atomicité transactionnelle de l'outbox.

#### 7. `technical_schema_migration` — TECHNICAL_SCHEMA_MIGRATION

**Source :** Proposition technique D11 — hors 30 entités logiques  
**Classification proposée :** Interne (matrice fine RES-13 à approuver)  
**Privilège runtime :** `migration` ; **append-only :** oui  
**Rétention :** Journal indépendant conservé pour traçabilité ; durée TBD (RES-08).

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| version | text | NOT NULL | — | — |
| checksum_sha256 | text | NOT NULL | — | — |
| description | text | NOT NULL | — | — |
| success | boolean | NOT NULL | — | — |
| applied_at | timestamptz | NOT NULL | — | — |
| applied_by | text | NOT NULL | — | — |
| execution_time_ms | bigint | NOT NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_technical_schema_migration | id |
| UNIQUE partiel | uq_technical_schema_migration_version_success | version WHERE success — Une version réussie unique ; les tentatives échouées restent historisées. |
| CHECK | ck_technical_schema_migration_checksum | checksum_sha256 ~ '^[0-9a-f]{64}$' |
| CHECK | ck_technical_schema_migration_execution_time | execution_time_ms >= 0 |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| idx_technical_schema_migration_applied | btree | applied_at | — | — |

Notes de conception :
- Journal indépendant par service, sans accès depuis les autres schémas.
- Structure à adapter à l'outil de migration choisi avant GATE-D ; l'outil reste TBD.

### 4.3 DDL

Le fichier `DDL_PROPOSITION.sql` contient les rôles, le schéma, les tables, contraintes, index, triggers et privilèges. Il est un support de revue et ne doit pas être présenté comme une migration prête à exécuter. Les noms d'objets de plus de 63 octets sont raccourcis avec un suffixe SHA-1 de sept caractères par le générateur documentaire afin d'éviter les collisions de troncature PostgreSQL.

## 5. Index et partitionnement

Les index de clés étrangères, de recherche et de files temporelles sont proposés dans le DDL. Les index GIN JSONB sont explicitement optionnels et doivent être justifiés par des requêtes mesurées. **Aucun partitionnement initial n'est retenu** : RES-08/RES-10 ne fournissent ni volumétrie ni durée validée.

Pour les tables temporelles à forte croissance, un partitionnement ultérieur par intervalle de temps est un candidat. Il nécessitera une nouvelle revue : dans PostgreSQL, les contraintes uniques d'une table partitionnée doivent inclure la clé de partition, ce qui peut entrer en tension avec une PK `id` globale. Aucun changement de PK ni seuil de partition n'est décidé ici.

## 6. Rôles, comptes techniques et privilèges

| Rôle proposé | Connexion | Responsabilité / limite |
|---|---|---|
| core_int_01_owner | NOLOGIN | Propriétaire des objets ; aucun accès interactif. |
| core_int_01_migrator | LOGIN / NOINHERIT | Compte CI technique, SET ROLE owner, migrations après GATE-D. |
| core_int_01_runtime | LOGIN / NOINHERIT | Compte applicatif, DML minimal, aucun DELETE. |
| core_int_01_readonly | NOLOGIN | Groupe de lecture optionnel ; attribution nominative et temporaire après approbation. |

- `core_int_01_owner` possède le schéma et les objets. `core_int_01_migrator` est le seul compte de déploiement de schéma, après GATE-D, via `SET ROLE`.
- `core_int_01_runtime` ne reçoit que `USAGE` sur `core_external_integration` et les privilèges table par table du DDL. Il ne reçoit **aucun DELETE**, aucun droit sur un autre schéma et aucun privilège d'administration.
- `core_int_01_readonly` est un groupe `NOLOGIN`, sans compte humain partagé. La lecture par défaut est limitée aux tables classées Public/Interne. Les tables Confidentiel/Secret exigent une habilitation spécifique approuvée, limitée dans le temps et tracée (D19/RES-14).
- Aucun mot de passe n'apparaît dans le DDL. Les identifiants techniques sont stockés dans HashiCorp Vault, séparés par environnement, avec rotation/révocation.
- Les tables append-only refusent `UPDATE` et `DELETE` par privilèges **et** par triggers de défense en profondeur. Le runtime n'a aucun droit sur `technical_schema_migration`.
- RLS n'est ni activée ni créée. Aucun `tenant_id`, aucune policy et aucun contexte tenant ne sont proposés (RES-09).

## 7. Migrations Expand/Contract — description NON exécutée

| Champ | Proposition |
|---|---|
| Propriétaire | CORE-INT-01 / core_int_01_owner |
| Journal | core_external_integration.technical_schema_migration, indépendant, SHA-256 et tentatives historisées |
| Outil | TBD avant GATE-D ; le DDL reste une proposition SQL indépendante de l'ORM |
| Ordre des objets | rôles/schéma → tables parentes → tables enfants → index → triggers → privilèges → outbox |
| Transaction | Une transaction par lot cohérent de migration, si l'outil retenu le permet |
| Retour arrière | Roll-forward privilégié ; aucun script destructif automatique ; restauration D12 pour incident majeur |
| Approbation | GATE-C pour la conception, GATE-D pour DDL/migrations, GATE-F pour l'implémentation |

### 7.1 Expand

1. Après autorisations, bootstrap des rôles par le DBA et création du schéma par son propriétaire.
2. Création du journal de migration puis des tables parentes et enfants. Tous les objets sont nouveaux dans cette première proposition : aucun verrou sur une table métier existante n'est anticipé.
3. Création des contraintes et index, puis des triggers append-only/immutabilité et des privilèges minimaux.
4. Création de la table d'outbox technique si son instanciation est approuvée. L'écriture métier et l'outbox devront être atomiques dans une même transaction locale.
5. Vérifications isolées : UUIDv7 applicatif, UTC, contraintes, refus des mutations historiques, absence de droits croisés, restauration et reprise.
6. Toute reprise de données éventuelle est réalisée par le seul service propriétaire, par lots idempotents et sans requête SQL vers un autre schéma. Aucune reprise n'est décrite comme exécutée.

### 7.2 Contract

Aucune phase Contract destructive n'est prévue dans cette version initiale. Toute suppression ou transformation future suivra : ajout du nouvel objet → double écriture/lecture si nécessaire → backfill contrôlé → bascule → observation → retrait explicitement approuvé au GATE-D. Les versions publiées et les historiques ne seront pas supprimés silencieusement.

### 7.3 Points propres au service

- Ordre : définition → configuration/transformation → exécution → erreur.
- Les snapshots sont calculés dans la transaction de création de l'exécution ; aucune lecture SQL croisée n'est nécessaire.


## 8. Volumétrie, classification et rétention

Classification dominante proposée : **Confidentiel**. Cette proposition applique le cadre à quatre niveaux (public / interne / confidentiel / secret), sans clore la matrice détaillée RES-13. Les payloads, contextes et snapshots doivent être minimisés ; les secrets, mots de passe, tokens et clés privées sont interdits en base.

La volumétrie reste qualitative. Aucun volume, RPO/RTO, seuil de performance, délai de purge ou fréquence de test n'est chiffré. Les durées de rétention, règles d'archivage et suppressions exceptionnelles sont **TBD (RES-08)**. La stratégie technique de sauvegarde/PITR et de HA reste soumise à D12/D13 et aux validations opérationnelles, sans objectif chiffré inventé.

## 9. Vérifications obligatoires de conception

| Contrôle | Résultat documentaire | Statut |
|---|---|---|
| Deux bases physiques seulement | AGRIKONNECT_DB_02 ; aucun CREATE DATABASE et aucune troisième base | VERIFIED (statique) |
| FK interschéma/interbase | Aucune ; toutes les FK du DDL référencent le même schéma | VERIFIED (statique) |
| Accès SQL croisé | Aucun privilège accordé hors schéma ; références externes sans FK | VERIFIED (statique) |
| Isolation propriétaire/migrations | Rôles, schéma et journal indépendants par service | PROPOSED |
| Mono-tenant | Zéro tenant_id, zéro RLS, zéro policy | VERIFIED (statique) |
| PK id | Toutes les tables possèdent id uuid PK sans DEFAULT | VERIFIED (statique) |
| UTC | Tous les instants utilisent timestamptz | VERIFIED (statique) |
| Secrets | Références Vault seulement ; contrôles JSON de premier niveau, validation applicative requise | PROPOSED |
| Exécution SQL | Non réalisée : interdite avant GATE-D | BLOCKED |
| Tests sur PostgreSQL isolé | Non réalisés : à planifier après autorisation | BLOCKED |

## 10. Points ouverts et décisions nécessaires

| Référence | Point à arbitrer / limite conservée |
|---|---|
| RES-21 | Contrats connecteurs, moteur de transformation, idempotence et planification : PENDING_APPROVAL. |
| INT-01-D04 | Versionnement des configurations : `configuration_version` et snapshots proposés. |
| INT-01-D12 | Rétention des payloads/exécutions : aucune durée ou taille n'est fixée. |
| RES-08/RES-10 | Volumétrie et partitionnement : évaluations qualitatives seulement ; aucun seuil inventé. |
| RES-08 | Durées de rétention/archivage/purge : TBD ; aucune durée chiffrée. |
| RES-10 | Volumes, SLO et seuils de performance : TBD ; partitionnement initial non retenu. |
| GATE-C | Le présent dossier et son DDL sont PROPOSED ; aucun statut APPROVED n'est auto-attribué. |

## 11. Traçabilité

Sources principales : `CORE-PHASE0-GATEA-001`, `CORE-TECH-FOUNDATIONS-001`, `CORE-PHYSICAL-DB-MAP-001`, `AGRIKONNECT-CORE-ERD-001 v1.1`, `AGRIKONNECT-CORE-DICT-001`, `AGRIKONNECT-CORE-TECH-DECISION-REGISTER-001`, `CORE-TECH-D01..D20`, mission Phase 2 validée. Les sources ne sont ni réécrites ni remplacées par ce dossier.

**Arrêt de phase :** ce dossier ne déclenche ni GATE-C automatique, ni Phase 3 OpenAPI, ni Phase 4 JSON Schema, ni DDL/migration, ni implémentation.
