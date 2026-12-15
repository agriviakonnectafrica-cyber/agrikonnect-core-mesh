# CORE-PHYSICAL-DESIGN-001 — CORE-OBS-01 — `core_audit_event`

| Champ | Valeur |
|---|---|
| Référence | AGRIKONNECT-CORE-PHYSICAL-DESIGN-001 |
| Version | 1.0 — proposition Phase 2 |
| Statut | PROPOSED / PENDING_APPROVAL pour les choix ouverts |
| Service | CORE-OBS-01 — Audit Event Service |
| Composant | COMP-06 |
| Base physique cible | AGRIKONNECT_DB_01 |
| Schéma / propriétaire logique | core_audit_event |
| Périmètre | CORE-MESH exclusivement ; aucun objet métier des Blocs 1/2/3 |
| DDL associé | `DDL_PROPOSITION.sql` — NON EXÉCUTÉ |

> **STATUT : PROPOSED — PROPOSITION NON APPROUVÉE.** DDL non exécuté, migration non exécutée, aucun code de production. Aucune création de base, de schéma ou de rôle n'est réalisée par ce livrable. GATE-D, GATE-E et GATE-F restent requises selon leur objet.

## 1. Objet et limites

Traces append-only, contextes minimisés et contrôles d'intégrité sur enregistrement ou lot.

Le dossier couvre **3 entités logiques** issues de l'ERD/du dictionnaire et **2 tables techniques proposées** (`technical_outbox_event`, `technical_schema_migration`). Les tables techniques ne sont pas comptées comme entités logiques validées et leur présence reste à arbitrer au GATE-C.

Les noms de colonnes absents des fiches sources et nécessaires à la conception sont explicitement identifiés comme ajouts dans les notes. Aucun texte intégral d'ADR n'est reconstitué. Les choix encore ouverts ne sont pas transformés en décisions approuvées.

## 2. Placement et évaluation DB-C01..DB-C09

| Critère | Intitulé | Évaluation | Lecture |
|---|---|---|---|
| DB-C01 | Propriété / bloc dominant | M (Bloc 3) | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C02 | Volume et volumétrie | M-É | Reprise de la matrice de placement ; hypothèse qualitative à confirmer, pas une mesure. |
| DB-C03 | Sensibilité / classification | É (append-only sensible) | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C04 | Disponibilité / RPO/RTO | M | Reprise de la matrice de placement ; hypothèse qualitative à confirmer, pas une mesure. |
| DB-C05 | Dépendances / proximité consommateurs | É (tous services) | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C06 | Migration et isolation | F | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C07 | Volatilité / temporalité | F (append-only) | Placement validé par la mission ; conception détaillée PROPOSED. |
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
| audit_record | Entité logique | Secret | Append-only ; durée, archivage et suppression exceptionnelle TBD (RES-08/RES-13/RES-22). |
| audit_context | Entité logique | Secret | Contextes append-only et minimisés ; durée TBD (RES-08/RES-13). |
| audit_integrity_check | Entité logique | Secret | Contrôles historisés ; durée TBD (RES-08/RES-22). |
| technical_outbox_event | Technique PROPOSED | Secret | Lignes publiées : purge/archivage TBD (RES-08/RES-12) ; aucune durée fixée. |
| technical_schema_migration | Technique PROPOSED | Interne | Journal indépendant conservé pour traçabilité ; durée TBD (RES-08). |

### 4.2 Dictionnaire physique et contraintes

#### 1. `audit_record` — AUDIT_RECORD

**Source :** ERD v1.1 §5.8 ; DICT-001 §4.8 ; GATE-A §3.4/§3.6  
**Classification proposée :** Secret (matrice fine RES-13 à approuver)  
**Privilège runtime :** `append` ; **append-only :** oui  
**Rétention :** Append-only ; durée, archivage et suppression exceptionnelle TBD (RES-08/RES-13/RES-22).

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| audit_event_code | text | NOT NULL | — | — |
| event_version | text | NOT NULL | — | — |
| source_service_code | text | NOT NULL | — | — |
| source_system_code | text | NOT NULL | — | — |
| actor_type | text | NOT NULL | — | — |
| actor_reference | text | NOT NULL | — | — |
| action_code | text | NOT NULL | — | — |
| resource_type | text | NOT NULL | — | — |
| resource_reference | text | NOT NULL | — | — |
| result | text | NOT NULL | — | — |
| reason_code | text | NULL | — | — |
| correlation_id | uuid | NOT NULL | — | — |
| causation_id | uuid | NULL | — | — |
| event_data | jsonb | NULL | — | Conservé du DICT en option ; PENDING_APPROVAL minimisation OBS-01. |
| occurred_at | timestamptz | NOT NULL | — | — |
| recorded_at | timestamptz | NOT NULL | — | — |
| integrity_hash | text | NULL | — | Candidat ; algorithme et chaînage non tranchés (RES-22). |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_audit_record | id |
| CHECK | ck_audit_record_recorded_after_occurrence | recorded_at >= occurred_at |
| CHECK | ck_audit_record_event_data_object | event_data IS NULL OR jsonb_typeof(event_data) = 'object' |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| idx_audit_record_occurred | btree | occurred_at | — | — |
| idx_audit_record_recorded | btree | recorded_at | — | — |
| idx_audit_record_source_action | btree | source_service_code, action_code, occurred_at | — | — |
| idx_audit_record_resource | btree | resource_type, resource_reference, occurred_at | — | — |
| idx_audit_record_actor | btree | actor_type, actor_reference, occurred_at | — | — |
| idx_audit_record_correlation | btree | correlation_id | — | — |
| idx_audit_record_causation | btree | causation_id | — | — |
| idx_audit_record_event_data_jsonb | gin | event_data | — | — |

