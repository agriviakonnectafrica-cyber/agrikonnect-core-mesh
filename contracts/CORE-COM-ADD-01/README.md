# CORE-COM-ADD-01 — La communication implantée dans CORE-MESH

| Champ | Valeur |
|---|---|
| Statut | **PROPOSED / PENDING_APPROVAL**, à soumettre à la revue architecte |
| Date | 2026-12-10 |
| Étape | **Étape 1 sur 4** : intégration contractuelle et modèle de données |
| Service hôte | CORE-COM-01 (COMP-05), base AGRIKONNECT_DB_02, schéma `core_communication` (rôles dédiés, isolé de `core_offline_sync`) |
| Fichiers scellés | **Aucun modifié** : `contracts/MANIFEST.sha256` et les manifestes des Lots 0 à 4 sont vérifiés à chaque exécution |
| Vérification | 70/70 contrôles (`evidence/verification.json`) et 49/49 sur PostgreSQL (`evidence/ddl-proof.json`) |

## 1. Ce que contient ce dossier

| Addendum | Contenu |
|---|---|
| [`CORE-ERD-001-ADD-COM-01/`](CORE-ERD-001-ADD-COM-01/CORE-ERD-001-ADD-COM-01.md) | Les 22 tables, le placement DB_02 et 3 migrations Flyway additives, prouvées sur PostgreSQL |
| [`CORE-API-CONTRACTS-ADD-COM-01/`](CORE-API-CONTRACTS-ADD-COM-01/CORE-API-CONTRACTS-ADD-COM-01.md) | OpenAPI 3.1 : 53 chemins, 63 opérations, plus `/realtime` en extension |
| [`CORE-EVENT-CONTRACTS-ADD-COM-01/`](CORE-EVENT-CONTRACTS-ADD-COM-01/CORE-EVENT-CONTRACTS-ADD-COM-01.md) | 7 événements `comm.*.v1` sur l'enveloppe canonique, sans donnée personnelle |
| `tools/` | Générateur déterministe, vérificateur, banc de preuve PostgreSQL |
| `evidence/` | Résultats des vérifications, régénérés à chaque exécution |
| `MANIFEST.sha256` | Empreintes de tous les fichiers de ce dossier |

## 2. Principe d'architecture (charte v1.1)

La communication **n'est pas un microservice externe**. Elle n'a aucune passerelle HTTP vers CORE-MESH. Son code sera réécrit en NestJS / TypeScript strict **dans** les services CORE-MESH, qui deviennent le fournisseur unique pour les 3 blocs et pour V1 à V10, par trois canaux :

- les API `/api/v1` ;
- les événements `domaine.entite.action.vN` ;
- le temps réel `/realtime`.

L'atelier « message-appel-ofline, push » sert de **source de portage** : il a des tests, mais pas le statut de service cible.

## 3. Carte d'implantation consolidée

Cette carte reprend AGK-COMM-MAP-001 v1.0, recalée sur l'ordre des lots validé : 5, puis 6, 7 et 8.

| Brique | Cible CORE-MESH | Lot | Ce qui y entre |
|---|---|---|---|
| Socle partagé | `@agrikonnect/core-common` | Évolution additive du Lot 0 (après accord) | `IdentityContextModule`, gardes identité / organisation / permission, `DirectoryProjectionModule`, publication Outbox `comm.*`, audit scellé HMAC |
| Correspondance hors ligne | CORE-MDM-02 | Évolution additive du Lot 3 (après accord) | Namespace `comm.local` → `comm.message` / `comm.status`, seulement si une correspondance inter-systèmes l'exige (D-COM-03) |
| Registre | CORE-EVT-01 | Évolution additive du Lot 4 | Enregistrement des 7 contrats `comm.*.v1` |
| Relais | CORE-EVT-02 | **Lot 5** | Lecture de `comm_outbox_events` vers Redis Streams, livraison au moins une fois |
| Audit | CORE-OBS-01 | Déjà livré (Lot 1) | Réception des `AUDIT_RECORD` de la communication |
| Push, appels audio, messagerie, statuts 24 h, profil, SMS, intégration, `/realtime` | CORE-COM-01 (COMP-05) | **Lot 8** | Les 6 modules de domaine, l'`IntegrationCommunicationController` et la passerelle `@WebSocketGateway({ namespace: '/realtime' })` |

