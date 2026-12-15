# CORE-ERD-001-ADD-COM-01 — Addendum ERD et données : communication

| Champ | Valeur |
|---|---|
| Référence | AGRIKONNECT-CORE-ERD-001-ADD-COM-01 |
| Version | 0.1.0-proposal, 2026-12-10 |
| Statut | **PROPOSED / PENDING_APPROVAL** |
| Étend | AGRIKONNECT-CORE-ERD-001 v1.1, § 5.7 (CORE-INT-01) |
| Service propriétaire | CORE-COM-01 (COMP-05) — anciennement rattaché à CORE-INT-01 (Lot 8), voir COMP-NUMEROTATION-001 |
| Base physique | AGRIKONNECT_DB_02 |
| Schéma | `core_communication`, à côté de `core_external_integration` |
| DDL | `migrations/core-com/V001..V003__expand_*.sql`, **non exécuté** hors base jetable |
| Preuve | `../evidence/ddl-proof.json` : 49/49 contrôles sur PostgreSQL (PGlite 0.6.3) |

> **Proposition non approuvée.** Ce dossier n'autorise ni migration sur une base partagée, ni code de production. Il ne modifie aucun fichier scellé des Lots 0 à 4.

## 1. Pourquoi cet addendum

L'ERD v1.1 décrit CORE-INT-01 avec 5 entités d'intégration générique : `INTEGRATION_DEFINITION`, `CONNECTOR_CONFIGURATION`, `TRANSFORMATION_DEFINITION`, `INTEGRATION_EXECUTION` et `INTEGRATION_ERROR`. Aucune table de communication n'y figure.

La charte v1.1 demande d'implanter la communication **dans** CORE-MESH, et non dans un service à part. Cet addendum ajoute donc les 22 tables de l'atelier « message-appel-ofline, push » à CORE-INT-01, dans un schéma qui lui appartient.

## 2. Placement

- **Base : AGRIKONNECT_DB_02**, comme `core_external_integration`. Il n'y a pas de troisième base.
- **Schéma dédié `core_communication`.** Il a son propre journal de migrations et ses PROPRES rôles (`core_communication_owner`, `_migrator`, `_runtime`, `_readonly`), sans appartenance croisée, distincts de ceux de CORE-INT-01 et de `core_offline_sync` (décision du fondateur, 2026-12-15).
- **Aucune clé étrangère vers un autre schéma**, et donc aucune vers `core_external_integration` ni vers une table V1. Les clés étrangères restent internes au schéma ; la preuve DDL-ISO-001 le vérifie.
- **Zéro SQL croisé vers V1.** Ni `profiles`, ni `memberships`, ni `organizations`, ni `domain_events`, ni `audit_logs`. L'identité arrive par l'IdentityContext (JWT V1 validé). L'annuaire est une projection propre (`comm_directory_*`).

## 3. Les 22 tables

| Domaine (module NestJS) | Tables | Migration |
|---|---|---|
| Messagerie (`MessagingModule`) | `conversations`, `messages`, `user_blocks` | V001 |
| Appels audio (`CallsAudioModule`) | `call_sessions`, `call_participants`, `call_events` | V001 |
| Push (`PushModule`) | `push_devices`, `notifications`, `notification_preferences` | V001 |
| SMS (`SmsModule`) | `sms_messages`, `sms_consents`, `sms_batch_logs` | V001 |
| Socle hors ligne et débit | `idempotency_keys`, `rate_limit_hits` | V001 |
| Profil (`CommProfileModule`) | `comm_profiles` | V002 |
| Statuts 24 h (`StatusModule`) | `comm_statuses`, `comm_status_views` | V002 |
| Annuaire (`DirectoryProjectionModule`) | `comm_directory_users`, `comm_directory_organizations`, `comm_directory_memberships` | V003 |
| Outbox (vers CORE-EVT-02) | `comm_outbox_events` | V003 |
| Audit (vers CORE-OBS-01) | `comm_audit_events` | V003 |

## 4. Transformations par rapport à l'atelier

Le DDL de l'atelier (Prisma, schéma `public`) a été réécrit selon les conventions de CORE-MESH :

