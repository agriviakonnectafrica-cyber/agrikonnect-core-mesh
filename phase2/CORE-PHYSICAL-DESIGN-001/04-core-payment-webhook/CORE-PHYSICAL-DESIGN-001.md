# CORE-PHYSICAL-DESIGN-001 — CORE-PAY-02 — `core_payment_webhook`

| Champ | Valeur |
|---|---|
| Référence | AGRIKONNECT-CORE-PHYSICAL-DESIGN-001 |
| Version | 1.0 — proposition Phase 2 |
| Statut | PROPOSED / PENDING_APPROVAL pour les choix ouverts |
| Service | CORE-PAY-02 — Payment Webhook Service |
| Composant | COMP-04 |
| Base physique cible | AGRIKONNECT_DB_01 |
| Schéma / propriétaire logique | core_payment_webhook |
| Périmètre | CORE-MESH exclusivement ; aucun objet métier des Blocs 1/2/3 |
| DDL associé | `DDL_PROPOSITION.sql` — NON EXÉCUTÉ |

> **STATUT : PROPOSED — PROPOSITION NON APPROUVÉE.** DDL non exécuté, migration non exécutée, aucun code de production. Aucune création de base, de schéma ou de rôle n'est réalisée par ce livrable. GATE-D, GATE-E et GATE-F restent requises selon leur objet.

## 1. Objet et limites

Réception durable avant traitement, signature, déduplication, tentatives et références de rapprochement.

Le dossier couvre **3 entités logiques** issues de l'ERD/du dictionnaire et **2 tables techniques proposées** (`technical_outbox_event`, `technical_schema_migration`). Les tables techniques ne sont pas comptées comme entités logiques validées et leur présence reste à arbitrer au GATE-C.

Les noms de colonnes absents des fiches sources et nécessaires à la conception sont explicitement identifiés comme ajouts dans les notes. Aucun texte intégral d'ADR n'est reconstitué. Les choix encore ouverts ne sont pas transformés en décisions approuvées.

## 2. Placement et évaluation DB-C01..DB-C09

| Critère | Intitulé | Évaluation | Lecture |
|---|---|---|---|
| DB-C01 | Propriété / bloc dominant | É (Bloc 1) | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C02 | Volume et volumétrie | M | Reprise de la matrice de placement ; hypothèse qualitative à confirmer, pas une mesure. |
| DB-C03 | Sensibilité / classification | É (payloads) | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C04 | Disponibilité / RPO/RTO | M | Reprise de la matrice de placement ; hypothèse qualitative à confirmer, pas une mesure. |
| DB-C05 | Dépendances / proximité consommateurs | M (proximité PAY-01) | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C06 | Migration et isolation | M | Placement validé par la mission ; conception détaillée PROPOSED. |
| DB-C07 | Volatilité / temporalité | M | Placement validé par la mission ; conception détaillée PROPOSED. |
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
| payment_webhook_receipt | Entité logique | Secret | Reçu et référence payload : durée/chiffrement TBD (RES-08/RES-13/RES-18). |
| payment_webhook_processing | Entité logique | Confidentiel | Tentatives historisées ; durée TBD (RES-08/RES-18). |
| payment_webhook_event_reference | Entité logique | Confidentiel | Références de rapprochement historisées ; durée TBD (RES-08). |
| technical_outbox_event | Technique PROPOSED | Secret | Lignes publiées : purge/archivage TBD (RES-08/RES-12) ; aucune durée fixée. |
| technical_schema_migration | Technique PROPOSED | Interne | Journal indépendant conservé pour traçabilité ; durée TBD (RES-08). |

### 4.2 Dictionnaire physique et contraintes

#### 1. `payment_webhook_receipt` — PAYMENT_WEBHOOK_RECEIPT

