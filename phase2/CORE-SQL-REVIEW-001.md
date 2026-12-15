# CORE-SQL-REVIEW-001 — Revue des conceptions physiques CORE-MESH

| Champ | Valeur |
|---|---|
| Référence | AGRIKONNECT-CORE-SQL-REVIEW-001 |
| Version | 1.0 — 8 décembre 2026 |
| Statut | **PROPOSED — revue documentaire/statique, en attente de GATE-C** |
| Périmètre | 8 bases logiques, 2 bases physiques, 30 entités logiques, propositions techniques séparées |
| Preuves | `evidence/static-verification.json` |
| Exécution | **Aucun DDL, aucune migration, aucun test PostgreSQL, aucun code de production** |

> **STATUT : PROPOSED — PROPOSITION NON APPROUVÉE.** DDL non exécuté, migration non exécutée, aucun code de production. Aucune création de base, de schéma ou de rôle n'est réalisée par ce livrable. GATE-D, GATE-E et GATE-F restent requises selon leur objet.

## 1. Verdict de revue

Les **8 dossiers sur 8** et leurs propositions DDL ont été produits et soumis aux contrôles statiques. Le résultat est :

- **791 contrôles PASS sur 791**, zéro échec ;
- **460 instructions SQL analysées syntaxiquement** par `pglast/libpg_query`, **sans exécution** ;
- **30 tables logiques + 16 tables techniques proposées = 46 tables**, sans modifier le décompte logique validé ;
- **29 FK**, toutes intra-schéma, avec cibles uniques vérifiées ;
- deux bases physiques seulement, zéro `tenant_id`, zéro RLS, zéro accès SQL croisé accordé ;
- `AUDIT_RECORD.PK = id` et cardinalité `AUDIT_RECORD 1:N AUDIT_INTEGRITY_CHECK` conditionnelle matérialisées ;
- **aucune exécution PostgreSQL** : les privilèges effectifs, triggers, performances et restaurations restent à tester après GATE-D.

**Avis :** le lot est **soumissible à la revue GATE-C**, sous réserve des arbitrages explicitement listés en §8. Cet avis ne prononce pas GATE-C, n'approuve pas les DDL et n'ouvre ni la Phase 3 ni la Phase 4.

## 2. Références examinées

- `CORE-PHASE0-GATEA-001.md` : GATE-A, quatre harmonisations, PK audit et cardinalité conditionnelle.
- `CORE-TECH-FOUNDATIONS-001.md` : fondations techniques, options et réserves.
- `CORE-PHYSICAL-DB-MAP-001.md` : placement, entités et critères DB-C01..DB-C09.
- `CORE-EXEC-PROMPT-001.md` : mission et prérequis déclarés réunis.
- `AGRIKONNECT-CORE-ERD-001-v1.1-CONSOLIDATED-2.md` : 8 modèles logiques, 30 entités et relations.
- `AGRIKONNECT-CORE-DICT-001.md` : champs structurants, limites du dictionnaire.
- `AGRIKONNECT-CORE-TECH-DECISION-REGISTER-001_v1.0-2.md` : D01..D20.
- `AGRIKONNECT_CORE_ARCH_001.md`, `AGRIKONNECT_CORE_DATA_001.md`, `AGRIKONNECT_CORE_MS_001.md` : frontières et communication.
- `05_CORE_GATE_REGISTER.md`, `03_CORE_RESERVATIONS_REGISTER-2.md`, `06_CORE_PHYSICAL_READINESS_PLAN-2.md` et registres CORE associés.
- Mission Phase 2 transmise par le propriétaire : placement validé, critères déclarés validés, GATE-A/GATE-B déclarées franchies et contraintes non négociables.

## 3. Matrice des livrables revus

| Service | Base | Schéma | Logiques | Techniques | FK | Instructions SQL analysées | Dossier | Statut |
|---|---|---|---|---|---|---|---|---|
| CORE-EVT-01 | AGRIKONNECT_DB_02 | core_event_registry | 4 | 2 | 3 | 57 | `01-core-event-registry` | PROPOSED |
| CORE-EVT-02 | AGRIKONNECT_DB_02 | core_event_relay | 3 | 2 | 1 | 50 | `02-core-event-relay` | PROPOSED |
| CORE-PAY-01 | AGRIKONNECT_DB_01 | core_payment_connector | 4 | 2 | 4 | 51 | `03-core-payment-connector` | PROPOSED |
| CORE-PAY-02 | AGRIKONNECT_DB_01 | core_payment_webhook | 3 | 2 | 2 | 49 | `04-core-payment-webhook` | PROPOSED |
| CORE-MDM-01 | AGRIKONNECT_DB_01 | core_reference_data | 4 | 2 | 7 | 69 | `05-core-reference-data` | PROPOSED |
| CORE-MDM-02 | AGRIKONNECT_DB_01 | core_identifier_mapping | 4 | 2 | 4 | 57 | `06-core-identifier-mapping` | PROPOSED |
| CORE-INT-01 | AGRIKONNECT_DB_02 | core_external_integration | 5 | 2 | 6 | 61 | `07-core-external-integration` | PROPOSED |
| CORE-OBS-01 | AGRIKONNECT_DB_01 | core_audit_event | 3 | 2 | 2 | 66 | `08-core-audit-event` | PROPOSED |

