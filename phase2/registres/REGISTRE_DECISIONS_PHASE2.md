# Registre des décisions — Phase 2 CORE-MESH

Version 1.0 — 8 décembre 2026. Les décisions sources ne sont pas réécrites.

| ID | Décision / proposition | Source | Statut | Portée / limite |
|---|---|---|---|---|
| DEC-P2-001 | Placement DB_01 = 5 schémas ; DB_02 = 3 schémas | Mission Phase 2 / D10 | APPROVED | Appliqué aux huit dossiers ; divergence avec la matrice candidate conservée. |
| DEC-P2-002 | Traduction des 30 entités logiques en tables singulières | ERD/DICT/D02 | PROPOSED | Aucune entité ajoutée au décompte logique. |
| DEC-P2-003 | PK id uuid et UUIDv7 applicatif sans DEFAULT | D01/D02/GATE-A | APPROVED (principe) / PROPOSED (traduction) | Toutes les tables, y compris techniques. |
| DEC-P2-004 | Ajout de 8 outbox + 8 journaux techniques | D08/D09/D11 | PROPOSED | À accepter ou refuser au GATE-C. |
| DEC-P2-005 | Aucun partitionnement initial | DB-C02/DB-C07/RES-08/RES-10 | PROPOSED | Réévaluation sur volumétrie validée. |
| DEC-P2-006 | Rôles owner/migrator/runtime/readonly par service | D11/D19 | PROPOSED | Aucun mot de passe dans le SQL. |
| DEC-P2-007 | Lecture par défaut limitée à Public/Interne | D19/RES-13/RES-14 | PROPOSED | Habilitation spécifique pour Confidentiel/Secret. |
| DEC-P2-008 | NUMERIC(19,4) et devise sur trois caractères | D01/RES-17 | PENDING_APPROVAL | Aucune précision présentée comme définitive. |
| DEC-P2-009 | Payload/référence avec exclusion mutuelle | ERD EVT-02/RES-16 | PENDING_APPROVAL | Le choix de stockage n'est pas fermé. |
| DEC-P2-010 | Snapshots non secrets de configuration/règles | ERD INT-01/PAY-01 | PROPOSED | Cohérence intra-schéma par FK composites. |
| DEC-P2-011 | Protection append-only et versions publiées par privilèges/triggers | ERD/D11/D19 | PROPOSED | Tests dynamiques requis après GATE-D. |
| DEC-P2-012 | AUDIT_INTEGRITY_CHECK : scopes RECORD/BATCH | GATE-A/RES-22 | PROPOSED | Structure 1:N conditionnelle ; mécanisme d'intégrité non fermé. |
| DEC-P2-013 | Aucune durée de rétention ou valeur RPO/RTO chiffrée | RES-06/RES-08 | TBD | Aucune valeur inventée. |
| DEC-P2-014 | Aucun DDL/migration/code de production | Mission/GATE-D/GATE-F | APPROVED | Respecté ; analyse syntaxique seulement. |
| DEC-P2-015 | Prononcé de GATE-C | Registre des portes | PENDING_APPROVAL | Non auto-attribué. |
