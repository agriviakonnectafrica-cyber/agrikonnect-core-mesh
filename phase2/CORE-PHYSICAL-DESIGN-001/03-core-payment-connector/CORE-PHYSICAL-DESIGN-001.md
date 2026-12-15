# CORE-PHYSICAL-DESIGN-001 — CORE-PAY-01 — `core_payment_connector`

| Champ | Valeur |
|---|---|
| Référence | AGRIKONNECT-CORE-PHYSICAL-DESIGN-001 |
| Version | 1.0 — proposition Phase 2 |
| Statut | PROPOSED / PENDING_APPROVAL pour les choix ouverts |
| Service | CORE-PAY-01 — Payment Connector Service |
| Composant | COMP-03 |
| Base physique cible | AGRIKONNECT_DB_01 |
| Schéma / propriétaire logique | core_payment_connector |
| Périmètre | CORE-MESH exclusivement ; aucun objet métier des Blocs 1/2/3 |
| DDL associé | `DDL_PROPOSITION.sql` — NON EXÉCUTÉ |

> **STATUT : PROPOSED — PROPOSITION NON APPROUVÉE.** DDL non exécuté, migration non exécutée, aucun code de production. Aucune création de base, de schéma ou de rôle n'est réalisée par ce livrable. GATE-D, GATE-E et GATE-F restent requises selon leur objet.

## 1. Objet et limites

Adaptation technique aux prestataires, configurations non secrètes, opérations et interactions.

Le dossier couvre **4 entités logiques** issues de l'ERD/du dictionnaire et **2 tables techniques proposées** (`technical_outbox_event`, `technical_schema_migration`). Les tables techniques ne sont pas comptées comme entités logiques validées et leur présence reste à arbitrer au GATE-C.

Les noms de colonnes absents des fiches sources et nécessaires à la conception sont explicitement identifiés comme ajouts dans les notes. Aucun texte intégral d'ADR n'est reconstitué. Les choix encore ouverts ne sont pas transformés en décisions approuvées.

## 2. Placement et évaluation DB-C01..DB-C09

| Critère | Intitulé | Évaluation | Lecture |
|---|---|---|---|
| DB-C01 | Propriété / bloc dominant | É (Bloc 1) | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C02 | Volume et volumétrie | M | Reprise de la matrice de placement ; hypothèse qualitative à confirmer, pas une mesure. |
| DB-C03 | Sensibilité / classification | É (montants) | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C04 | Disponibilité / RPO/RTO | É | Reprise de la matrice de placement ; hypothèse qualitative à confirmer, pas une mesure. |
| DB-C05 | Dépendances / proximité consommateurs | M | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C06 | Migration et isolation | M | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C07 | Volatilité / temporalité | M | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C08 | Cohérence transactionnelle | É (opérations) | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C09 | Exploitation | É | Reprise de la matrice de placement ; hypothèse qualitative à confirmer, pas une mesure. |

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
| payment_provider | Entité logique | Confidentiel | Durée TBD (RES-08) |
| payment_connector_configuration | Entité logique | Secret | Versions de configuration et références de secrets historisées ; durée TBD (RES-08/RES-13). |
| payment_provider_operation | Entité logique | Confidentiel | Opérations et références financières historisées ; durée TBD (RES-08/RES-17). |
| payment_provider_interaction | Entité logique | Confidentiel | Interactions historisées ; durée TBD (RES-08/RES-17). |
| technical_outbox_event | Technique PROPOSED | Confidentiel | Lignes publiées : purge/archivage TBD (RES-08/RES-12) ; aucune durée fixée. |
| technical_schema_migration | Technique PROPOSED | Interne | Journal indépendant conservé pour traçabilité ; durée TBD (RES-08). |

### 4.2 Dictionnaire physique et contraintes

#### 1. `payment_provider` — PAYMENT_PROVIDER

