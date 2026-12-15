# CORE-PHYSICAL-DESIGN-001 — CORE-MDM-01 — `core_reference_data`

| Champ | Valeur |
|---|---|
| Référence | AGRIKONNECT-CORE-PHYSICAL-DESIGN-001 |
| Version | 1.0 — proposition Phase 2 |
| Statut | PROPOSED / PENDING_APPROVAL pour les choix ouverts |
| Service | CORE-MDM-01 — Reference Data Service |
| Composant | COMP-04 |
| Base physique cible | AGRIKONNECT_DB_01 |
| Schéma / propriétaire logique | core_reference_data |
| Périmètre | CORE-MESH exclusivement ; aucun objet métier des Blocs 1/2/3 |
| DDL associé | `DDL_PROPOSITION.sql` — NON EXÉCUTÉ |

> **STATUT : PROPOSED — PROPOSITION NON APPROUVÉE.** DDL non exécuté, migration non exécutée, aucun code de production. Aucune création de base, de schéma ou de rôle n'est réalisée par ce livrable. GATE-D, GATE-E et GATE-F restent requises selon leur objet.

## 1. Objet et limites

Domaines, versions, items et historique de changement avec immutabilité après publication.

Le dossier couvre **4 entités logiques** issues de l'ERD/du dictionnaire et **2 tables techniques proposées** (`technical_outbox_event`, `technical_schema_migration`). Les tables techniques ne sont pas comptées comme entités logiques validées et leur présence reste à arbitrer au GATE-C.

Les noms de colonnes absents des fiches sources et nécessaires à la conception sont explicitement identifiés comme ajouts dans les notes. Aucun texte intégral d'ADR n'est reconstitué. Les choix encore ouverts ne sont pas transformés en décisions approuvées.

## 2. Placement et évaluation DB-C01..DB-C09

| Critère | Intitulé | Évaluation | Lecture |
|---|---|---|---|
| DB-C01 | Propriété / bloc dominant | M (transversal) | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C02 | Volume et volumétrie | F | Reprise de la matrice de placement ; hypothèse qualitative à confirmer, pas une mesure. |
| DB-C03 | Sensibilité / classification | F-M | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C04 | Disponibilité / RPO/RTO | M | Reprise de la matrice de placement ; hypothèse qualitative à confirmer, pas une mesure. |
| DB-C05 | Dépendances / proximité consommateurs | É (10 versions) | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C06 | Migration et isolation | F | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C07 | Volatilité / temporalité | F | Placement validé par la mission ; conception détaillée PROPOSED. |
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
| reference_domain | Entité logique | Interne | Durée TBD (RES-08) |
| reference_version | Entité logique | Interne | Versions publiées et antérieures conservées ; durée TBD (RES-08/RES-19). |
| reference_item | Entité logique | Interne | Items des versions publiées conservés ; durée TBD (RES-08/RES-19). |
| reference_change_history | Entité logique | Interne | Historique append-only ; durée TBD (RES-08/RES-19). |
| technical_outbox_event | Technique PROPOSED | Interne | Lignes publiées : purge/archivage TBD (RES-08/RES-12) ; aucune durée fixée. |
| technical_schema_migration | Technique PROPOSED | Interne | Journal indépendant conservé pour traçabilité ; durée TBD (RES-08). |

### 4.2 Dictionnaire physique et contraintes

#### 1. `reference_domain` — REFERENCE_DOMAIN

**Source :** ERD v1.1 §5.5 ; DICT-001 §4.5 ; GATE-A §3  
**Classification proposée :** Interne (matrice fine RES-13 à approuver)  
**Privilège runtime :** `rw` ; **append-only :** non  
**Rétention :** Durée TBD (RES-08)

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| domain_code | text | NOT NULL | — | — |
| domain_name | text | NOT NULL | — | — |
| description | text | NULL | — | — |
| status | text | NOT NULL | — | — |
| created_at | timestamptz | NOT NULL | — | — |
| updated_at | timestamptz | NOT NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_reference_domain | id |
| UNIQUE | uq_reference_domain_domain_code | domain_code |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| — | — | Index de PK/UNIQUE seulement | — | — |

Notes de conception :
- La classification effective peut varier selon le domaine ; Interne est la proposition par défaut.

#### 2. `reference_version` — REFERENCE_VERSION