Notes de conception :
- PK physique imposée : `id`, remplaçant l'ancien libellé logique `audit_record_id` (GATE-A/D02).
- `event_data` reste optionnel et PENDING_APPROVAL pour la minimisation ; secrets, mots de passe et tokens interdits.
- Aucune unicité d'audit_event_code : il s'agit d'un code de type d'événement, pas de l'identité d'une occurrence.

#### 2. `audit_context` — AUDIT_CONTEXT

**Source :** ERD v1.1 §5.8 ; DICT-001 §4.8 ; GATE-A §3.4/§3.6  
**Classification proposée :** Secret (matrice fine RES-13 à approuver)  
**Privilège runtime :** `append` ; **append-only :** oui  
**Rétention :** Contextes append-only et minimisés ; durée TBD (RES-08/RES-13).

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| audit_record_id | uuid | NOT NULL | — | — |
| context_type | text | NOT NULL | — | — |
| context_data | jsonb | NOT NULL | — | — |
| context_reference | text | NULL | — | — |
| created_at | timestamptz | NOT NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_audit_context | id |
| FK intra-schéma | fk_audit_context_audit_record | audit_record_id → audit_record(id) |
| CHECK | ck_audit_context_data_object | jsonb_typeof(context_data) = 'object' |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| idx_audit_context_record_created | btree | audit_record_id, created_at | — | — |
| idx_audit_context_type | btree | context_type, created_at | — | — |
| idx_audit_context_data_jsonb | gin | context_data | — | — |

#### 3. `audit_integrity_check` — AUDIT_INTEGRITY_CHECK

**Source :** ERD v1.1 §5.8 ; DICT-001 §4.8 ; GATE-A §3.4/§3.6  
**Classification proposée :** Secret (matrice fine RES-13 à approuver)  
**Privilège runtime :** `append` ; **append-only :** oui  
**Rétention :** Contrôles historisés ; durée TBD (RES-08/RES-22).

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| check_scope_type | text | NOT NULL | — | Valeurs RECORD/BATCH proposées ; RES-22 reste ouvert. |
| audit_record_id | uuid | NULL | — | Nullable pour un contrôle de lot ; FK intra-schéma seulement si renseigné. |
| scope_reference | text | NULL | — | — |
| check_type | text | NOT NULL | — | — |
| check_status | text | NOT NULL | — | — |
| expected_integrity_reference | text | NULL | — | — |
| actual_integrity_reference | text | NULL | — | — |
| failure_reason | text | NULL | — | — |
| checked_at | timestamptz | NOT NULL | — | — |
| checker_reference | text | NOT NULL | — | — |
| correlation_id | uuid | NOT NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_audit_integrity_check | id |
| FK intra-schéma | fk_audit_integrity_check_audit_record | audit_record_id → audit_record(id) |
| CHECK | ck_audit_integrity_check_scope | (check_scope_type = 'RECORD' AND audit_record_id IS NOT NULL) OR (check_scope_type = 'BATCH' AND scope_reference IS NOT NULL) — Structure 1:N conditionnelle GATE-A ; valeurs de scope proposées, RES-22 non fermé. |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| idx_audit_integrity_check_record | btree | audit_record_id, checked_at | — | — |
| idx_audit_integrity_check_scope | btree | check_scope_type, scope_reference, checked_at | — | — |
| idx_audit_integrity_check_status | btree | check_status, checked_at | — | — |
| idx_audit_integrity_check_correlation | btree | correlation_id | — | — |

Notes de conception :
- PK `id` (D02), et non `integrity_check_id`.
- Cardinalité AUDIT_RECORD 1:N AUDIT_INTEGRITY_CHECK : `audit_record_id` est nullable pour un lot et FK vers `audit_record(id)` lorsqu'il est renseigné.
- Les types de scope RECORD/BATCH sont PROPOSED ; le mécanisme cryptographique, l'ancrage et les clés restent RES-22.

#### 4. `technical_outbox_event` — TECHNICAL_OUTBOX_EVENT

**Source :** Proposition technique D09/D08 — hors 30 entités logiques  
**Classification proposée :** Secret (matrice fine RES-13 à approuver)  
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