| Atelier | CORE-MESH (cet addendum) | Règle |
|---|---|---|
| `id TEXT` (cuid) ou `UUID` | `uuid`, UUIDv7 généré par l'application, sans `DEFAULT` | D01 |
| `TIMESTAMP(3)` sans fuseau | `timestamptz` UTC | D03 |
| Énumérations Prisma (`CREATE TYPE`) | `text` + `CHECK` nommé `ck_` | D02 |
| `"userId"`, `"requestHash"` (camelCase) | `user_id`, `request_hash` | D02 |
| RLS sans politique + `REVOKE anon/authenticated` (Supabase) | `REVOKE ALL FROM PUBLIC` + `GRANT` par rôle | Modèle de rôles CORE |
| `messages.id = localTempId` | `id` UUIDv7 serveur + `local_temp_id` unique par expéditeur | D-COM-03 |
| `push_devices` unique sur le jeton brut | unique sur `token_sha256` | Index court, comparaison sans relire le jeton |
| `comm_outbox_events` (enveloppe snake_case) | enveloppe canonique CORE-EVT + colonnes de relais | CORE-EVENT-CONTRACTS-001 |

## 5. Invariants portés par la base

La base refuse ces écritures même si le code régresse. Chacune est prouvée dans `ddl-proof.json` :

- **Audio seul** : `call_sessions.media` n'admet que `AUDIO` ; un statut au type MIME `video/*` est refusé.
- **Statut 24 h** : `expires_at = created_at + 24 h` exactement. La purge d'un statut expiré emporte ses vues.
- **Hors ligne** : un même (auteur, `local_temp_id`) ne crée qu'un message ou un statut. Le rejeu est idempotent.
- **Sujets inter-blocs** : `subject_type` vaut `DIRECT`, `GROUP` ou `V<n>.<SUJET>` avec n de 1 à 10. Un sujet `V<n>.*` n'ouvre qu'une conversation.
- **SMS** : numéro E.164 obligatoire ; un consentement retiré porte sa date de retrait.
- **Outbox** : type `comm.*`, aucun `tenantId`, aucun champ personnel dans le payload (`phone`, `email`, `body`, `text`, `title`, `token`…).
- **Audit** : ajout seul. Seule la confirmation d'émission vers CORE-OBS-01 (`obs_relayed_at`) peut être posée, une fois. `DELETE` est refusé.
- **Privilèges** : le runtime ne peut pas effacer l'Outbox, l'audit ni les messages. `readonly` n'écrit rien. `PUBLIC` n'a aucun accès.

## 6. Mise en place des données existantes (Expand / Contract)

Les tables historiques vivent aujourd'hui dans le schéma `public` de la base V1. La bascule suit Expand/Contract :

1. **Expand.** Créer `core_communication` sur DB_02 avec V001 à V003.
2. **Copie contrôlée.** Un script idempotent recopie les données (identifiants convertis, horodatages en UTC) et produit un rapport de comptage.
3. **Bascule.** On active `COREMESH_COMM_ENABLED=true` côté V1.
4. **Contract.** On retire les tables historiques côté V1, **uniquement sur autorisation explicite**, après la période d'observation (Phase 2 V1). Aucun `DROP` n'est prévu dans cet addendum.

## 7. Décisions proposées et réserves

| Id | Objet | Statut |
|---|---|---|
| D-COM-01 | Schéma `core_communication` sur DB_02, propriété de CORE-COM-01 (rôles dédiés), isolé de `core_offline_sync` (privilèges séparés, aucune FK ni jointure entre schémas), journal propre | DÉCIDÉ (fondateur, 2026-12-15) |
| D-COM-03 | Identifiant serveur UUIDv7 et `local_temp_id` séparé ; le namespace MDM-02 `comm.local` ne sert qu'à une correspondance inter-systèmes | PROPOSED |
| D-COM-04 | Noms de tables au pluriel repris de l'atelier : écart avec D02 (singulier), renommage sans coût avant le Lot 8 | À ARBITRER |
| RES-COM-03 | Script de copie des données historiques et rapport de comptage | OUVERTE |
| RES-COM-04 | Rétention des messages, SMS, audit et Outbox relayée (RES-08) | OUVERTE |
| RES-COM-05 | Chiffrement applicatif du jeton Push (Vault Transit) | OUVERTE |
| RES-COM-07 | `rate_limit_hits` en repli PostgreSQL ; la cible de la charte (§ 7.5) est Redis | OUVERTE |

## 8. Rejouer la preuve

```bash
cd contracts/CORE-COM-ADD-01/tools
npm ci
npm run prove:ddl          # écrit ../evidence/ddl-proof.json, code 1 au moindre échec
```