**Source :** ERD v1.1 §5.5 ; DICT-001 §4.5 ; GATE-A §3  
**Classification proposée :** Interne (matrice fine RES-13 à approuver)  
**Privilège runtime :** `rw` ; **append-only :** non  
**Rétention :** Versions publiées et antérieures conservées ; durée TBD (RES-08/RES-19).

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| domain_id | uuid | NOT NULL | — | — |
| version_number | integer | NOT NULL | — | Numérotation proposée ; MDM-01-D01 reste à confirmer. |
| version_status | text | NOT NULL | — | — |
| effective_from | date | NULL | — | — |
| effective_until | date | NULL | — | — |
| published_at | timestamptz | NULL | — | Ajout PROPOSED pour tracer la publication. |
| created_at | timestamptz | NOT NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_reference_version | id |
| FK intra-schéma | fk_reference_version_domain | domain_id → reference_domain(id) |
| UNIQUE | uq_reference_version_domain_number | domain_id, version_number |
| UNIQUE | uq_reference_version_id_domain | id, domain_id — Support des FK composites de cohérence domaine/version. |
| CHECK | ck_reference_version_number_positive | version_number > 0 |
| CHECK | ck_reference_version_status | version_status IN ('DRAFT','VALIDATED','PUBLISHED','DEPRECATED','RETIRED') |
| CHECK | ck_reference_version_effective_period | effective_until IS NULL OR effective_from IS NULL OR effective_until >= effective_from |
| CHECK | ck_reference_version_publication_instant | (version_status = 'PUBLISHED' AND published_at IS NOT NULL) OR (version_status <> 'PUBLISHED') |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| idx_reference_version_status_effective | btree | version_status, effective_from, effective_until | — | — |

Notes de conception :
- `published_at` est un ajout PROPOSED.
- Les dates d'effet sont des DATE métier ; les instants de publication/création restent TIMESTAMPTZ UTC.

#### 3. `reference_item` — REFERENCE_ITEM

**Source :** ERD v1.1 §5.5 ; DICT-001 §4.5 ; GATE-A §3  
**Classification proposée :** Interne (matrice fine RES-13 à approuver)  
**Privilège runtime :** `rw` ; **append-only :** non  
**Rétention :** Items des versions publiées conservés ; durée TBD (RES-08/RES-19).

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| domain_id | uuid | NOT NULL | — | — |
| reference_version_id | uuid | NOT NULL | — | Ajout indispensable pour matérialiser la relation ERD version 1:N items. |
| parent_item_id | uuid | NULL | — | Ajout PROPOSED pour la hiérarchie ; parent contraint à la même version. |
| item_code | text | NOT NULL | — | — |
| item_label | text | NOT NULL | — | — |
| description | text | NULL | — | — |
| attributes | jsonb | NOT NULL | '{}'::jsonb | — |
| status | text | NOT NULL | — | — |
| created_at | timestamptz | NOT NULL | — | — |
| updated_at | timestamptz | NOT NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_reference_item | id |
| FK intra-schéma | fk_reference_item_version_domain | reference_version_id, domain_id → reference_version(id, domain_id) |
| FK intra-schéma | fk_reference_item_parent_same_version | parent_item_id, reference_version_id → reference_item(id, reference_version_id) |
| FK intra-schéma | fk_reference_item_domain | domain_id → reference_domain(id) |
| UNIQUE | uq_reference_item_version_code | reference_version_id, item_code |
| UNIQUE | uq_reference_item_id_version | id, reference_version_id — Support de la FK parent/enfants dans une même version. |
| CHECK | ck_reference_item_not_own_parent | parent_item_id IS NULL OR parent_item_id <> id |
| CHECK | ck_reference_item_attributes_is_object | jsonb_typeof(attributes) = 'object' |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| idx_reference_item_parent | btree | parent_item_id, reference_version_id | — | — |
| idx_reference_item_attributes_jsonb | gin | attributes | — | — |
| idx_reference_item_reference_version_id_domain_id | btree | reference_version_id, domain_id | — | Index automatique proposé pour la clé étrangère. |
| idx_reference_item_domain_id | btree | domain_id | — | Index automatique proposé pour la clé étrangère. |

Notes de conception :
- `reference_version_id` et `parent_item_id` sont des ajouts PROPOSED nécessaires aux relations validées.
- L'identité interversions d'un item reste à arbitrer (MDM-01-D03) ; l'unicité proposée est limitée à une version.

#### 4. `reference_change_history` — REFERENCE_CHANGE_HISTORY

**Source :** ERD v1.1 §5.5 ; DICT-001 §4.5 ; GATE-A §3  
**Classification proposée :** Interne (matrice fine RES-13 à approuver)  
**Privilège runtime :** `append` ; **append-only :** oui  
**Rétention :** Historique append-only ; durée TBD (RES-08/RES-19).

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| domain_id | uuid | NOT NULL | — | Ajout PROPOSED pour matérialiser la relation domaine 1:N historique de l'ERD. |
| reference_item_id | uuid | NULL | — | — |
| reference_version_id | uuid | NULL | — | — |
| change_type | text | NOT NULL | — | — |
| previous_value | jsonb | NULL | — | — |
| new_value | jsonb | NULL | — | — |
| changed_by | text | NOT NULL | — | — |
| changed_at | timestamptz | NOT NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_reference_change_history | id |
| FK intra-schéma | fk_reference_change_history_domain | domain_id → reference_domain(id) |
| FK intra-schéma | fk_reference_change_history_version_domain | reference_version_id, domain_id → reference_version(id, domain_id) |
| FK intra-schéma | fk_reference_change_history_item_version | reference_item_id, reference_version_id → reference_item(id, reference_version_id) |
| CHECK | ck_reference_change_history_item_requires_version | reference_item_id IS NULL OR reference_version_id IS NOT NULL |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| idx_reference_change_history_domain_changed | btree | domain_id, changed_at | — | — |
| idx_reference_change_history_item_changed | btree | reference_item_id, changed_at | — | — |
| idx_reference_change_history_version_changed | btree | reference_version_id, changed_at | — | — |
| idx_reference_change_history_reference_version_id_domain_id | btree | reference_version_id, domain_id | — | Index automatique proposé pour la clé étrangère. |
| idx_reference_change_history_reference_item_id_referenc_0299a44 | btree | reference_item_id, reference_version_id | — | Index automatique proposé pour la clé étrangère. |

