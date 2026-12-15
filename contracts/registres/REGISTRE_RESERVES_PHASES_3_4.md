| Champ | Valeur |
|---|---|
| Référence | REGISTRE-RESERVES-PHASES-3-4 |
| Version | 1.0 — 8 décembre 2026 |
| Statut | **PROPOSED / PENDING_APPROVAL** |
| Périmètre | CORE-MESH, COMP-01..06 et interfaces uniquement |
| Autorisation déclarée | `GATE-C` déclarée franchie par `AGRIKONNECT-CORE-GATE-C-PRONONCE-001` v1.0 ; acte non disponible dans le workspace, contenu non vérifié |
| Porte de sortie | **`GATE-E` non prononcée** |
| Exécution | **Aucun DDL, aucune migration, aucun code de production, aucun déploiement** |

> **PROPOSITION NON APPROUVÉE.** La déclaration du propriétaire relative à `GATE-C` est conservée comme telle ; elle n'est pas présentée comme une vérification documentaire. Les validations ci-dessous portent sur les artefacts de contrats, pas sur une implémentation.

# Registre des réserves — Phases 3 et 4

| ID | Statut conservé | Effet sur les contrats |
|---|---|---|
| RES-01 | APPROVED (choix) / PENDING_APPROVAL (paramètres) | Redis Streams retenu ; topologie/paramètres non chiffrés. |
| RES-02 | APPROVED (choix) | Routage APISIX non configuré. |
| RES-03 | APPROVED (choix) | URL OIDC et configuration Keycloak non opérationnelles. |
| RES-04 | APPROVED (choix) | Seules des références de secrets sont prévues. |
| RES-05 | APPROVED (choix) | Observabilité à configurer, sans rétention inventée. |
| RES-06 | TBD | Aucun RPO/RTO ou test de restauration revendiqué. |
| RES-07 | APPROVED (choix) | Topologie HA non testée. |
| RES-08 | PENDING_APPROVAL / ouverte | Aucune durée de rétention. |
| RES-09 | APPROVED | Mono-tenant appliqué : zéro tenantId/RLS. |
| RES-10 | TBD / ouverte | Aucune borne de pagination ou capacité chiffrée. |
| RES-11 | APPROVED (choix) | Rotation des clés non implémentée. |
| RES-12 | APPROVED (cadre) / TBD (seuils) | Retry/backoff/DLQ/baux documentés sans nombres. |
| RES-13 | APPROVED (cadre) / PENDING_APPROVAL (matrice) | Classifications proposées par événement. |
| RES-14 | APPROVED (principe) / PROPOSED (matrice) | Scopes proposés, tests d'autorisation à faire. |
| RES-15 | PENDING_APPROVAL | JSON Schema 2020-12, SemVer, BACKWARD et outillage proposés. |
| RES-16 | PENDING_APPROVAL | Payload inline/référencé non tranché, taille TBD. |
| RES-17 | PENDING_APPROVAL | Précision monétaire, opérations et idempotence durable à confirmer. |
| RES-18 | PENDING_APPROVAL | Algorithmes de signature, anti-rejeu et stratégie sans ID externe à confirmer. |
| RES-19 | PENDING_APPROVAL | Numérotation, temporalité, hiérarchie et identité interversions non tranchées. |
| RES-20 | PENDING_APPROVAL | Normalisation, cardinalités, conflits et imports non tranchés. |
| RES-21 | PENDING_APPROVAL | Connecteurs, transformation, planification et idempotence à confirmer. |
| RES-22 | PENDING_APPROVAL | Mécanisme d'intégrité et scopes d'audit non choisis. |
