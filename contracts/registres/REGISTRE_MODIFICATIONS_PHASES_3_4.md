| Champ | Valeur |
|---|---|
| Référence | REGISTRE-MODIFICATIONS-PHASES-3-4 |
| Version | 1.0 — 8 décembre 2026 |
| Statut | **PROPOSED / PENDING_APPROVAL** |
| Périmètre | CORE-MESH, COMP-01..06 et interfaces uniquement |
| Autorisation déclarée | `GATE-C` déclarée franchie par `AGRIKONNECT-CORE-GATE-C-PRONONCE-001` v1.0 ; acte non disponible dans le workspace, contenu non vérifié |
| Porte de sortie | **`GATE-E` non prononcée** |
| Exécution | **Aucun DDL, aucune migration, aucun code de production, aucun déploiement** |

> **PROPOSITION NON APPROUVÉE.** La déclaration du propriétaire relative à `GATE-C` est conservée comme telle ; elle n'est pas présentée comme une vérification documentaire. Les validations ci-dessous portent sur les artefacts de contrats, pas sur une implémentation.

# Registre des modifications — Phases 3 et 4

| ID | Modification | Statut | Trace |
|---|---|---|---|
| MOD-P34-001 | Génération initiale des huit spécifications OpenAPI 3.1 | TESTED | 73 chemins, 103 opérations, validateur PASS. |
| MOD-P34-002 | Alignement des ressources sur le modèle physique Phase 2 | TESTED | Contrôles `API-MAP-*`. |
| MOD-P34-003 | Minimisation de `transformationRules` en `writeOnly` | TESTED | Régénération et 1020 contrôles API PASS. |
| MOD-P34-004 | Création de l'enveloppe, de 25 payloads et du catalogue événementiel | TESTED | 61 schémas, 58 exemples PASS. |
| MOD-P34-005 | Couverture complétée des cycles EVT, webhooks et correspondances | TESTED | Catalogue porté à 58 types ; baseline initiale. |
| MOD-P34-006 | Versionnement des `$id` et verrouillage `eventType`/`eventVersion`/`schemaVersion` | TESTED | Tests négatifs de version et de mauvais schéma. |
| MOD-P34-007 | Ajout des tests négatifs et de la politique de compatibilité | TESTED | 22/22 rejets attendus ; 58/58 baseline inchangée. |
| MOD-P34-008 | Documentation Outbox/relay et des dépendances d'idempotence durable | PROPOSED | Aucun addendum DDL appliqué. |