**Source :** ERD v1.1 §5.3 ; DICT-001 §4.3 ; GATE-A §3  
**Classification proposée :** Confidentiel (matrice fine RES-13 à approuver)  
**Privilège runtime :** `rw` ; **append-only :** non  
**Rétention :** Durée TBD (RES-08)

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| provider_code | text | NOT NULL | — | — |
| provider_name | text | NOT NULL | — | — |
| provider_type | text | NOT NULL | — | — |
| country_code | text | NULL | — | — |
| status | text | NOT NULL | — | — |
| created_at | timestamptz | NOT NULL | — | — |
| updated_at | timestamptz | NOT NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_payment_provider | id |
| UNIQUE | uq_payment_provider_provider_code | provider_code |
| CHECK | ck_payment_provider_country_code | country_code IS NULL OR country_code ~ '^[A-Z]{2}$' |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| — | — | Index de PK/UNIQUE seulement | — | — |

#### 2. `payment_connector_configuration` — PAYMENT_CONNECTOR_CONFIGURATION

**Source :** ERD v1.1 §5.3 ; DICT-001 §4.3 ; GATE-A §3  
**Classification proposée :** Secret (matrice fine RES-13 à approuver)  
**Privilège runtime :** `rw` ; **append-only :** non  
**Rétention :** Versions de configuration et références de secrets historisées ; durée TBD (RES-08/RES-13).

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| provider_id | uuid | NOT NULL | — | — |
| configuration_code | text | NOT NULL | — | — |
| configuration_version | integer | NOT NULL | 1 | Ajout PROPOSED pour historiser les configurations. |
| environment | text | NOT NULL | — | — |
| endpoint_reference | text | NOT NULL | — | — |
| credentials_reference | text | NOT NULL | — | Référence Vault uniquement, jamais le secret. |
| configuration_parameters | jsonb | NOT NULL | '{}'::jsonb | — |
| status | text | NOT NULL | — | — |
| created_at | timestamptz | NOT NULL | — | — |
| updated_at | timestamptz | NOT NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_payment_connector_configuration | id |
| FK intra-schéma | fk_payment_connector_configuration_provider | provider_id → payment_provider(id) |
| UNIQUE | uq_payment_connector_configuration_version | provider_id, configuration_code, environment, configuration_version |
| UNIQUE | uq_payment_connector_configuration_id_provider | id, provider_id — Support de la FK composite garantissant la cohérence fournisseur/configuration. |
| CHECK | ck_payment_connector_configuration_version_positive | configuration_version > 0 |
| CHECK | ck_payment_connector_configuration_no_inline_secret | NOT (configuration_parameters ?\| ARRAY['password','secret','token','private_key','client_secret']) — Contrôle de premier niveau seulement ; la validation récursive reste applicative. |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| — | — | Index de PK/UNIQUE seulement | — | — |

Notes de conception :
- `configuration_version` est un ajout PROPOSED.
- Aucun credential en clair ; `credentials_reference` pointe vers HashiCorp Vault (RES-04).

#### 3. `payment_provider_operation` — PAYMENT_PROVIDER_OPERATION