**Totaux :** 30 tables logiques, 16 tables techniques proposées, 29 FK, 43 contraintes/index uniques, 105 CHECK, 107 index hors PK/UNIQUE, 20 triggers, 460 instructions SQL analysées.

## 4. Contrôles transverses obligatoires

| ID | Contrôle | Résultat de revue | Statut |
|---|---|---|---|
| REV-01 | Exactement deux bases physiques | Seules AGRIKONNECT_DB_01 et AGRIKONNECT_DB_02 apparaissent ; aucun CREATE DATABASE. | VERIFIED — statique |
| REV-02 | Placement 5/3 | DB_01 : PAY-01, PAY-02, MDM-01, MDM-02, OBS-01. DB_02 : EVT-01, EVT-02, INT-01. | VERIFIED — statique |
| REV-03 | 30 entités logiques | Inventaire ERD/DICT reproduit à l'identique, sans ajout compté comme entité validée. | VERIFIED — statique |
| REV-04 | Tables techniques | 8 outbox + 8 journaux de migration, explicitement PROPOSED et soumis à arbitrage GATE-C. | PROPOSED |
| REV-05 | PK id | Chaque table possède id uuid NOT NULL et une PK id ; aucune clé technique alternative. | VERIFIED — statique |
| REV-06 | UUIDv7 | Type UUID sans DEFAULT ; génération applicative à tester. Aucune fonction SQL de génération v7 n'est imposée. | PROPOSED |
| REV-07 | Temps UTC | TIMESTAMPTZ pour les instants, DATE pour les seules périodes d'effet sans heure. | VERIFIED — statique |
| REV-08 | FK intra-schéma | 29/29 FK ciblent une table du même schéma ; 29/29 cibles disposent d'une unicité correspondante. | VERIFIED — statique |
| REV-09 | Accès SQL croisé | Aucun droit hors schéma ; search_path limité au schéma propriétaire et pg_catalog ; références interservices sans FK. | VERIFIED — statique |
| REV-10 | Mono-tenant | Aucun tenant_id, aucune RLS, aucune policy. | VERIFIED — statique |
| REV-11 | Montants | NUMERIC(19,4), paire montant/devise contrôlée ; précision et règle conditionnelle restent à arbitrer. | PROPOSED |
| REV-12 | JSONB | Usages explicitement inventoriés ; contrôles d'objet et exclusion de premier niveau de quelques clés sensibles ; validation applicative indispensable. | PROPOSED |
| REV-13 | Audit | id PK ; audit_record_id nullable sur contrôle de lot ; FK 1:N vers audit_record(id) ; scope RECORD/BATCH proposé. | VERIFIED — statique / RES-22 ouvert |
| REV-14 | Append-only et immuabilité | Privilèges sans UPDATE/DELETE et 20 triggers de protection. Sémantique à tester sur PostgreSQL après GATE-D. | PROPOSED |
| REV-15 | Secrets | Références Vault uniquement, aucun mot de passe SQL. Les CHECK JSON ne sont pas une protection récursive complète. | PROPOSED |
| REV-16 | Expand/Contract | Propriétaire, ordre, journal indépendant, roll-forward et absence de Contract destructif initial documentés. | PROPOSED |
| REV-17 | Volumétrie/rétention | Aucune durée, RPO/RTO, volumétrie ou seuil inventé ; partitionnement initial non retenu. | TBD / PENDING_APPROVAL |
| REV-18 | Moindre privilège | Runtime sans DELETE, sans journal de migration, sans autre schéma ; lecture Confidentiel/Secret non accordée par défaut. | VERIFIED — statique |
| REV-19 | Syntaxe SQL | 460 instructions analysées par libpg_query sans exécution ; cela ne remplace pas un test d'exécution. | VERIFIED — statique |
| REV-20 | Non-exécution | Aucune connexion PostgreSQL, aucun DDL/migration exécuté, aucun statut IMPLEMENTED. | VERIFIED |

