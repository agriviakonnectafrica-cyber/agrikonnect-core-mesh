| Champ | Valeur |
|---|---|
| Référence | AGRIKONNECT-CORE-CONTRACT-VERIFICATION-001 |
| Version | 1.0 — 8 décembre 2026 |
| Statut | **PROPOSED / PENDING_APPROVAL** |
| Périmètre | CORE-MESH, COMP-01..06 et interfaces uniquement |
| Autorisation déclarée | `GATE-C` déclarée franchie par `AGRIKONNECT-CORE-GATE-C-PRONONCE-001` v1.0 ; acte non disponible dans le workspace, contenu non vérifié |
| Porte de sortie | **`GATE-E` non prononcée** |
| Exécution | **Aucun DDL, aucune migration, aucun code de production, aucun déploiement** |

> **PROPOSITION NON APPROUVÉE.** La déclaration du propriétaire relative à `GATE-C` est conservée comme telle ; elle n'est pas présentée comme une vérification documentaire. Les validations ci-dessous portent sur les artefacts de contrats, pas sur une implémentation.

# Récapitulatif des vérifications OpenAPI et JSON Schema

## 1. Résultats reproductibles

| Contrôle | Outil / version | Résultat | Preuve |
|---|---|---|---|
| 8 spécifications OpenAPI 3.1 | `openapi-spec-validator 0.9.0` + `openapi-schema-validator 0.9.0` | **8/8 PASS** | `evidence/openapi-validation.json` |
| Chemins / opérations | Analyse YAML | **73 / 103** | `CORE-API-CONTRACTS-001/api-index.json` |
| Contrôles API complémentaires | `python tools/verify_openapi.py` | **1020/1020 PASS** | placement, sécurité, erreurs, pagination, idempotence, absence DELETE/tenant/secrets |
| 61 JSON Schema 2020-12 | `jsonschema 4.26.0`, `check_schema`, assertions de format | **61/61 PASS** | `evidence/jsonschema-validation.json` |
| Exemples d'événements | Validation contre chaque schéma événementiel | **58/58 PASS** | `CORE-EVENT-CONTRACTS-001/examples/` |
| Tests négatifs | Documents invalides soumis au validateur | **22/22 rejetés comme attendu** | `CORE-EVENT-CONTRACTS-001/tests/negative-results.json` |
| Contrôles événements complémentaires | `python tools/verify_events.py` | **1204/1204 PASS** | enveloppe, catalogue, métadonnées, partition, idempotence, Outbox/relay |
| Compatibilité de baseline | SHA-256 des 58 schémas | **58/58 inchangés** | `evidence/event-compatibility.json` |
| Intégrité globale et manifeste | `python tools/verify_all.py` | **13/13 PASS** | `evidence/global-verification.json` |

Commandes de vérification :

```bash
cd core-mesh-contracts
python -m pip install -r requirements-contracts.txt
python tools/verify_openapi.py
python tools/verify_events.py
python tools/verify_all.py
```

Les générateurs déterministes sont fournis dans `tools/`. La baseline ne doit être régénérée qu'après revue explicite avec `python tools/update_compatibility_baseline.py`.

## 2. Contrôles négatifs couverts

Champs obligatoires manquants, UUID non v7, date-time invalide, type/version incohérents, classification invalide, présence simultanée ou absence des deux modes de payload, `tenantId`, propriétés supplémentaires, montant négatif, montant sans devise, référence de webhook sans opération, contrôle d'audit `RECORD` sans enregistrement, schéma d'un autre événement, traceparent invalide.

## 3. Ce que ces résultats ne prouvent pas

- aucune exécution PostgreSQL, DDL ou migration ;
- aucun test de sécurité, de charge, de restauration ou de reprise après panne ;
- aucune validation runtime Keycloak/APISIX/Redis/Vault ;
- aucune validation contre un registre d'événements déjà publié ou un historique de compatibilité antérieur : la baseline fournie est la **baseline initiale du lot** ;
- aucune approbation `GATE-E`, aucune implémentation et aucun déploiement.