**Source :** ERD v1.1 §5.3 ; DICT-001 §4.3 ; GATE-A §3  
**Classification proposée :** Confidentiel (matrice fine RES-13 à approuver)  
**Privilège runtime :** `rw` ; **append-only :** non  
**Rétention :** Opérations et références financières historisées ; durée TBD (RES-08/RES-17).

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| provider_id | uuid | NOT NULL | — | — |
| connector_configuration_id | uuid | NOT NULL | — | — |
| operation_reference | text | NOT NULL | — | — |
| external_reference | text | NULL | — | Nom du DICT ; l'ERD emploie aussi external_operation_reference, rapprochement à confirmer. |
| operation_type | text | NOT NULL | — | — |
| operation_status | text | NOT NULL | — | — |
| amount | numeric(19,4) | NULL | — | Précision PROPOSED, à valider avec RES-17. |
| currency | text | NULL | — | Code ISO 4217 proposé, à valider. |
| idempotency_key | text | NOT NULL | — | — |
| requesting_service | text | NOT NULL | — | — |
| correlation_id | uuid | NOT NULL | — | — |
| configuration_snapshot | jsonb | NOT NULL | — | Ajout PROPOSED : paramètres non secrets exacts utilisés, sans credential. |
| requested_at | timestamptz | NOT NULL | — | — |
| completed_at | timestamptz | NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_payment_provider_operation | id |
| FK intra-schéma | fk_payment_provider_operation_provider | provider_id → payment_provider(id) |
| FK intra-schéma | fk_payment_provider_operation_configuration_provider | connector_configuration_id, provider_id → payment_connector_configuration(id, provider_id) — FK composite garantissant que la configuration appartient au fournisseur. |
| UNIQUE | uq_payment_provider_operation_reference | operation_reference |
| UNIQUE | uq_payment_provider_operation_idempotency_scope | provider_id, requesting_service, operation_type, idempotency_key — Périmètre PROPOSED ; PAY-01-D03 reste à confirmer. |
| CHECK | ck_payment_provider_operation_amount_pair | (amount IS NULL AND currency IS NULL) OR (amount IS NOT NULL AND currency IS NOT NULL AND amount >= 0) |
| CHECK | ck_payment_provider_operation_currency | currency IS NULL OR currency ~ '^[A-Z]{3}$' |
| CHECK | ck_payment_provider_operation_completion | completed_at IS NULL OR completed_at >= requested_at |
| CHECK | ck_payment_provider_operation_snapshot_no_inline_secret | NOT (configuration_snapshot ?\| ARRAY['password','secret','token','private_key','client_secret']) |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| idx_payment_provider_operation_external_reference | btree | provider_id, external_reference | — | Index non unique : PAY-01-D09 reste ouvert. |
| idx_payment_provider_operation_status_requested | btree | operation_status, requested_at | — | — |
| idx_payment_provider_operation_correlation | btree | correlation_id | — | — |
| idx_payment_provider_operation_snapshot_jsonb | gin | configuration_snapshot | — | — |
| idx_payment_provider_operation_connector_configuration__b69c9a8 | btree | connector_configuration_id, provider_id | — | Index automatique proposé pour la clé étrangère. |

Notes de conception :
- UNKNOWN/PENDING restent possibles ; aucun retry aveugle n'est déduit.
- La condition montant/devise selon le type d'opération reste PENDING_APPROVAL tant que le catalogue PAY-01-D05 n'est pas fourni.
- `configuration_snapshot` matérialise l'option instantané de PAY-01-D08 ; il exclut les secrets.

#### 4. `payment_provider_interaction` — PAYMENT_PROVIDER_INTERACTION

**Source :** ERD v1.1 §5.3 ; DICT-001 §4.3 ; GATE-A §3  
**Classification proposée :** Confidentiel (matrice fine RES-13 à approuver)  
**Privilège runtime :** `append` ; **append-only :** oui  
**Rétention :** Interactions historisées ; durée TBD (RES-08/RES-17).

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| provider_operation_id | uuid | NOT NULL | — | — |
| interaction_number | integer | NOT NULL | — | — |
| interaction_type | text | NOT NULL | — | — |
| request_reference | text | NULL | — | — |
| response_reference | text | NULL | — | — |
| response_code | text | NULL | — | — |
| interaction_status | text | NOT NULL | — | — |
| error_code | text | NULL | — | — |
| started_at | timestamptz | NOT NULL | — | — |
| completed_at | timestamptz | NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_payment_provider_interaction | id |
| FK intra-schéma | fk_payment_provider_interaction_operation | provider_operation_id → payment_provider_operation(id) |
| UNIQUE | uq_payment_provider_interaction_operation_number | provider_operation_id, interaction_number |
| CHECK | ck_payment_provider_interaction_number_positive | interaction_number > 0 |
| CHECK | ck_payment_provider_interaction_completion | completed_at IS NULL OR completed_at >= started_at |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| — | — | Index de PK/UNIQUE seulement | — | — |

Notes de conception :
- Les payloads restent référencés hors base ; seules des références non secrètes sont stockées.