## 5. Revue des règles physiques par domaine

### 5.1 Événements — EVT-01 / EVT-02

- Les versions de schéma sont uniques par définition et portent un cycle de publication proposé ; un trigger bloque les changements de contenu après publication tout en autorisant les colonnes de cycle explicitement listées.
- Les inscriptions producteur/consommateur utilisent des index uniques partiels sur les inscriptions non révoquées et conservent l'historique.
- Le relais conserve `delivery_key` et `idempotency_key`, sans revendiquer exactly-once. Le choix payload JSONB/référence est représenté par deux colonnes mutuellement exclusives et reste à trancher.
- Aucun seuil de retry, backoff, lease ou DLQ n'est fixé. Le checkpoint est unique par source/nom/partition, avec une chaîne vide proposée pour une source non partitionnée.

### 5.2 Paiements — PAY-01 / PAY-02

- La cohérence fournisseur/configuration est garantie par FK composite intra-schéma. Les credentials ne sont que des références Vault.
- Le snapshot de configuration non secrète matérialise l'option « instantané » ; il ne clôt pas l'arbitrage version/instantané.
- La clé d'idempotence a une unicité composite proposée, à confirmer. L'index de référence externe reste non unique car PAY-01-D09 est ouvert.
- Les webhooks harmonisés par GATE-A sont utilisés : `signature_validation_status`, `payload_reference`, `provider_environment`, `processing_attempt`, `error_summary`, `next_retry_at`, `correlation_id`, références externe/interne.
- Le hash de payload n'est jamais une clé unique de déduplication. La stratégie sans identifiant externe reste ouverte.

### 5.3 Référentiels et correspondances — MDM-01 / MDM-02

- Les FK composites empêchent un item ou un historique d'associer un domaine, une version et un parent incohérents.
- Le parent d'un item est contraint à la même version. Les versions publiées et leurs items sont protégés contre les changements de contenu.
- L'identité interversions d'un item n'est pas inventée : l'unicité proposée est limitée à `(reference_version_id, item_code)`.
- Les correspondances d'identifiants restent explicites et historisées. Aucune unicité temporelle ou fusion automatique n'est déduite.

### 5.4 Intégrations externes — INT-01

- Les configurations et transformations sont versionnées et reliées aux exécutions par FK composites.
- Les snapshots non secrets de configuration et de règles garantissent la conservation de la version exacte utilisée, sans lecture SQL croisée.
- Les erreurs sont append-only et minimisées. La planification, l'idempotence et le moteur de transformation restent à arbitrer.

### 5.5 Audit — OBS-01

- `AUDIT_RECORD` utilise `id`, conformément à GATE-A/D02, et non `audit_record_id`.
- `AUDIT_CONTEXT` est relié à `AUDIT_RECORD` par FK intra-schéma.
- `AUDIT_INTEGRITY_CHECK` possède sa propre PK `id` et une FK nullable `audit_record_id` vers `audit_record(id)`. Un contrôle `RECORD` exige un enregistrement ; un contrôle `BATCH` exige une référence de lot. Cette structure matérialise le 1:N conditionnel sans fermer RES-22.
- Les trois tables d'audit sont append-only par privilèges et triggers. `integrity_hash` et les références d'intégrité restent candidats tant que l'algorithme, les clés et l'ancrage ne sont pas approuvés.

## 6. Propositions techniques ajoutées hors des 30 entités

### 6.1 `technical_outbox_event` — 8 propositions

L'outbox est proposée dans chaque schéma pour rendre atomiques l'écriture d'état locale et la création de l'événement, exigence que Redis Streams seul ne peut pas garantir. Elle contient une clé d'idempotence, corrélation/causalité, statut de publication, payload ou référence, et horodatages. Son instanciation dans les huit schémas, son dimensionnement, sa purge et son articulation exacte avec CORE-EVT-02 restent **PENDING_APPROVAL**.

### 6.2 `technical_schema_migration` — 8 propositions

Un journal indépendant par service matérialise D11 : version, SHA-256, résultat, instant, acteur technique et durée mesurée. Il est append-only et inaccessible au runtime. Sa structure devra être adaptée à l'outil de migration choisi avant GATE-D ; elle n'impose pas Prisma, TypeORM ou SQL natif.

## 7. Divergences documentaires conservées

