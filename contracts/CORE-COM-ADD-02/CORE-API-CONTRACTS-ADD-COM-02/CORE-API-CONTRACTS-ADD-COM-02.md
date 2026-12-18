# CORE-API-CONTRACTS-ADD-COM-02 — API de COMP-05 après révision

Statut : **PROPOSED**. Fichier : `openapi/core-com-01.add-02.openapi.yaml` (OpenAPI 3.1.0).

## 1. D'ADD-01 à ADD-02

| | ADD-01 (2026-12-10) | ADD-02 (2026-12-16) |
|---|---|---|
| Chemins / opérations | 53 / 63 | 41 / 48 |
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

## 3. Écarts du contrat servi, corrigés à la source

- **Paramètres de chemin non déclarés** : `DELETE /api/v1/comm/me/push-devices/{id}` et `DELETE /api/v1/messaging/blocks/{userId}` ne déclaraient pas leur paramètre. ADD-02 les complétait au départ (`x-completed-by`). Depuis `322a9f0`, le contrat servi les déclare lui-même, et `sync-openapi --check` refuse tout paramètre de chemin non déclaré.
- **Webhook LiveKit** : son schéma de sécurité est `livekitWebhookSignature`, et non un jeton utilisateur.
- **Route S2S ajoutée** : `POST /api/v1/integration/sessions/revoke` (révocation de sessions entre services), ajoutée en `8482ab6`.

- **Envoi de message idempotent (D-P5-01, arbitrage du fondateur du 2026-12-18)** : `POST /api/v1/messaging/conversations/{id}/messages` déclare l'en-tête `Idempotency-Key` (8 à 200 caractères, requis en origine stricte). Même clé et même requête : réponse d'origine rejouée (`Idempotent-Replayed: true`), aucun second message. Même clé et requête différente (autre corps ou autre conversation) : 409 `IDEMPOTENCY_KEY_REUSED` dans tous les modes, y compris `COREMESH_ORIGINE_STRICTE=false` (arbitrage du fondateur du 2026-12-18 ; le 422 et le rejeu historique de la compatibilité sont retirés). Aucun chemin, aucune opération ni aucune migration SQL ajoutés.

Le 2026-12-17, ADD-02 a été régénéré par `tools/generate_add_com_02.py` : 41 chemins et 48 opérations. Avant cette régénération, le contrôle API-007 était en échec depuis `8482ab6`, à cause de cette route absente. Le 2026-12-18, il a été régénéré de nouveau pour l'en-tête ci-dessus : toujours 41 chemins et 48 opérations.

## 4. Demande SMS vers COMP-06

Un SMS sortant devient une exécution d'intégration de CORE-INT-01 de type `SMS_OUTBOUND`. Le corps métier (`schemas/outbound-sms-request.v1.schema.json`) ne contient :

- aucun numéro : seulement `recipientRef`, une référence opaque résolue par CORE-INT-01 ;
- aucun texte libre : seulement un modèle versionné et des paramètres bornés.

La clé d'idempotence est `requestId`. Le contrat `core-int-01.openapi.yaml` (scellé) n'est pas modifié : SMS_OUTBOUND est une valeur de `integrationType`, champ déjà libre.
