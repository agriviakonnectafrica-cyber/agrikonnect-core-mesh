| Champ | Valeur |
|---|---|
| Référence | AGRIKONNECT-CORE-PHASE3-4-PROGRESS-001 |
| Version | 1.0 — 8 décembre 2026 |
| Statut | **PROPOSED / PENDING_APPROVAL** |
| Périmètre | CORE-MESH, COMP-01..06 et interfaces uniquement |
| Autorisation déclarée | `GATE-C` déclarée franchie par `AGRIKONNECT-CORE-GATE-C-PRONONCE-001` v1.0 ; acte non disponible dans le workspace, contenu non vérifié |
| Porte de sortie | **`GATE-E` non prononcée** |
| Exécution | **Aucun DDL, aucune migration, aucun code de production, aucun déploiement** |

> **PROPOSITION NON APPROUVÉE.** La déclaration du propriétaire relative à `GATE-C` est conservée comme telle ; elle n'est pas présentée comme une vérification documentaire. Les validations ci-dessous portent sur les artefacts de contrats, pas sur une implémentation.

# Rapport d'avancement — Phases 3 et 4 CORE-MESH

## 1. Examiné

- Corpus CORE et décisions D01..D20, contraintes de placement 5/3, mono-tenant, isolation et audit.
- Modèle physique Phase 2 : 30 entités logiques et 16 tables techniques proposées, sans les transformer en acquis approuvés.
- Décisions MDM consolidées, cycles de vie candidats, exigences Outbox/relay, réserves RES-01..RES-22.
- Déclaration du propriétaire relative à `GATE-C`, sans acte disponible pour vérification.

## 2. Réalisé

- **Phase 3** : huit fichiers OpenAPI 3.1 autonomes, 73 chemins et 103 opérations, alignés sur les huit schémas Phase 2.
- OAuth2/OIDC, scopes, erreurs D08, pagination, idempotence, concurrence, dépréciation documentée, absence de DELETE/tenant/secrets.
- **Phase 4** : enveloppe standard, 25 payloads, 58 événements, 61 schémas, 58 exemples, baseline BACKWARD, transport Outbox/relay et 22 tests négatifs.
- Dépendances d'idempotence durable et addenda Outbox/inbox documentés sans modification du modèle physique.
- Registres de décisions, réserves, risques, modifications, tests et livraisons.

## 3. Testé

- OpenAPI : **8/8 valides**, **1020/1020 contrôles PASS**.
- JSON Schema : **61/61 méta-validés**, **58/58 exemples valides**, **22/22 invalides rejetés**, **1204/1204 contrôles PASS**.
- Baseline : **58/58 schémas inchangés** par rapport à la baseline initiale créée pour ce lot.
- Aucun échec restant dans les rapports de validation.

## 4. Restant / non réalisé

- Revue et approbation des contrats par les propriétaires ; **`GATE-E` non prononcée**.
- Approbation des noms, payloads, consommateurs, classifications et règles d'idempotence.
- Arbitrages RES-15/RES-16/RES-17/RES-18/RES-19/RES-20/RES-21/RES-22 et RES-08/RES-10/RES-12.
- Addenda physiques et implémentation de la déduplication durable ; aucun DDL exécuté.
- Tests runtime, sécurité, contrats contre environnements, reprise sur panne, performance et restauration.
- Vérification de compatibilité contre un historique de schémas antérieur publié, non disponible.

## 5. Décisions nécessaires

1. Déposer et vérifier l'acte `AGRIKONNECT-CORE-GATE-C-PRONONCE-001` v1.0 et ses arbitrages, notamment les 16 tables techniques.
2. Approuver ou amender le format 2020-12/SemVer/BACKWARD et la baseline des 58 événements (`RES-15`).
3. Trancher payload inline/référence et taille (`RES-16`).
4. Choisir le magasin de déduplication durable et les addenda Outbox/inbox.
5. Confirmer les consommateurs et la matrice RBAC/scopes.
6. Arbitrer les seuils opérationnels sans les déduire des contrats.

## 6. Fichiers principaux

- `CORE-API-CONTRACTS-001/` : huit spécifications, index et documentation API.
- `CORE-EVENT-CONTRACTS-001/` : catalogue, enveloppe, payloads, schémas, exemples, baseline et tests.
- `CORE-CONTRACT-VERIFICATION-001.md` : synthèse des validations.
- `evidence/` : preuves OpenAPI, JSON Schema et compatibilité.
- `registres/` : décisions, réserves, risques, modifications, tests et livraisons.
- `tools/` : générateurs, validateurs et construction du manifeste.
- `MANIFEST.sha256` : empreintes du lot.

## 7. Prochaines actions

Soumettre le lot à la revue des contrats, consigner les décisions et addenda, puis seulement présenter une demande de `GATE-E`. Ne pas démarrer l'implémentation sur la seule base de ces validations.