| Sujet | Constat | Traitement dans ce lot |
|---|---|---|
| DB-C01..DB-C09 | La mission et CORE-EXEC-PROMPT les déclarent validés ; CORE-PHYSICAL-DB-MAP et GATE-A indiquent que les définitions officielles manquent et proposent un cadre candidat. | Cadre de la matrice utilisé pour l'évaluation ; divergence signalée, aucune définition officielle inventée. |
| Placement physique | La mission le déclare validé ; la matrice v1.2 conserve des affectations PENDING_APPROVAL. | Placement 5/3 de la mission appliqué ; matrice source non réécrite. |
| GATE-B / réserves | La mission, la matrice et le prompt déclarent GATE-B franchie ; le dossier de fondations et le registre -2 conservent des statuts ouverts/PENDING_APPROVAL. | Arbitrages de la mission utilisés comme contexte courant ; réconciliation documentaire demandée avant GATE-D. |
| ERD consolidé | L'ERD source porte encore une approbation globale à obtenir ; GATE-A émet un acte de validation harmonisée. | GATE-A retenu comme acte postérieur de validation, sans réécriture du fichier ERD. |
| Rétention et volumétrie | RES-08/RES-10 restent ouvertes même si GATE-B est déclarée franchie. | Aucune valeur chiffrée, aucun partitionnement initial. |

## 8. Arbitrages nécessaires et limites à lever

### 8.1 Avant signature GATE-C

1. Accepter ou refuser les **16 tables techniques** proposées, en particulier l'outbox dans chacun des huit schémas.
2. Confirmer que les 30 traductions physiques et les ajouts de colonnes listés dans chaque dossier restent dans le modèle logique validé ou doivent faire l'objet d'un addendum logique.
3. Confirmer le traitement documentaire des divergences DB-C/GATE-B/placement, par addenda plutôt que par réécriture silencieuse.
4. Approuver le principe des rôles et la lecture restreinte, ou demander une matrice RBAC plus fine avant GATE-D.

### 8.2 Avant approbation DDL/migration GATE-D

- RES-15 : dialecte/compatibilité des schémas d'événements et format de version.
- RES-16 : payload JSONB ou stockage référencé, taille maximale et cycle de vie.
- RES-17 : précision/devise, catalogue d'opérations, idempotence, références externes et UNKNOWN/remboursements.
- RES-18 : contrats fournisseurs, anti-rejeu et stratégie sans ID de notification.
- RES-19 : numérotation, temporalité, hiérarchie et identité interversions.
- RES-20 : normalisation, cardinalités, conflits, imports et unicité temporelle.
- RES-21 : contrats connecteurs, transformation, idempotence et planification.
- RES-22 : empreinte/chaînage/ancrage/clés, scope des contrôles et catalogue d'audit.
- RES-08/RES-10 : rétention, volumes, capacité, performances et éventuel partitionnement.
- RES-06 : RPO/RTO, fréquences et tests de restauration, sans valeur inventée.
- Choix de l'outil de migration et adaptation du journal technique.

## 9. Tests dynamiques à réaliser après autorisation

| Test | Preuve attendue | Porte |
|---|---|---|
| Exécution isolée du DDL | Création des schémas/tables/contraintes sans erreur sur PostgreSQL jetable | GATE-D |
| Contraintes positives/négatives | Cas acceptés et rejetés pour PK, FK, UNIQUE, CHECK et dates | GATE-D |
| Isolation inter-schémas | Chaque runtime lit/écrit son schéma et échoue sur tout autre schéma | GATE-D |
| Append-only/immuabilité | INSERT autorisé, UPDATE/DELETE refusés ; cycle de publication autorisé sans modification de contenu | GATE-D |
| Audit 1:N conditionnel | Contrôle RECORD avec FK et contrôle BATCH sans FK d'enregistrement | GATE-D |
| UUIDv7/UTC | Unicité, ordre temporel attendu et fuseaux applicatifs | GATE-F |
| Outbox | Atomicité état/événement, reprise après panne, at-least-once et idempotence consommateur | GATE-F |
| Migrations Expand/Contract | Journal, rejeu contrôlé, roll-forward, sauvegarde et restauration | GATE-D |
| Performance/partitionnement | Plans d'exécution, volumétrie représentative et décision sur les index GIN | RES-10 / GATE-D |
| Restauration | RPO/RTO validés, intégrité post-restauration et rapprochement des incertitudes | RES-06 / GATE-D |

## 10. Conclusion

La revue statique ne relève **aucune violation structurelle** des deux bases, du placement 5/3, de l'isolation, du mono-tenant ou de la cardinalité d'audit. Elle ne vaut ni test d'exécution ni approbation de sécurité. Les limites restantes sont des choix de conception ou d'exploitation qui doivent rester visibles jusqu'à leur arbitrage.

**GATE-C : PENDING_APPROVAL. Aucun DDL/migration exécuté. Phase 3 et Phase 4 : non ouvertes.**
