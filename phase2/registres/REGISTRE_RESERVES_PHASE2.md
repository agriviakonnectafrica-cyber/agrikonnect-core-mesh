# Registre des réserves — Phase 2 CORE-MESH

Version 1.0 — 8 décembre 2026.

Les statuts ci-dessous suivent le contexte validé de la mission. Le fichier source `03_CORE_RESERVATIONS_REGISTER-2.md` présente encore toutes les réserves comme ouvertes ; cette divergence n'est pas effacée et doit être réconciliée par addendum.

| ID | Sujet / choix | Statut retenu | Impact Phase 2 |
|---|---|---|---|
| RES-01 | Redis Streams phase 1 | APPROVED (choix) / PENDING_APPROVAL (paramètres) | Transport retenu par la mission ; paramètres et migration future à documenter. |
| RES-02 | APISIX | APPROVED (choix) | Configuration et routes hors Phase 2. |
| RES-03 | Keycloak | APPROVED (choix) | Configuration OIDC/SSO et scopes hors Phase 2. |
| RES-04 | HashiCorp Vault | APPROVED (choix) | Références seulement dans les configurations. |
| RES-05 | Prometheus + Grafana + Loki + Tempo | APPROVED (choix) | Rétention observabilité non chiffrée. |
| RES-06 | Sauvegarde/PITR et HA technique | TBD (RPO/RTO et fréquences) | Aucune valeur chiffrée. |
| RES-07 | PostgreSQL managé HA asynchrone | APPROVED (choix) | Topologie/géographie à détailler avant exploitation. |
| RES-08 | Rétention/archivage par service | PENDING_APPROVAL | Maintenue ouverte ; aucune purge automatique. |
| RES-09 | Mono-tenant | APPROVED | Zéro tenant_id/RLS appliqué. |
| RES-10 | SLO, capacité, volumes, performance | TBD | Maintenue ouverte ; partitionnement différé. |
| RES-11 | Rotation hybride des clés | APPROVED (choix) | Procédures opérationnelles à détailler. |
| RES-12 | Retry/backoff/DLQ/leases | APPROVED (cadre) / TBD (seuils) | Aucun seuil chiffré. |
| RES-13 | Classification quatre niveaux | APPROVED (cadre) / PENDING_APPROVAL (matrice) | Classifications par table proposées. |
| RES-14 | Identité centralisée et RBAC par service | APPROVED (principe) / PROPOSED (matrice SQL) | Rôles et privilèges à tester. |
| RES-15 | JSON Schema, compatibilité, outils EVT-01 | PENDING_APPROVAL | Phase 4 non ouverte. |
| RES-16 | Payload/taille/stockage EVT-02 | PENDING_APPROVAL | Deux options représentées, aucune taille fixée. |
| RES-17 | Précision monétaire et opérations incertaines | PENDING_APPROVAL | NUMERIC(19,4) proposé. |
| RES-18 | Contrats fournisseurs et anti-rejeu | PENDING_APPROVAL | Stratégie sans ID externe ouverte. |
| RES-19 | Numérotation/temporalité/hiérarchie MDM-01 | PENDING_APPROVAL | Choix physiques proposés. |
| RES-20 | Namespaces/cardinalités/conflits MDM-02 | PENDING_APPROVAL | Aucune unicité temporelle imposée. |
| RES-21 | Connecteurs/transformation/planification INT-01 | PENDING_APPROVAL | Snapshots proposés. |
| RES-22 | Intégrité cryptographique et scopes OBS-01 | PENDING_APPROVAL | Structure 1:N conditionnelle, algorithme non choisi. |
