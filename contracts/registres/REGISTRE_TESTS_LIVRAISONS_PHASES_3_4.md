| Champ | Valeur |
|---|---|
| Référence | REGISTRE-TESTS-LIVRAISONS-PHASES-3-4 |
| Version | 1.0 — 8 décembre 2026 |
| Statut | **PROPOSED / PENDING_APPROVAL** |
| Périmètre | CORE-MESH, COMP-01..06 et interfaces uniquement |
| Autorisation déclarée | `GATE-C` déclarée franchie par `AGRIKONNECT-CORE-GATE-C-PRONONCE-001` v1.0 ; acte non disponible dans le workspace, contenu non vérifié |
| Porte de sortie | **`GATE-E` non prononcée** |
| Exécution | **Aucun DDL, aucune migration, aucun code de production, aucun déploiement** |

> **PROPOSITION NON APPROUVÉE.** La déclaration du propriétaire relative à `GATE-C` est conservée comme telle ; elle n'est pas présentée comme une vérification documentaire. Les validations ci-dessous portent sur les artefacts de contrats, pas sur une implémentation.

# Registre des tests et livraisons — Phases 3 et 4

## Tests

| ID | Objet | Mode | Résultat | Preuve / limite |
|---|---|---|---|---|
| TST-P34-001 | Validité OpenAPI 3.1 des huit spécifications | Automatique | PASS 8/8 | `evidence/openapi-validation.json` |
| TST-P34-002 | Contrôles API transverses | Automatique/statique | PASS 1020/1020 | Placement, sécurité, erreurs, pagination, idempotence, absence DELETE/tenant/secrets. |
| TST-P34-003 | Méta-validation JSON Schema 2020-12 | Automatique | PASS 61/61 | `evidence/jsonschema-validation.json` |
| TST-P34-004 | Exemples valides | Automatique | PASS 58/58 | Un exemple par type d'événement. |
| TST-P34-005 | Tests négatifs | Automatique | PASS 22/22 rejets attendus | `CORE-EVENT-CONTRACTS-001/tests/negative-results.json` |
| TST-P34-006 | Contrôles événementiels complémentaires | Automatique/statique | PASS 1204/1204 | Catalogue, enveloppe, partition, idempotence, transport. |
| TST-P34-007 | Immutabilité de la baseline | SHA-256 | PASS 58/58 | Baseline initiale ; pas d'historique publié antérieur. |
| TST-P34-008 | Exécution API/NestJS/Redis/Keycloak/PostgreSQL | Dynamique | BLOCKED | Non autorisée et non réalisée. |
| TST-P34-009 | Rejeu, concurrence, panne, restauration et performance | Dynamique | BLOCKED | À réaliser après autorisations et implémentation. |
| TST-P34-010 | Prononcé de GATE-E | Gouvernance | PENDING_APPROVAL | Non réalisé ; relève du propriétaire. |

## Livraisons

Les empreintes SHA-256 des fichiers du lot sont consignées dans `MANIFEST.sha256`. Le manifeste ne se référence pas lui-même. Une empreinte atteste l'intégrité d'un fichier, pas son approbation.
