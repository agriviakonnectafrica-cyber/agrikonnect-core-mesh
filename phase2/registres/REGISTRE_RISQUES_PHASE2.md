# Registre des risques — Phase 2 CORE-MESH

Version 1.0 — 8 décembre 2026.

| ID | Risque | Niveau | Statut | Traitement / limite |
|---|---|---|---|---|
| RSK-P2-01 | Exécution prématurée du DDL | Élevé | BLOCKED | Avertissements dans chaque fichier, revue statique, arrêt après Phase 2 ; GATE-D requise. |
| RSK-P2-02 | Élargissement non arbitré à 46 tables | Élevé | PENDING_APPROVAL | 16 tables techniques comptées séparément et soumises au GATE-C. |
| RSK-P2-03 | Définitions DB-C officielles absentes du corpus | Moyen | PENDING_APPROVAL | Cadre de la matrice utilisé, divergence enregistrée. |
| RSK-P2-04 | Secret imbriqué ou encodé dans JSONB | Élevé | PENDING_APPROVAL | CHECK de premier niveau insuffisant ; validation applicative, minimisation et tests obligatoires. |
| RSK-P2-05 | Volumes inconnus et index inadaptés | Élevé | TBD | Pas de partitionnement initial ; index GIN optionnels ; mesures RES-10. |
| RSK-P2-06 | Rétention non définie | Élevé | PENDING_APPROVAL | Aucune purge automatique ; RES-08 requis. |
| RSK-P2-07 | Précision monétaire inadaptée | Moyen | PENDING_APPROVAL | NUMERIC(19,4) soumis à RES-17 ; aucun float. |
| RSK-P2-08 | Périmètre d'idempotence incorrect | Élevé | PENDING_APPROVAL | Unicité proposée à confirmer et tests de concurrence à réaliser. |
| RSK-P2-09 | Trigger d'immuabilité trop restrictif ou contournable | Moyen | PROPOSED | Tests de cycle et de privilèges après GATE-D ; propriétaire seul peut DDL. |
| RSK-P2-10 | Collision de rôles globaux sur le cluster | Moyen | PENDING_APPROVAL | Inventaire DBA des rôles avant bootstrap ; noms uniques par service proposés. |
| RSK-P2-11 | Risque résiduel sans exécution PostgreSQL | Moyen | BLOCKED | Parseur syntaxique passé ; tests dynamiques réservés à GATE-D. |
| RSK-P2-12 | Divergence de statuts entre documents | Moyen | PENDING_APPROVAL | Addenda de réconciliation à produire, sources préservées. |
| RSK-P2-13 | Fausse assurance d'intégrité d'audit | Élevé | PENDING_APPROVAL | integrity_hash candidat ; RES-22 indispensable avant revendication d'intégrité. |
| RSK-P2-14 | Duplication de payloads sensibles dans outbox/snapshots | Élevé | PENDING_APPROVAL | Minimisation, référence externe privilégiée si approuvée, classification et rétention. |
