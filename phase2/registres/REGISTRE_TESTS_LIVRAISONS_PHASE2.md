# Registre des tests et livraisons — Phase 2 CORE-MESH

Version 1.0 — 8 décembre 2026.

## Tests

| ID | Objet | Mode | Résultat | Preuve / limite |
|---|---|---|---|---|
| TST-P2-001 | Structure 8 dossiers / placement 5/3 | Statique | PASS | 791 contrôles globaux ; evidence/static-verification.json |
| TST-P2-002 | 30 entités logiques + 16 tables techniques | Statique | PASS | 46 tables proposées, comptages séparés. |
| TST-P2-003 | PK id / UUID / TIMESTAMPTZ / NUMERIC | Statique | PASS | Aucune génération UUIDv7 en base. |
| TST-P2-004 | 29 FK intra-schéma et cibles uniques | Statique | PASS | Aucune FK inter-schéma/interbase. |
| TST-P2-005 | Aucun tenant_id / RLS / CREATE DATABASE / accès croisé | Statique | PASS | Recherche et analyse des privilèges. |
| TST-P2-006 | AUDIT_RECORD.PK=id et 1:N conditionnel | Statique | PASS | Contrôle de lot nullable ; scope proposé. |
| TST-P2-007 | Privilèges runtime/readonly | Statique | PASS | Aucun DELETE runtime, aucun journal runtime, lecture sensible restreinte. |
| TST-P2-008 | Syntaxe PostgreSQL | Parseur libpg_query, sans exécution | PASS | 460 instructions ; ne remplace pas un test PostgreSQL. |
| TST-P2-009 | Exécution DDL/migration | Dynamique | BLOCKED | Interdite avant GATE-D ; non réalisée. |
| TST-P2-010 | Triggers, rôles, isolation, restauration et performance | Dynamique | BLOCKED | À réaliser après autorisation sur environnement isolé. |

## Livraisons

Les empreintes SHA-256 des fichiers livrés sont consignées dans `MANIFEST.sha256`. Le manifeste ne se référence pas lui-même. La présence d'un fichier dans le manifeste atteste son intégrité documentaire, pas son approbation.
