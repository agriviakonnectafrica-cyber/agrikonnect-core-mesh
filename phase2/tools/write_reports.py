# -*- coding: utf-8 -*-
"""Produit la revue, le rapport d'avancement et les registres Phase 2."""
from pathlib import Path
from collections import Counter
import hashlib
import json
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from model import SCHEMAS, DATABASES, CRITERIA
from generate_phase2 import all_tables, md_table, auto_fk_indexes, STATUS_WARNING

EVIDENCE = json.loads((ROOT / "evidence" / "static-verification.json").read_text(encoding="utf-8"))
REG = ROOT / "registres"
REG.mkdir(exist_ok=True)
DESIGN = ROOT / "CORE-PHYSICAL-DESIGN-001"


def write(path, text):
    path.write_text(text.rstrip() + "\n", encoding="utf-8")


def sha256(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def counts_for(schema):
    tables = all_tables(schema)
    return {
        "logical": len(schema["tables"]),
        "technical": len(tables) - len(schema["tables"]),
        "fks": sum(len(t["fks"]) for t in tables),
        "uniques": sum(len(t["uniques"]) for t in tables),
        "checks": sum(len(t["checks"]) for t in tables),
        "indexes": sum(len(t["indexes"]) + len(auto_fk_indexes(t)) for t in tables),
        "triggers": sum(1 for t in tables if t["append_only"]) + sum(1 for t in tables if t.get("published_guard")),
        "statements": len(__import__("pglast").parse_sql((DESIGN / (f"{SCHEMAS.index(schema)+1:02d}-" + schema["key"].replace("_", "-")) / "DDL_PROPOSITION.sql").read_text(encoding="utf-8"))),
    }


COUNTS = {s["key"]: counts_for(s) for s in SCHEMAS}
TOTAL = {k: sum(c[k] for c in COUNTS.values()) for k in ("logical", "technical", "fks", "uniques", "checks", "indexes", "triggers", "statements")}

review_rows = []
for i, s in enumerate(SCHEMAS, 1):
    c = COUNTS[s["key"]]
    folder = f"{i:02d}-" + s["key"].replace("_", "-")
    review_rows.append([s["service"], s["database"], s["key"], c["logical"], c["technical"], c["fks"], c["statements"], f"`{folder}`", "PROPOSED"])

review = f"""# CORE-SQL-REVIEW-001 — Revue des conceptions physiques CORE-MESH

| Champ | Valeur |
|---|---|
| Référence | AGRIKONNECT-CORE-SQL-REVIEW-001 |
| Version | 1.0 — 8 décembre 2026 |
| Statut | **PROPOSED — revue documentaire/statique, en attente de GATE-C** |
| Périmètre | 8 bases logiques, 2 bases physiques, 30 entités logiques, propositions techniques séparées |
| Preuves | `evidence/static-verification.json` |
| Exécution | **Aucun DDL, aucune migration, aucun test PostgreSQL, aucun code de production** |

{STATUS_WARNING}

## 1. Verdict de revue

Les **8 dossiers sur 8** et leurs propositions DDL ont été produits et soumis aux contrôles statiques. Le résultat est :

- **{EVIDENCE['checks_pass']} contrôles PASS sur {EVIDENCE['checks_total']}**, zéro échec ;
- **{EVIDENCE['sql_statements_parsed_without_execution']} instructions SQL analysées syntaxiquement** par `pglast/libpg_query`, **sans exécution** ;
- **30 tables logiques + 16 tables techniques proposées = 46 tables**, sans modifier le décompte logique validé ;
- **{TOTAL['fks']} FK**, toutes intra-schéma, avec cibles uniques vérifiées ;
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

{md_table(["Service", "Base", "Schéma", "Logiques", "Techniques", "FK", "Instructions SQL analysées", "Dossier", "Statut"], review_rows)}

**Totaux :** {TOTAL['logical']} tables logiques, {TOTAL['technical']} tables techniques proposées, {TOTAL['fks']} FK, {TOTAL['uniques']} contraintes/index uniques, {TOTAL['checks']} CHECK, {TOTAL['indexes']} index hors PK/UNIQUE, {TOTAL['triggers']} triggers, {TOTAL['statements']} instructions SQL analysées.

## 4. Contrôles transverses obligatoires

{md_table(["ID", "Contrôle", "Résultat de revue", "Statut"], [
["REV-01", "Exactement deux bases physiques", "Seules AGRIKONNECT_DB_01 et AGRIKONNECT_DB_02 apparaissent ; aucun CREATE DATABASE.", "VERIFIED — statique"],
["REV-02", "Placement 5/3", "DB_01 : PAY-01, PAY-02, MDM-01, MDM-02, OBS-01. DB_02 : EVT-01, EVT-02, INT-01.", "VERIFIED — statique"],
["REV-03", "30 entités logiques", "Inventaire ERD/DICT reproduit à l'identique, sans ajout compté comme entité validée.", "VERIFIED — statique"],
["REV-04", "Tables techniques", "8 outbox + 8 journaux de migration, explicitement PROPOSED et soumis à arbitrage GATE-C.", "PROPOSED"],
["REV-05", "PK id", "Chaque table possède id uuid NOT NULL et une PK id ; aucune clé technique alternative.", "VERIFIED — statique"],
["REV-06", "UUIDv7", "Type UUID sans DEFAULT ; génération applicative à tester. Aucune fonction SQL de génération v7 n'est imposée.", "PROPOSED"],
["REV-07", "Temps UTC", "TIMESTAMPTZ pour les instants, DATE pour les seules périodes d'effet sans heure.", "VERIFIED — statique"],
["REV-08", "FK intra-schéma", "29/29 FK ciblent une table du même schéma ; 29/29 cibles disposent d'une unicité correspondante.", "VERIFIED — statique"],
["REV-09", "Accès SQL croisé", "Aucun droit hors schéma ; search_path limité au schéma propriétaire et pg_catalog ; références interservices sans FK.", "VERIFIED — statique"],
["REV-10", "Mono-tenant", "Aucun tenant_id, aucune RLS, aucune policy.", "VERIFIED — statique"],
["REV-11", "Montants", "NUMERIC(19,4), paire montant/devise contrôlée ; précision et règle conditionnelle restent à arbitrer.", "PROPOSED"],
["REV-12", "JSONB", "Usages explicitement inventoriés ; contrôles d'objet et exclusion de premier niveau de quelques clés sensibles ; validation applicative indispensable.", "PROPOSED"],
["REV-13", "Audit", "id PK ; audit_record_id nullable sur contrôle de lot ; FK 1:N vers audit_record(id) ; scope RECORD/BATCH proposé.", "VERIFIED — statique / RES-22 ouvert"],
["REV-14", "Append-only et immuabilité", "Privilèges sans UPDATE/DELETE et 20 triggers de protection. Sémantique à tester sur PostgreSQL après GATE-D.", "PROPOSED"],
["REV-15", "Secrets", "Références Vault uniquement, aucun mot de passe SQL. Les CHECK JSON ne sont pas une protection récursive complète.", "PROPOSED"],
["REV-16", "Expand/Contract", "Propriétaire, ordre, journal indépendant, roll-forward et absence de Contract destructif initial documentés.", "PROPOSED"],
["REV-17", "Volumétrie/rétention", "Aucune durée, RPO/RTO, volumétrie ou seuil inventé ; partitionnement initial non retenu.", "TBD / PENDING_APPROVAL"],
["REV-18", "Moindre privilège", "Runtime sans DELETE, sans journal de migration, sans autre schéma ; lecture Confidentiel/Secret non accordée par défaut.", "VERIFIED — statique"],
["REV-19", "Syntaxe SQL", "460 instructions analysées par libpg_query sans exécution ; cela ne remplace pas un test d'exécution.", "VERIFIED — statique"],
["REV-20", "Non-exécution", "Aucune connexion PostgreSQL, aucun DDL/migration exécuté, aucun statut IMPLEMENTED.", "VERIFIED"],
])}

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

{md_table(["Sujet", "Constat", "Traitement dans ce lot"], [
["DB-C01..DB-C09", "La mission et CORE-EXEC-PROMPT les déclarent validés ; CORE-PHYSICAL-DB-MAP et GATE-A indiquent que les définitions officielles manquent et proposent un cadre candidat.", "Cadre de la matrice utilisé pour l'évaluation ; divergence signalée, aucune définition officielle inventée."],
["Placement physique", "La mission le déclare validé ; la matrice v1.2 conserve des affectations PENDING_APPROVAL.", "Placement 5/3 de la mission appliqué ; matrice source non réécrite."],
["GATE-B / réserves", "La mission, la matrice et le prompt déclarent GATE-B franchie ; le dossier de fondations et le registre -2 conservent des statuts ouverts/PENDING_APPROVAL.", "Arbitrages de la mission utilisés comme contexte courant ; réconciliation documentaire demandée avant GATE-D."],
["ERD consolidé", "L'ERD source porte encore une approbation globale à obtenir ; GATE-A émet un acte de validation harmonisée.", "GATE-A retenu comme acte postérieur de validation, sans réécriture du fichier ERD."],
["Rétention et volumétrie", "RES-08/RES-10 restent ouvertes même si GATE-B est déclarée franchie.", "Aucune valeur chiffrée, aucun partitionnement initial."],
])}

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

{md_table(["Test", "Preuve attendue", "Porte"], [
["Exécution isolée du DDL", "Création des schémas/tables/contraintes sans erreur sur PostgreSQL jetable", "GATE-D"],
["Contraintes positives/négatives", "Cas acceptés et rejetés pour PK, FK, UNIQUE, CHECK et dates", "GATE-D"],
["Isolation inter-schémas", "Chaque runtime lit/écrit son schéma et échoue sur tout autre schéma", "GATE-D"],
["Append-only/immuabilité", "INSERT autorisé, UPDATE/DELETE refusés ; cycle de publication autorisé sans modification de contenu", "GATE-D"],
["Audit 1:N conditionnel", "Contrôle RECORD avec FK et contrôle BATCH sans FK d'enregistrement", "GATE-D"],
["UUIDv7/UTC", "Unicité, ordre temporel attendu et fuseaux applicatifs", "GATE-F"],
["Outbox", "Atomicité état/événement, reprise après panne, at-least-once et idempotence consommateur", "GATE-F"],
["Migrations Expand/Contract", "Journal, rejeu contrôlé, roll-forward, sauvegarde et restauration", "GATE-D"],
["Performance/partitionnement", "Plans d'exécution, volumétrie représentative et décision sur les index GIN", "RES-10 / GATE-D"],
["Restauration", "RPO/RTO validés, intégrité post-restauration et rapprochement des incertitudes", "RES-06 / GATE-D"],
])}

## 10. Conclusion

La revue statique ne relève **aucune violation structurelle** des deux bases, du placement 5/3, de l'isolation, du mono-tenant ou de la cardinalité d'audit. Elle ne vaut ni test d'exécution ni approbation de sécurité. Les limites restantes sont des choix de conception ou d'exploitation qui doivent rester visibles jusqu'à leur arbitrage.

**GATE-C : PENDING_APPROVAL. Aucun DDL/migration exécuté. Phase 3 et Phase 4 : non ouvertes.**
"""
write(ROOT / "CORE-SQL-REVIEW-001.md", review)

# Registre des décisions.
decisions = [
["DEC-P2-001", "Placement DB_01 = 5 schémas ; DB_02 = 3 schémas", "Mission Phase 2 / D10", "APPROVED", "Appliqué aux huit dossiers ; divergence avec la matrice candidate conservée."],
["DEC-P2-002", "Traduction des 30 entités logiques en tables singulières", "ERD/DICT/D02", "PROPOSED", "Aucune entité ajoutée au décompte logique."],
["DEC-P2-003", "PK id uuid et UUIDv7 applicatif sans DEFAULT", "D01/D02/GATE-A", "APPROVED (principe) / PROPOSED (traduction)", "Toutes les tables, y compris techniques."],
["DEC-P2-004", "Ajout de 8 outbox + 8 journaux techniques", "D08/D09/D11", "PROPOSED", "À accepter ou refuser au GATE-C."],
["DEC-P2-005", "Aucun partitionnement initial", "DB-C02/DB-C07/RES-08/RES-10", "PROPOSED", "Réévaluation sur volumétrie validée."],
["DEC-P2-006", "Rôles owner/migrator/runtime/readonly par service", "D11/D19", "PROPOSED", "Aucun mot de passe dans le SQL."],
["DEC-P2-007", "Lecture par défaut limitée à Public/Interne", "D19/RES-13/RES-14", "PROPOSED", "Habilitation spécifique pour Confidentiel/Secret."],
["DEC-P2-008", "NUMERIC(19,4) et devise sur trois caractères", "D01/RES-17", "PENDING_APPROVAL", "Aucune précision présentée comme définitive."],
["DEC-P2-009", "Payload/référence avec exclusion mutuelle", "ERD EVT-02/RES-16", "PENDING_APPROVAL", "Le choix de stockage n'est pas fermé."],
["DEC-P2-010", "Snapshots non secrets de configuration/règles", "ERD INT-01/PAY-01", "PROPOSED", "Cohérence intra-schéma par FK composites."],
["DEC-P2-011", "Protection append-only et versions publiées par privilèges/triggers", "ERD/D11/D19", "PROPOSED", "Tests dynamiques requis après GATE-D."],
["DEC-P2-012", "AUDIT_INTEGRITY_CHECK : scopes RECORD/BATCH", "GATE-A/RES-22", "PROPOSED", "Structure 1:N conditionnelle ; mécanisme d'intégrité non fermé."],
["DEC-P2-013", "Aucune durée de rétention ou valeur RPO/RTO chiffrée", "RES-06/RES-08", "TBD", "Aucune valeur inventée."],
["DEC-P2-014", "Aucun DDL/migration/code de production", "Mission/GATE-D/GATE-F", "APPROVED", "Respecté ; analyse syntaxique seulement."],
["DEC-P2-015", "Prononcé de GATE-C", "Registre des portes", "PENDING_APPROVAL", "Non auto-attribué."],
]
write(REG / "REGISTRE_DECISIONS_PHASE2.md", "# Registre des décisions — Phase 2 CORE-MESH\n\nVersion 1.0 — 8 décembre 2026. Les décisions sources ne sont pas réécrites.\n\n" + md_table(["ID", "Décision / proposition", "Source", "Statut", "Portée / limite"], decisions))

reservations = [
["RES-01", "Redis Streams phase 1", "APPROVED (choix) / PENDING_APPROVAL (paramètres)", "Transport retenu par la mission ; paramètres et migration future à documenter."],
["RES-02", "APISIX", "APPROVED (choix)", "Configuration et routes hors Phase 2."],
["RES-03", "Keycloak", "APPROVED (choix)", "Configuration OIDC/SSO et scopes hors Phase 2."],
["RES-04", "HashiCorp Vault", "APPROVED (choix)", "Références seulement dans les configurations."],
["RES-05", "Prometheus + Grafana + Loki + Tempo", "APPROVED (choix)", "Rétention observabilité non chiffrée."],
["RES-06", "Sauvegarde/PITR et HA technique", "TBD (RPO/RTO et fréquences)", "Aucune valeur chiffrée."],
["RES-07", "PostgreSQL managé HA asynchrone", "APPROVED (choix)", "Topologie/géographie à détailler avant exploitation."],
["RES-08", "Rétention/archivage par service", "PENDING_APPROVAL", "Maintenue ouverte ; aucune purge automatique."],
["RES-09", "Mono-tenant", "APPROVED", "Zéro tenant_id/RLS appliqué."],
["RES-10", "SLO, capacité, volumes, performance", "TBD", "Maintenue ouverte ; partitionnement différé."],
["RES-11", "Rotation hybride des clés", "APPROVED (choix)", "Procédures opérationnelles à détailler."],
["RES-12", "Retry/backoff/DLQ/leases", "APPROVED (cadre) / TBD (seuils)", "Aucun seuil chiffré."],
["RES-13", "Classification quatre niveaux", "APPROVED (cadre) / PENDING_APPROVAL (matrice)", "Classifications par table proposées."],
["RES-14", "Identité centralisée et RBAC par service", "APPROVED (principe) / PROPOSED (matrice SQL)", "Rôles et privilèges à tester."],
["RES-15", "JSON Schema, compatibilité, outils EVT-01", "PENDING_APPROVAL", "Phase 4 non ouverte."],
["RES-16", "Payload/taille/stockage EVT-02", "PENDING_APPROVAL", "Deux options représentées, aucune taille fixée."],
["RES-17", "Précision monétaire et opérations incertaines", "PENDING_APPROVAL", "NUMERIC(19,4) proposé."],
["RES-18", "Contrats fournisseurs et anti-rejeu", "PENDING_APPROVAL", "Stratégie sans ID externe ouverte."],
["RES-19", "Numérotation/temporalité/hiérarchie MDM-01", "PENDING_APPROVAL", "Choix physiques proposés."],
["RES-20", "Namespaces/cardinalités/conflits MDM-02", "PENDING_APPROVAL", "Aucune unicité temporelle imposée."],
["RES-21", "Connecteurs/transformation/planification INT-01", "PENDING_APPROVAL", "Snapshots proposés."],
["RES-22", "Intégrité cryptographique et scopes OBS-01", "PENDING_APPROVAL", "Structure 1:N conditionnelle, algorithme non choisi."],
]
write(REG / "REGISTRE_RESERVES_PHASE2.md", "# Registre des réserves — Phase 2 CORE-MESH\n\nVersion 1.0 — 8 décembre 2026.\n\nLes statuts ci-dessous suivent le contexte validé de la mission. Le fichier source `03_CORE_RESERVATIONS_REGISTER-2.md` présente encore toutes les réserves comme ouvertes ; cette divergence n'est pas effacée et doit être réconciliée par addendum.\n\n" + md_table(["ID", "Sujet / choix", "Statut retenu", "Impact Phase 2"], reservations))

risks = [
["RSK-P2-01", "Exécution prématurée du DDL", "Élevé", "BLOCKED", "Avertissements dans chaque fichier, revue statique, arrêt après Phase 2 ; GATE-D requise."],
["RSK-P2-02", "Élargissement non arbitré à 46 tables", "Élevé", "PENDING_APPROVAL", "16 tables techniques comptées séparément et soumises au GATE-C."],
["RSK-P2-03", "Définitions DB-C officielles absentes du corpus", "Moyen", "PENDING_APPROVAL", "Cadre de la matrice utilisé, divergence enregistrée."],
["RSK-P2-04", "Secret imbriqué ou encodé dans JSONB", "Élevé", "PENDING_APPROVAL", "CHECK de premier niveau insuffisant ; validation applicative, minimisation et tests obligatoires."],
["RSK-P2-05", "Volumes inconnus et index inadaptés", "Élevé", "TBD", "Pas de partitionnement initial ; index GIN optionnels ; mesures RES-10."],
["RSK-P2-06", "Rétention non définie", "Élevé", "PENDING_APPROVAL", "Aucune purge automatique ; RES-08 requis."],
["RSK-P2-07", "Précision monétaire inadaptée", "Moyen", "PENDING_APPROVAL", "NUMERIC(19,4) soumis à RES-17 ; aucun float."],
["RSK-P2-08", "Périmètre d'idempotence incorrect", "Élevé", "PENDING_APPROVAL", "Unicité proposée à confirmer et tests de concurrence à réaliser."],
["RSK-P2-09", "Trigger d'immuabilité trop restrictif ou contournable", "Moyen", "PROPOSED", "Tests de cycle et de privilèges après GATE-D ; propriétaire seul peut DDL."],
["RSK-P2-10", "Collision de rôles globaux sur le cluster", "Moyen", "PENDING_APPROVAL", "Inventaire DBA des rôles avant bootstrap ; noms uniques par service proposés."],
["RSK-P2-11", "Risque résiduel sans exécution PostgreSQL", "Moyen", "BLOCKED", "Parseur syntaxique passé ; tests dynamiques réservés à GATE-D."],
["RSK-P2-12", "Divergence de statuts entre documents", "Moyen", "PENDING_APPROVAL", "Addenda de réconciliation à produire, sources préservées."],
["RSK-P2-13", "Fausse assurance d'intégrité d'audit", "Élevé", "PENDING_APPROVAL", "integrity_hash candidat ; RES-22 indispensable avant revendication d'intégrité."],
["RSK-P2-14", "Duplication de payloads sensibles dans outbox/snapshots", "Élevé", "PENDING_APPROVAL", "Minimisation, référence externe privilégiée si approuvée, classification et rétention."],
]
write(REG / "REGISTRE_RISQUES_PHASE2.md", "# Registre des risques — Phase 2 CORE-MESH\n\nVersion 1.0 — 8 décembre 2026.\n\n" + md_table(["ID", "Risque", "Niveau", "Statut", "Traitement / limite"], risks))

modifications = [
["0.1", "8 décembre 2026", "Première génération des 8 dossiers, 30 tables logiques et DDL de proposition.", "Interne", "Remplacée par 1.0 ; aucune source modifiée."],
["0.2", "8 décembre 2026", "Séparation explicite des 16 tables techniques et restriction de la lecture Confidentiel/Secret.", "Interne", "Intégrée à 1.0."],
["0.3", "8 décembre 2026", "Ajout des contrôles de cibles uniques des FK, index automatiques, privilèges et analyse syntaxique sans exécution.", "Interne", "Intégrée à 1.0."],
["1.0", "8 décembre 2026", "Livraison Phase 2 : 8 dossiers, revue, rapport d'avancement, registres et preuves statiques.", "PROPOSED", "Version soumise à revue GATE-C."],
]
write(REG / "REGISTRE_MODIFICATIONS_PHASE2.md", "# Registre des modifications — Phase 2 CORE-MESH\n\n" + md_table(["Version", "Date", "Modification", "Statut", "Trace"], modifications) + "\n\n## Règle\n\nLes documents sources et les versions antérieures sont conservés. Toute correction ultérieure doit créer une nouvelle version ou un addendum, sans réécriture rétroactive silencieuse.\n")

tests = [
["TST-P2-001", "Structure 8 dossiers / placement 5/3", "Statique", "PASS", "791 contrôles globaux ; evidence/static-verification.json"],
["TST-P2-002", "30 entités logiques + 16 tables techniques", "Statique", "PASS", "46 tables proposées, comptages séparés."],
["TST-P2-003", "PK id / UUID / TIMESTAMPTZ / NUMERIC", "Statique", "PASS", "Aucune génération UUIDv7 en base."],
["TST-P2-004", "29 FK intra-schéma et cibles uniques", "Statique", "PASS", "Aucune FK inter-schéma/interbase."],
["TST-P2-005", "Aucun tenant_id / RLS / CREATE DATABASE / accès croisé", "Statique", "PASS", "Recherche et analyse des privilèges."],
["TST-P2-006", "AUDIT_RECORD.PK=id et 1:N conditionnel", "Statique", "PASS", "Contrôle de lot nullable ; scope proposé."],
["TST-P2-007", "Privilèges runtime/readonly", "Statique", "PASS", "Aucun DELETE runtime, aucun journal runtime, lecture sensible restreinte."],
["TST-P2-008", "Syntaxe PostgreSQL", "Parseur libpg_query, sans exécution", "PASS", "460 instructions ; ne remplace pas un test PostgreSQL."],
["TST-P2-009", "Exécution DDL/migration", "Dynamique", "BLOCKED", "Interdite avant GATE-D ; non réalisée."],
["TST-P2-010", "Triggers, rôles, isolation, restauration et performance", "Dynamique", "BLOCKED", "À réaliser après autorisation sur environnement isolé."],
]
write(REG / "REGISTRE_TESTS_LIVRAISONS_PHASE2.md", "# Registre des tests et livraisons — Phase 2 CORE-MESH\n\nVersion 1.0 — 8 décembre 2026.\n\n## Tests\n\n" + md_table(["ID", "Objet", "Mode", "Résultat", "Preuve / limite"], tests) + "\n\n## Livraisons\n\nLes empreintes SHA-256 des fichiers livrés sont consignées dans `MANIFEST.sha256`. Le manifeste ne se référence pas lui-même. La présence d'un fichier dans le manifeste atteste son intégrité documentaire, pas son approbation.\n")

progress = f"""# CORE-PHASE2-PROGRESS-001 — Rapport d'avancement Phase 2

| Champ | Valeur |
|---|---|
| Version | 1.0 — 8 décembre 2026 |
| Statut | **PROPOSED — Phase 2 documentaire livrée, GATE-C non prononcée** |
| Périmètre | CORE-MESH exclusivement |
| Exécution | Aucun DDL, aucune migration, aucun code de production, aucun test PostgreSQL |

{STATUS_WARNING}

## 1. Examiné

- Mission Phase 2 et prérequis déclarés : GATE-A/GATE-B franchies, DB-C01..DB-C09 et placement 5/3 validés.
- 8 modèles logiques et 30 entités de l'ERD v1.1 harmonisé.
- Dictionnaire de données, décisions D01..D20, registre des réserves, plan de préparation et registre des portes.
- Harmonisations GATE-A : webhook, audit, PK `id`, cardinalité conditionnelle et divergences de nommage.
- Règles d'isolation : deux bases, zéro FK interschéma/interbase, zéro accès SQL croisé, mono-tenant.
- Les divergences de statuts entre les documents ont été relevées et conservées.

## 2. Réalisé

- 8 dossiers `CORE-PHYSICAL-DESIGN-001`, un par base logique/service.
- 8 propositions `DDL_PROPOSITION.sql`, toutes marquées NON EXÉCUTÉES.
- 30 tables logiques traduites avec PK `id`, types, FK, UNIQUE, CHECK et index.
- 16 tables techniques clairement séparées : 8 outbox et 8 journaux de migration.
- Rôles, comptes techniques et privilèges minimaux par service ; lecture sensible restreinte.
- Protections append-only/immutabilité, migrations Expand/Contract documentées, volumétrie/rétention sans valeurs inventées.
- Revue `CORE-SQL-REVIEW-001`, registres de décisions/réserves/risques/modifications/tests/livraisons.
- Preuve machine `evidence/static-verification.json` et manifeste SHA-256.

## 3. Testé

- **{EVIDENCE['checks_pass']} contrôles statiques PASS sur {EVIDENCE['checks_total']}**, zéro échec.
- **{EVIDENCE['sql_statements_parsed_without_execution']} instructions SQL analysées syntaxiquement** sans exécution.
- Vérification des 29 FK intra-schéma et de leurs cibles uniques.
- Vérification des 46 tables, des privilèges, des noms d'objets, de l'absence de tenant/RLS/base supplémentaire et des exigences d'audit.
- **Non testé :** exécution PostgreSQL, création effective des rôles, application des privilèges, triggers, concurrence, performance, restauration et reprise.

## 4. Restant

- Revue par l'Architecte et le propriétaire, puis prononcé explicite de GATE-C.
- Arbitrage des 16 tables techniques et des ajouts physiques listés dans les dossiers.
- Réconciliation documentaire DB-C/GATE-B/placement/réserves par addenda.
- Arbitrages RES-06/08/10/12/13/14 et RES-15..22 nécessaires avant DDL final.
- Choix de l'outil de migration, plan de tests dynamiques et preuves d'isolation/restauration.
- Aucune Phase 3 OpenAPI, Phase 4 JSON Schema, Phase 5 sécurité détaillée ou Phase 6 exploitation n'est ouverte par cette livraison.

## 5. Décisions nécessaires

{md_table(["Priorité", "Décision", "Responsable", "Blocage"], [
["GATE-C", "Accepter/refuser les 8 outbox et 8 journaux techniques ; confirmer les traductions physiques.", "Architecte + propriétaire", "Prononcé GATE-C"],
["GATE-C", "Confirmer le traitement des divergences documentaires sans réécriture des sources.", "Architecte", "Traçabilité"],
["GATE-D", "Choisir l'outil de migration et approuver le DDL final après réserves applicables.", "Propriétaire + Architecte", "DDL/migrations"],
["GATE-D", "Valider précision monétaire, payloads, idempotence, rétention, volumétrie et intégrité.", "Propriétaires de domaine", "DDL final et exploitation"],
["GATE-F", "Autoriser explicitement toute implémentation service par service.", "Propriétaire", "Code de production"],
])}

## 6. Risques principaux

Les risques complets figurent dans `registres/REGISTRE_RISQUES_PHASE2.md`. Les plus sensibles sont : élargissement non arbitré aux tables techniques, secret imbriqué dans JSONB, périmètre d'idempotence erroné, volumétrie/rétention inconnues, duplication de payloads et fausse assurance d'intégrité d'audit. Aucun n'est masqué par le résultat des contrôles statiques.

## 7. Fichiers créés

- `README.md`
- `CORE-SQL-REVIEW-001.md`
- `CORE-PHASE2-PROGRESS-001.md`
- `CORE-PHYSICAL-DESIGN-001/<8 dossiers>/CORE-PHYSICAL-DESIGN-001.md`
- `CORE-PHYSICAL-DESIGN-001/<8 dossiers>/DDL_PROPOSITION.sql`
- `registres/REGISTRE_DECISIONS_PHASE2.md`
- `registres/REGISTRE_RESERVES_PHASE2.md`
- `registres/REGISTRE_RISQUES_PHASE2.md`
- `registres/REGISTRE_MODIFICATIONS_PHASE2.md`
- `registres/REGISTRE_TESTS_LIVRAISONS_PHASE2.md`
- `evidence/static-verification.json`
- `tools/model.py`, `tools/generate_phase2.py`, `tools/verify_phase2.py` — outillage documentaire, sans connexion PostgreSQL.
- `MANIFEST.sha256`

## 8. Prochaines actions

1. Soumettre les huit dossiers et la revue à l'Architecte.
2. Trancher les propositions techniques et enregistrer les décisions dans une nouvelle version.
3. Produire les addenda de réconciliation documentaire nécessaires.
4. Prononcer ou refuser GATE-C explicitement ; ne pas l'auto-attribuer.
5. Après GATE-C seulement, préparer le dossier GATE-D et les tests sur PostgreSQL isolé.
6. Ne commencer ni OpenAPI, ni JSON Schema, ni implémentation dans cette livraison.

**Arrêt respecté après la Phase 2.**
"""
write(ROOT / "CORE-PHASE2-PROGRESS-001.md", progress)

print(json.dumps({"review": str(ROOT / "CORE-SQL-REVIEW-001.md"), "progress": str(ROOT / "CORE-PHASE2-PROGRESS-001.md"), "totals": TOTAL}, ensure_ascii=False))