**Source :** ERD v1.1 §5.4 ; DICT-001 §4.4 ; GATE-A §3.1/§3.2/§3.3  
**Classification proposée :** Secret (matrice fine RES-13 à approuver)  
**Privilège runtime :** `rw` ; **append-only :** non  
**Rétention :** Reçu et référence payload : durée/chiffrement TBD (RES-08/RES-13/RES-18).

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| provider_code | text | NOT NULL | — | — |
| provider_environment | text | NOT NULL | — | Harmonisation GATE-A. |
| external_notification_id | text | NULL | — | — |
| notification_type | text | NOT NULL | — | — |
| payload_hash | text | NOT NULL | — | — |
| payload_reference | text | NOT NULL | — | Référence au stockage protégé ; pas de payload inline dans l'harmonisation GATE-A. |
| signature_validation_status | text | NOT NULL | — | Harmonisation GATE-A. |
| receipt_status | text | NOT NULL | — | — |
| received_at | timestamptz | NOT NULL | — | — |
| verified_at | timestamptz | NULL | — | — |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_payment_webhook_receipt | id |
| UNIQUE partiel | uq_payment_webhook_receipt_provider_notification | provider_code, provider_environment, external_notification_id WHERE external_notification_id IS NOT NULL — Déduplication privilégiée ; le hash seul n'est jamais utilisé comme clé unique. |
| CHECK | ck_payment_webhook_receipt_status | receipt_status IN ('RECEIVED','VERIFIED','INVALID_SIGNATURE','DUPLICATE','REJECTED') |
| CHECK | ck_payment_webhook_receipt_verification | verified_at IS NULL OR verified_at >= received_at |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| idx_payment_webhook_receipt_payload_hash | btree | payload_hash | — | Index non unique d'investigation ; ne constitue pas une déduplication. |
| idx_payment_webhook_receipt_status_received | btree | receipt_status, received_at | — | — |
| idx_payment_webhook_receipt_provider_type | btree | provider_code, provider_environment, notification_type | — | — |

Notes de conception :
- Noms harmonisés : `signature_validation_status`, `payload_reference`, `provider_environment`.
- Stratégie de secours sans identifiant externe à documenter ; aucune unicité sur le hash seul.

#### 2. `payment_webhook_processing` — PAYMENT_WEBHOOK_PROCESSING

**Source :** ERD v1.1 §5.4 ; DICT-001 §4.4 ; GATE-A §3.1/§3.2/§3.3  
**Classification proposée :** Confidentiel (matrice fine RES-13 à approuver)  
**Privilège runtime :** `rw` ; **append-only :** non  
**Rétention :** Tentatives historisées ; durée TBD (RES-08/RES-18).

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| webhook_receipt_id | uuid | NOT NULL | — | — |
| processing_attempt | integer | NOT NULL | — | Harmonisation GATE-A de processing_number. |
| processing_status | text | NOT NULL | — | — |
| processing_result_code | text | NULL | — | — |
| error_summary | text | NULL | — | Résumé masqué ; harmonisation GATE-A de error_code/error_message. |
| correlation_id | uuid | NOT NULL | — | — |
| started_at | timestamptz | NOT NULL | — | — |
| completed_at | timestamptz | NULL | — | — |
| next_retry_at | timestamptz | NULL | — | Réintégré par GATE-A. |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_payment_webhook_processing | id |
| FK intra-schéma | fk_payment_webhook_processing_receipt | webhook_receipt_id → payment_webhook_receipt(id) |
| UNIQUE | uq_payment_webhook_processing_receipt_attempt | webhook_receipt_id, processing_attempt |
| CHECK | ck_payment_webhook_processing_attempt_positive | processing_attempt > 0 |
| CHECK | ck_payment_webhook_processing_status | processing_status IN ('PENDING','PROCESSING','SUCCEEDED','RETRY_SCHEDULED','FAILED') |
| CHECK | ck_payment_webhook_processing_completion | completed_at IS NULL OR completed_at >= started_at |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| idx_payment_webhook_processing_retry | btree | next_retry_at | next_retry_at IS NOT NULL | — |
| idx_payment_webhook_processing_correlation | btree | correlation_id | — | — |

#### 3. `payment_webhook_event_reference` — PAYMENT_WEBHOOK_EVENT_REFERENCE

**Source :** ERD v1.1 §5.4 ; DICT-001 §4.4 ; GATE-A §3.1/§3.2/§3.3  
**Classification proposée :** Confidentiel (matrice fine RES-13 à approuver)  
**Privilège runtime :** `rw` ; **append-only :** non  
**Rétention :** Références de rapprochement historisées ; durée TBD (RES-08).

| Colonne | Type proposé | Nullabilité | Défaut | Précision / statut |
|---|---|---|---|---|
| id | uuid | NOT NULL | — | PK ; UUIDv7 généré côté application, sans DEFAULT. |
| webhook_receipt_id | uuid | NOT NULL | — | — |
| event_type | text | NOT NULL | — | Harmonisation GATE-A de event_code. |
| external_operation_reference | text | NULL | — | — |
| internal_operation_reference | text | NULL | — | Référence logique sans FK vers CORE-PAY-01. |
| destination_service | text | NULL | — | Conservé du DICT ; PENDING_APPROVAL avec COMP-03 (relais d’événements). |
| reference_status | text | NOT NULL | — | — |
| created_at | timestamptz | NOT NULL | — | — |
| published_at | timestamptz | NULL | — | Conservé du DICT pour l'historique de publication. |