#### 5. `technical_schema_migration` — TECHNICAL_SCHEMA_MIGRATION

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
| core_obs_01_owner | NOLOGIN | Propriétaire des objets ; aucun accès interactif. |
| core_obs_01_migrator | LOGIN / NOINHERIT | Compte CI technique, SET ROLE owner, migrations après GATE-D. |
| core_obs_01_runtime | LOGIN / NOINHERIT | Compte applicatif, DML minimal, aucun DELETE. |
| core_obs_01_readonly | NOLOGIN | Groupe de lecture optionnel ; attribution nominative et temporaire après approbation. |

- `core_obs_01_owner` possède le schéma et les objets. `core_obs_01_migrator` est le seul compte de déploiement de schéma, après GATE-D, via `SET ROLE`.
- `core_obs_01_runtime` ne reçoit que `USAGE` sur `core_audit_event` et les privilèges table par table du DDL. Il ne reçoit **aucun DELETE**, aucun droit sur un autre schéma et aucun privilège d'administration.
- `core_obs_01_readonly` est un groupe `NOLOGIN`, sans compte humain partagé. La lecture par défaut est limitée aux tables classées Public/Interne. Les tables Confidentiel/Secret exigent une habilitation spécifique approuvée, limitée dans le temps et tracée (D19/RES-14).
- Aucun mot de passe n'apparaît dans le DDL. Les identifiants techniques sont stockés dans HashiCorp Vault, séparés par environnement, avec rotation/révocation.
- Les tables append-only refusent `UPDATE` et `DELETE` par privilèges **et** par triggers de défense en profondeur. Le runtime n'a aucun droit sur `technical_schema_migration`.
- RLS n'est ni activée ni créée. Aucun `tenant_id`, aucune policy et aucun contexte tenant ne sont proposés (RES-09).

## 7. Migrations Expand/Contract — description NON exécutée

| Champ | Proposition |
|---|---|
| Propriétaire | CORE-OBS-01 / core_obs_01_owner |
| Journal | core_audit_event.technical_schema_migration, indépendant, SHA-256 et tentatives historisées |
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

- Ordre : audit_record → audit_context et audit_integrity_check.
- Les corrections se font par nouvelle trace liée par causalité ; aucun UPDATE/DELETE applicatif n'est autorisé.


## 8. Volumétrie, classification et rétention

Classification dominante proposée : **Secret**. Cette proposition applique le cadre à quatre niveaux (public / interne / confidentiel / secret), sans clore la matrice détaillée RES-13. Les payloads, contextes et snapshots doivent être minimisés ; les secrets, mots de passe, tokens et clés privées sont interdits en base.

La volumétrie reste qualitative. Aucun volume, RPO/RTO, seuil de performance, délai de purge ou fréquence de test n'est chiffré. Les durées de rétention, règles d'archivage et suppressions exceptionnelles sont **TBD (RES-08)**. La stratégie technique de sauvegarde/PITR et de HA reste soumise à D12/D13 et aux validations opérationnelles, sans objectif chiffré inventé.

## 9. Vérifications obligatoires de conception

| Contrôle | Résultat documentaire | Statut |
|---|---|---|
| Deux bases physiques seulement | AGRIKONNECT_DB_01 ; aucun CREATE DATABASE et aucune troisième base | VERIFIED (statique) |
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
| RES-22 | Algorithme d'empreinte/chaînage, ancrage, clés, déduplication et contrôles de lots : PENDING_APPROVAL. |
| OBS-01-D12/D13 | Rétention et suppression exceptionnelle : aucune purge ou durée n'est proposée. |
| OBS-01-D10 | Périmètre enregistrement/lot : structure 1:N conditionnelle fournie ; valeurs RECORD/BATCH à confirmer. |
| RES-13 | Minimisation de event_data/context_data et matrice d'accès : PENDING_APPROVAL. |
| RES-08 | Durées de rétention/archivage/purge : TBD ; aucune durée chiffrée. |
| RES-10 | Volumes, SLO et seuils de performance : TBD ; partitionnement initial non retenu. |
| GATE-C | Le présent dossier et son DDL sont PROPOSED ; aucun statut APPROVED n'est auto-attribué. |

## 11. Traçabilité

Sources principales : `CORE-PHASE0-GATEA-001`, `CORE-TECH-FOUNDATIONS-001`, `CORE-PHYSICAL-DB-MAP-001`, `AGRIKONNECT-CORE-ERD-001 v1.1`, `AGRIKONNECT-CORE-DICT-001`, `AGRIKONNECT-CORE-TECH-DECISION-REGISTER-001`, `CORE-TECH-D01..D20`, mission Phase 2 validée. Les sources ne sont ni réécrites ni remplacées par ce dossier.

**Arrêt de phase :** ce dossier ne déclenche ni GATE-C automatique, ni Phase 3 OpenAPI, ni Phase 4 JSON Schema, ni DDL/migration, ni implémentation.
