# CORE-API-CONTRACTS-ADD-COM-02 — API de COMP-05 après révision

Statut : **PROPOSED**. Fichier : `openapi/core-com-01.add-02.openapi.yaml` (OpenAPI 3.1.0).

## 1. D'ADD-01 à ADD-02

| | ADD-01 (2026-12-10) | ADD-02 (2026-12-16) |
|---|---|---|
| Chemins / opérations | 53 / 63 | 40 / 47 |
| Statuts 24 h | présents | **retirés** (tables gelées) |
| SMS | `/sms/*`, `/integration/sms`, webhook Twilio | **retirés**, transférés à CORE-INT-01 (COMP-06) |
| Appels | audio | audio seul, vidéo exclue (contrôle API-006) |
| Hors ligne | `/messaging/sync` | `/messaging/sync` conservé, alimenté par la file unique `sync_operations` (`@agrikonnect/offline-core`) |
| Appareils push | `/me/push-devices` | `/comm/me/push-devices` |

ADD-01 n'est pas modifié : il garde la trace de la cible d'origine.

## 2. Comment ce fichier est produit

`tools/generate_add_com_02.py` lit le contrat servi par l'application (`apps/core-com-01/backend/src/docs/openapi.json`, OpenAPI 3.0.3, aligné sur les routes montées par `npm run check:contracts`) et le traduit en 3.1 sans ajouter de route :

- `:id` devient `{id}` ;
- `nullable: true` devient un type union avec `"null"` ;
- chaque opération reçoit un `operationId` stable et le statut PROPOSED.

Le contrôle API-007 vérifie la parité exacte des opérations avec le contrat servi.

## 3. Écart corrigé du contrat servi

Deux opérations du contrat servi ne déclarent pas le paramètre de leur chemin :

- `DELETE /api/v1/comm/me/push-devices/{id}` ;
- `DELETE /api/v1/messaging/blocks/{userId}`.

La route Express le porte bien. ADD-02 le déclare, marqué `x-completed-by: CORE-COM-ADD-02`. Le contrat servi n'a pas été modifié dans ce lot ; sa correction est à faire à la prochaine évolution de COMP-05.

## 4. Demande SMS vers COMP-06

Un SMS sortant devient une exécution d'intégration de CORE-INT-01 de type `SMS_OUTBOUND`. Le corps métier (`schemas/outbound-sms-request.v1.schema.json`) ne contient :

- aucun numéro : seulement `recipientRef`, une référence opaque résolue par CORE-INT-01 ;
- aucun texte libre : seulement un modèle versionné et des paramètres bornés.

La clé d'idempotence est `requestId`. Le contrat `core-int-01.openapi.yaml` (scellé) n'est pas modifié : SMS_OUTBOUND est une valeur de `integrationType`, champ déjà libre.