| Type | Nom | Règle proposée |
|---|---|---|
| PK | pk_payment_webhook_event_reference | id |
| FK intra-schéma | fk_payment_webhook_event_reference_receipt | webhook_receipt_id → payment_webhook_receipt(id) |
| CHECK | ck_payment_webhook_event_reference_operation | external_operation_reference IS NOT NULL OR internal_operation_reference IS NOT NULL |
| CHECK | ck_payment_webhook_event_reference_publication | published_at IS NULL OR published_at >= created_at |

**Index proposés**

| Index | Méthode | Colonnes | Prédicat | Justification / limite |
|---|---|---|---|---|
| idx_payment_webhook_event_reference_external | btree | external_operation_reference | — | — |
| idx_payment_webhook_event_reference_internal | btree | internal_operation_reference | — | — |
| idx_payment_webhook_event_reference_status | btree | reference_status, created_at | — | — |
| idx_payment_webhook_event_reference_webhook_receipt_id | btree | webhook_receipt_id | — | Index automatique proposé pour la clé étrangère. |

Notes de conception :
- Le CHECK exige au moins une référence d'opération ; il n'impose pas une cardinalité externe/interne non arbitrée.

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
| core_pay_02_owner | NOLOGIN | Propriétaire des objets ; aucun accès interactif. |
| core_pay_02_migrator | LOGIN / NOINHERIT | Compte CI technique, SET ROLE owner, migrations après GATE-D. |
| core_pay_02_runtime | LOGIN / NOINHERIT | Compte applicatif, DML minimal, aucun DELETE. |
| core_pay_02_readonly | NOLOGIN | Groupe de lecture optionnel ; attribution nominative et temporaire après approbation. |

- `core_pay_02_owner` possède le schéma et les objets. `core_pay_02_migrator` est le seul compte de déploiement de schéma, après GATE-D, via `SET ROLE`.
- `core_pay_02_runtime` ne reçoit que `USAGE` sur `core_payment_webhook` et les privilèges table par table du DDL. Il ne reçoit **aucun DELETE**, aucun droit sur un autre schéma et aucun privilège d'administration.
- `core_pay_02_readonly` est un groupe `NOLOGIN`, sans compte humain partagé. La lecture par défaut est limitée aux tables classées Public/Interne. Les tables Confidentiel/Secret exigent une habilitation spécifique approuvée, limitée dans le temps et tracée (D19/RES-14).
- Aucun mot de passe n'apparaît dans le DDL. Les identifiants techniques sont stockés dans HashiCorp Vault, séparés par environnement, avec rotation/révocation.
- Les tables append-only refusent `UPDATE` et `DELETE` par privilèges **et** par triggers de défense en profondeur. Le runtime n'a aucun droit sur `technical_schema_migration`.
- RLS n'est ni activée ni créée. Aucun `tenant_id`, aucune policy et aucun contexte tenant ne sont proposés (RES-09).

## 7. Migrations Expand/Contract — description NON exécutée

| Champ | Proposition |
|---|---|
| Propriétaire | CORE-PAY-02 / core_pay_02_owner |
| Journal | core_payment_webhook.technical_schema_migration, indépendant, SHA-256 et tentatives historisées |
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

- Ordre : reçu → traitements → références d'événement.
- La persistance du reçu doit précéder tout acquittement HTTP dans la conception applicative ultérieure ; aucun contrat HTTP n'est produit en Phase 2.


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
| RES-18 | Contrats fournisseurs, anti-rejeu, états et stratégie sans ID externe : PENDING_APPROVAL. |
| PAY-02-D08 | Rétention et chiffrement du payload référencé : durées TBD. |
| PAY-02-D10 | Multi-références et publication via CORE-EVT-02 : cardinalité et outbox à confirmer. |
| COMP-03 | `destination_service` reste PENDING_APPROVAL ; aucune FK ou règle de routage implicite. |
| RES-08 | Durées de rétention/archivage/purge : TBD ; aucune durée chiffrée. |
| RES-10 | Volumes, SLO et seuils de performance : TBD ; partitionnement initial non retenu. |
| GATE-C | Le présent dossier et son DDL sont PROPOSED ; aucun statut APPROVED n'est auto-attribué. |

## 11. Traçabilité

Sources principales : `CORE-PHASE0-GATEA-001`, `CORE-TECH-FOUNDATIONS-001`, `CORE-PHYSICAL-DB-MAP-001`, `AGRIKONNECT-CORE-ERD-001 v1.1`, `AGRIKONNECT-CORE-DICT-001`, `AGRIKONNECT-CORE-TECH-DECISION-REGISTER-001`, `CORE-TECH-D01..D20`, mission Phase 2 validée. Les sources ne sont ni réécrites ni remplacées par ce dossier.

**Arrêt de phase :** ce dossier ne déclenche ni GATE-C automatique, ni Phase 3 OpenAPI, ni Phase 4 JSON Schema, ni DDL/migration, ni implémentation.