## 4. Enchaînement des étapes 2 à 4 avec les lots

| Étape | Condition d'ouverture | Raison |
|---|---|---|
| 1. Contrats et données | — | **Livrée ici** (PROPOSED) |
| 2. Socle `core-common`, MDM-02, Outbox vers EVT-02 | Revue de cet addendum ; accord pour faire évoluer `core-common` (Lot 0) et MDM-02 (Lot 3) ; Lot 5 ouvert pour le relais | Ces paquets sont scellés : une évolution additive se documente comme celles des Lots 2 et 4 (`SCELLEMENT-LOTS.md`). Le relais vers EVT-02 n'existe pas avant le Lot 5. |
| 3. Portage NestJS dans CORE-COM-01 (COMP-05) | Lots 5, 6 et 7 validés | Ordre des lots non négociable |
| 4. Recette et procès-verbal d'activation V1 | Lot 8 livré | Le PV autorise `COREMESH_COMM_ENABLED=true` et la Phase 2 de retrait côté V1 |

## 5. Vérifier

```bash
cd contracts/CORE-COM-ADD-01
# 1. Preuve PostgreSQL du DDL (base jetable PGlite, aucune base partagée)
(cd tools && npm ci && npm run prove:ddl)
# 2. Régénérer les contrats (déterministe) puis tout vérifier
uv run --with PyYAML==6.0.4 python tools/generate_add_com_01.py
uv run --with openapi-spec-validator==0.9.0 --with openapi-schema-validator==0.9.0 \
       --with jsonschema==4.26.0 --with referencing==0.37.0 --with PyYAML==6.0.4 \
       python tools/verify_add_com_01.py [--atelier <atelier>/backend/src/docs/openapi.json]
# 3. Intégrité du dossier
sha256sum -c MANIFEST.sha256
```

## 6. Sources de portage (empreintes SHA-256)

| Document de l'atelier | SHA-256 |
|---|---|
| `COREMESH-DIRECT-IMPLANTATION-MAP.md` v1.0 | `aa3f54be8037fddafe023bc09b3d50a0da3f1f5e9827dec0503d9164473b4262` |
| `INTEGRATION-V1-V10-COREMESH.md` v1.2 | `cf00fbbd8a8e9f4218fb383b47b1f839bfc67fe9c71a49ee105fd3973f2fdd39` |
| `AGRIKONNECT_ARCHITECTURE_CHARTER.md` | `51022755da02ee236a321e48a129eea397772c3116cceac95fd53514720806c0` |
| `backend/src/docs/openapi.json` | `3ebacc0bd7fe3fccebabe2a6503bcaf75a927e5ed0d443d4b75156077908150b` |
| `prisma/migrations/20261208000000_comm_baseline` | `d81646ca840e26946408bd2a0f839e1f4022395ec73da7105d4cfdb6d09d3237` |
| `prisma/migrations/20261209000000_comm_status_profile` | `60a02ed11c8b4188dfcb282c7dd6e611175703a8ccac2b3bbb5bbc0e1db84895` |
| `prisma/migrations/20261210000000_comm_directory_outbox_audit` | `e7c0bc31c7b91e495b1c2be5b54d9fb71da45f8c81a3215cde6496b73a124094` |

Le contrat `CORE-COM-CONTRACT-PROPOSAL-001`, déposé le même jour, est repris et réconcilié ici (§ 4 de l'addendum API) : c'est ce dossier qui fait foi.