Notes de conception :
- Un historique peut porter sur le domaine seul, une version ou un item ; les FK composites empêchent les incohérences domaine/version/item.

#### 5. `technical_outbox_event` — TECHNICAL_OUTBOX_EVENT

**Source :** Proposition technique D09/D08 — hors 30 entités logiques  
**Classification proposée :** Interne (matrice fine RES-13 à approuver)  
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

#### 6. `technical_schema_migration` — TECHNICAL_SCHEMA_MIGRATION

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
| core_mdm_01_owner | NOLOGIN | Propriétaire des objets ; aucun accès interactif. |
| core_mdm_01_migrator | LOGIN / NOINHERIT | Compte CI technique, SET ROLE owner, migrations après GATE-D. |
| core_mdm_01_runtime | LOGIN / NOINHERIT | Compte applicatif, DML minimal, aucun DELETE. |
| core_mdm_01_readonly | NOLOGIN | Groupe de lecture optionnel ; attribution nominative et temporaire après approbation. |

- `core_mdm_01_owner` possède le schéma et les objets. `core_mdm_01_migrator` est le seul compte de déploiement de schéma, après GATE-D, via `SET ROLE`.
- `core_mdm_01_runtime` ne reçoit que `USAGE` sur `core_reference_data` et les privilèges table par table du DDL. Il ne reçoit **aucun DELETE**, aucun droit sur un autre schéma et aucun privilège d'administration.
- `core_mdm_01_readonly` est un groupe `NOLOGIN`, sans compte humain partagé. La lecture par défaut est limitée aux tables classées Public/Interne. Les tables Confidentiel/Secret exigent une habilitation spécifique approuvée, limitée dans le temps et tracée (D19/RES-14).
- Aucun mot de passe n'apparaît dans le DDL. Les identifiants techniques sont stockés dans HashiCorp Vault, séparés par environnement, avec rotation/révocation.
- Les tables append-only refusent `UPDATE` et `DELETE` par privilèges **et** par triggers de défense en profondeur. Le runtime n'a aucun droit sur `technical_schema_migration`.
- RLS n'est ni activée ni créée. Aucun `tenant_id`, aucune policy et aucun contexte tenant ne sont proposés (RES-09).

## 7. Migrations Expand/Contract — description NON exécutée

| Champ | Proposition |
|---|---|
| Propriétaire | CORE-MDM-01 / core_mdm_01_owner |
| Journal | core_reference_data.technical_schema_migration, indépendant, SHA-256 et tentatives historisées |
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

- Ordre : domaine → version → item → historique.
- La publication et son événement outbox doivent être atomiques dans la future implémentation ; aucune transition publiée ne modifie le contenu historique.


## 8. Volumétrie, classification et rétention

Classification dominante proposée : **Interne**. Cette proposition applique le cadre à quatre niveaux (public / interne / confidentiel / secret), sans clore la matrice détaillée RES-13. Les payloads, contextes et snapshots doivent être minimisés ; les secrets, mots de passe, tokens et clés privées sont interdits en base.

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
| RES-19 | Numérotation, temporalité, hiérarchie et publication : propositions à valider. |
| MDM-01-D03 | Identité d'un item entre versions : aucune unicité interversions n'est imposée. |
| MDM-01-D05 | Séparation Editor/Validator/Publisher : privilèges runtime communs en Phase 2 ; RBAC détaillé à confirmer avec RES-14. |
| RES-13 | Classification par domaine : matrice à produire ; Interne par défaut n'est pas une décision de sensibilité métier. |
| RES-08 | Durées de rétention/archivage/purge : TBD ; aucune durée chiffrée. |
| RES-10 | Volumes, SLO et seuils de performance : TBD ; partitionnement initial non retenu. |
| GATE-C | Le présent dossier et son DDL sont PROPOSED ; aucun statut APPROVED n'est auto-attribué. |

## 11. Traçabilité

Sources principales : `CORE-PHASE0-GATEA-001`, `CORE-TECH-FOUNDATIONS-001`, `CORE-PHYSICAL-DB-MAP-001`, `AGRIKONNECT-CORE-ERD-001 v1.1`, `AGRIKONNECT-CORE-DICT-001`, `AGRIKONNECT-CORE-TECH-DECISION-REGISTER-001`, `CORE-TECH-D01..D20`, mission Phase 2 validée. Les sources ne sont ni réécrites ni remplacées par ce dossier.

**Arrêt de phase :** ce dossier ne déclenche ni GATE-C automatique, ni Phase 3 OpenAPI, ni Phase 4 JSON Schema, ni DDL/migration, ni implémentation.