#### 5. `technical_outbox_event` — TECHNICAL_OUTBOX_EVENT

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
| core_pay_01_owner | NOLOGIN | Propriétaire des objets ; aucun accès interactif. |
| core_pay_01_migrator | LOGIN / NOINHERIT | Compte CI technique, SET ROLE owner, migrations après GATE-D. |
| core_pay_01_runtime | LOGIN / NOINHERIT | Compte applicatif, DML minimal, aucun DELETE. |
| core_pay_01_readonly | NOLOGIN | Groupe de lecture optionnel ; attribution nominative et temporaire après approbation. |

- `core_pay_01_owner` possède le schéma et les objets. `core_pay_01_migrator` est le seul compte de déploiement de schéma, après GATE-D, via `SET ROLE`.
- `core_pay_01_runtime` ne reçoit que `USAGE` sur `core_payment_connector` et les privilèges table par table du DDL. Il ne reçoit **aucun DELETE**, aucun droit sur un autre schéma et aucun privilège d'administration.
- `core_pay_01_readonly` est un groupe `NOLOGIN`, sans compte humain partagé. La lecture par défaut est limitée aux tables classées Public/Interne. Les tables Confidentiel/Secret exigent une habilitation spécifique approuvée, limitée dans le temps et tracée (D19/RES-14).
- Aucun mot de passe n'apparaît dans le DDL. Les identifiants techniques sont stockés dans HashiCorp Vault, séparés par environnement, avec rotation/révocation.
- Les tables append-only refusent `UPDATE` et `DELETE` par privilèges **et** par triggers de défense en profondeur. Le runtime n'a aucun droit sur `technical_schema_migration`.
- RLS n'est ni activée ni créée. Aucun `tenant_id`, aucune policy et aucun contexte tenant ne sont proposés (RES-09).

## 7. Migrations Expand/Contract — description NON exécutée

| Champ | Proposition |
|---|---|
| Propriétaire | CORE-PAY-01 / core_pay_01_owner |
| Journal | core_payment_connector.technical_schema_migration, indépendant, SHA-256 et tentatives historisées |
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

- Ordre : provider → configuration → opération → interaction.
- Les snapshots de configuration sont créés par le service dans la même transaction que l'opération ; aucun secret n'y est copié.


## 8. Volumétrie, classification et rétention

Classification dominante proposée : **Confidentiel**. Cette proposition applique le cadre à quatre niveaux (public / interne / confidentiel / secret), sans clore la matrice détaillée RES-13. Les payloads, contextes et snapshots doivent être minimisés ; les secrets, mots de passe, tokens et clés privées sont interdits en base.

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
| RES-17 | Précision monétaire, devise, rapprochement UNKNOWN et remboursements : numeric(19,4) et règles associées sont PROPOSED. |
| PAY-01-D03 | Périmètre exact de la clé d'idempotence : unicité composite proposée, à confirmer. |
| PAY-01-D05 | Catalogue des types d'opération et caractère obligatoire du montant : non tranché. |
| PAY-01-D09 | Unicité des références externes : index non unique proposé, aucune unicité inventée. |
| RES-08/RES-13 | Durées et matrice fine de classification : TBD/PENDING_APPROVAL. |
| RES-08 | Durées de rétention/archivage/purge : TBD ; aucune durée chiffrée. |
| RES-10 | Volumes, SLO et seuils de performance : TBD ; partitionnement initial non retenu. |
| GATE-C | Le présent dossier et son DDL sont PROPOSED ; aucun statut APPROVED n'est auto-attribué. |

## 11. Traçabilité

Sources principales : `CORE-PHASE0-GATEA-001`, `CORE-TECH-FOUNDATIONS-001`, `CORE-PHYSICAL-DB-MAP-001`, `AGRIKONNECT-CORE-ERD-001 v1.1`, `AGRIKONNECT-CORE-DICT-001`, `AGRIKONNECT-CORE-TECH-DECISION-REGISTER-001`, `CORE-TECH-D01..D20`, mission Phase 2 validée. Les sources ne sont ni réécrites ni remplacées par ce dossier.

**Arrêt de phase :** ce dossier ne déclenche ni GATE-C automatique, ni Phase 3 OpenAPI, ni Phase 4 JSON Schema, ni DDL/migration, ni implémentation.
