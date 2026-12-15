# CORE-MESH — Phase 2 — Conception physique documentaire

**Références :** `CORE-PHYSICAL-DESIGN-001` et `CORE-SQL-REVIEW-001`  
**Version :** 1.0  
**Date de consolidation :** 8 décembre 2026  
**Statut global :** **PROPOSED — en attente de revue et de prononcé GATE-C**

> **STATUT : PROPOSED — PROPOSITION NON APPROUVÉE.** DDL non exécuté, migration non exécutée, aucun code de production. Aucune création de base, de schéma ou de rôle n'est réalisée par ce livrable. GATE-D, GATE-E et GATE-F restent requises selon leur objet.

## Contenu

| Service | Base physique | Schéma | Entités logiques | Tables techniques proposées | Dossier | Statut |
|---|---|---|---|---|---|---|
| CORE-EVT-01 | AGRIKONNECT_DB_02 | core_event_registry | 4 | 2 | `01-core-event-registry/CORE-PHYSICAL-DESIGN-001.md` | PROPOSED |
| CORE-EVT-02 | AGRIKONNECT_DB_02 | core_event_relay | 3 | 2 | `02-core-event-relay/CORE-PHYSICAL-DESIGN-001.md` | PROPOSED |
| CORE-PAY-01 | AGRIKONNECT_DB_01 | core_payment_connector | 4 | 2 | `03-core-payment-connector/CORE-PHYSICAL-DESIGN-001.md` | PROPOSED |
| CORE-PAY-02 | AGRIKONNECT_DB_01 | core_payment_webhook | 3 | 2 | `04-core-payment-webhook/CORE-PHYSICAL-DESIGN-001.md` | PROPOSED |
| CORE-MDM-01 | AGRIKONNECT_DB_01 | core_reference_data | 4 | 2 | `05-core-reference-data/CORE-PHYSICAL-DESIGN-001.md` | PROPOSED |
| CORE-MDM-02 | AGRIKONNECT_DB_01 | core_identifier_mapping | 4 | 2 | `06-core-identifier-mapping/CORE-PHYSICAL-DESIGN-001.md` | PROPOSED |
| CORE-INT-01 | AGRIKONNECT_DB_02 | core_external_integration | 5 | 2 | `07-core-external-integration/CORE-PHYSICAL-DESIGN-001.md` | PROPOSED |
| CORE-OBS-01 | AGRIKONNECT_DB_01 | core_audit_event | 3 | 2 | `08-core-audit-event/CORE-PHYSICAL-DESIGN-001.md` | PROPOSED |

- **30 entités logiques** sont traduites en 30 tables `id uuid` PK.
- **16 tables techniques** sont proposées séparément : 8 outbox et 8 journaux de migration. Leur instanciation définitive doit être arbitrée au GATE-C ; elles ne modifient pas le décompte logique validé.
- Les deux seules bases nommées sont `AGRIKONNECT_DB_01` et `AGRIKONNECT_DB_02`.
- Aucun DDL, aucune migration et aucun test PostgreSQL n'a été exécuté. Les contrôles réalisés sont statiques/documentaires.
- `GATE-C` n'est pas prononcée par ce livrable. Les Phases 3 et 4 ne sont pas ouvertes.

## Organisation

- `CORE-PHYSICAL-DESIGN-001/` : huit dossiers et huit propositions DDL.
- `CORE-SQL-REVIEW-001.md` : revue transversale et résultats des contrôles statiques.
- `CORE-PHASE2-PROGRESS-001.md` : examiné / réalisé / testé / restant / décisions / risques / fichiers / prochaines actions.
- `registres/` : décisions, réserves, risques, modifications, tests et livraisons.
- `evidence/static-verification.json` : preuves machine des contrôles statiques.
- `tools/` : générateur et vérificateur documentaires, sans connexion à PostgreSQL.

## Règles de lecture

`APPROVED` n'est utilisé que pour un principe ou un arbitrage explicitement validé dans la mission ou les sources. `PROPOSED` désigne les choix physiques soumis à revue. `PENDING_APPROVAL` et `TBD` conservent les décisions ouvertes. Aucun statut `IMPLEMENTED` n'est revendiqué.
