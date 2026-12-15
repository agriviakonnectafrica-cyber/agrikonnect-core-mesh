| Champ | Valeur |
|---|---|
| Référence | REGISTRE-RISQUES-PHASES-3-4 |
| Version | 1.0 — 8 décembre 2026 |
| Statut | **PROPOSED / PENDING_APPROVAL** |
| Périmètre | CORE-MESH, COMP-01..06 et interfaces uniquement |
| Autorisation déclarée | `GATE-C` déclarée franchie par `AGRIKONNECT-CORE-GATE-C-PRONONCE-001` v1.0 ; acte non disponible dans le workspace, contenu non vérifié |
| Porte de sortie | **`GATE-E` non prononcée** |
| Exécution | **Aucun DDL, aucune migration, aucun code de production, aucun déploiement** |

> **PROPOSITION NON APPROUVÉE.** La déclaration du propriétaire relative à `GATE-C` est conservée comme telle ; elle n'est pas présentée comme une vérification documentaire. Les validations ci-dessous portent sur les artefacts de contrats, pas sur une implémentation.

# Registre des risques — Phases 3 et 4

| ID | Risque | Niveau | Traitement / statut |
|---|---|---|---|
| RSK-P34-001 | L'acte `AGRIKONNECT-CORE-GATE-C-PRONONCE-001` v1.0 est déclaré mais absent des fichiers accessibles. | Élevé | Conserver la déclaration comme déclaration, ne pas en vérifier le contenu ; demander le dépôt de l'acte avant approbation. **PENDING_APPROVAL**. |
| RSK-P34-002 | Les contrats d'idempotence pourraient être pris pour une persistance déjà acquise. | Élevé | Dépendances d'addendum et tests explicités ; **BLOCKED** pour implémentation avant arbitrage. |
| RSK-P34-003 | Le choix payload JSONB/référence reste ouvert. | Moyen | Les deux modes sont contractuellement séparés ; décision `RES-16` requise. |
| RSK-P34-004 | Les consommateurs proposés peuvent être incomplets ou surévalués. | Moyen | Registre EVT-01 à confirmer par les propriétaires, sans inventer de consommateurs métier. |
| RSK-P34-005 | Les validations locales ne prouvent pas le comportement runtime. | Élevé | Tests d'intégration/sécurité/reprise requis après les portes ; aucune revendication runtime. |
| RSK-P34-006 | Les noms et payloads pourraient être considérés comme approuvés par leur seule génération. | Moyen | Statut `PROPOSED` dans les artefacts ; revue et `GATE-E` requises. |
| RSK-P34-007 | Divergence MDM-01-D03 (item_code stable dans le domaine) et proposition Phase 2 limitée à la version. | Moyen | Conserver l'écart, demander un addendum ; ne pas corriger silencieusement les contrats Phase 2. |
| RSK-P34-008 | Les tests négatifs et la baseline pourraient donner une fausse assurance de compatibilité historique. | Moyen | Baseline initiale clairement indiquée ; tests contre versions publiées à venir. |
| RSK-P34-009 | Les paramètres non chiffrés de retry/DLQ/rétention pourraient être complétés par hypothèse. | Élevé | Contrôles automatiques `TBD` et registre RES-12/RES-08 ; arbitrage requis. |
