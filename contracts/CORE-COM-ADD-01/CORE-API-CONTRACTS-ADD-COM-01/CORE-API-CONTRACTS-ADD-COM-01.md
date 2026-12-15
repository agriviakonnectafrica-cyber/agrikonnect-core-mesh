# CORE-API-CONTRACTS-ADD-COM-01 — Addendum contrats REST : communication

| Champ | Valeur |
|---|---|
| Référence | AGRIKONNECT-CORE-API-CONTRACTS-ADD-COM-01 |
| Version | 0.1.0-proposal, 2026-12-10 |
| Statut | **PROPOSED / PENDING_APPROVAL** |
| Étend | CORE-API-CONTRACTS-001, sans le modifier ; composant COMP-05 (CORE-COM-01), distinct de COMP-06 (CORE-INT-01) |
| Remplace | CORE-COM-CONTRACT-PROPOSAL-001 (surface d'intégration reprise et réconciliée) |
| Fichier | `openapi/core-com-01.openapi.yaml`, OpenAPI 3.1, généré par `../tools/generate_add_com_01.py` |
| Vérification | `../evidence/verification.json` : validateur OpenAPI, parité avec l'atelier, corps V1 |

> **Proposition non approuvée.** Aucun endpoint n'est implémenté ni déployé.

## 1. Périmètre : 53 chemins, 63 opérations

La parité avec l'atelier est vérifiée automatiquement (contrôle API-PARITY-001) : mêmes chemins, mêmes méthodes. La syntaxe Express `:id` devient `{id}`.

| Domaine | Chemins `/api/v1/…` | Opérations |
|---|---|---|
| Santé, session | `health`, `me` | 2 |
| Push | `me/push-devices`, `notifications/register-token`, `notifications/send-test` | 5 |
| Notifications | `notifications`, `…/read-all`, `…/{id}/read`, `…/preferences` | 5 |
| Messagerie | `messaging/blocks`, `conversations`, `contacts`, `groups`, `members`, `attachments/upload-url`, `messages`, `archive`, `block`, `peers` | 15 |
| Hors ligne | `messaging/sync` | 1 |
| Appels audio | `calls`, `config`, `eligible`, `history`, `{id}`, `accept`, `decline`, `cancel`, `leave`, `end`, `token` | 12 |
| Statuts 24 h | `statuses`, `media/upload-url`, `{id}/view`, `{id}/viewers`, `{id}` | 6 |
| Profil de communication | `comm-profile`, `avatar/upload-url` | 3 |
| SMS | `sms/consent`, `settings`, `messages`, `messages/{id}`, `batches`, `test-send` | 8 |
| Webhooks | `webhooks/twilio/status`, `webhooks/livekit` | 2 |
| Intégration V1 à V10 | `integration/conversations`, `notifications`, `sms`, `directory` | 4 |

Le temps réel `/realtime` (WebSocket, rooms `user:<id>` et `org:<id>`, `sendGuard`) est décrit dans l'extension `x-realtime`, car OpenAPI ne couvre pas les WebSockets.

## 2. Sécurité

| Appelant | Schéma | Règle |
|---|---|---|
| Personne (Web, Mobile, V1 à V10) | `v1UserJwt` | Jeton V1 (Supabase Auth) relayé, validé par IdentityContextPort. Cache par empreinte SHA-256, `503 IDENTITY_UNAVAILABLE` en panne. Aucune authentification parallèle. |
| Service d'un bloc (V1 à V10) | `oauth2` (Keycloak, client credentials) | Une portée par opération `comm.integration.*`, plus les revendications `agk_bloc` et `agk_version`. `directory` est réservé à V1. Un jeton de service n'ouvre aucune route utilisateur (contrôle API-012). |
| Twilio | `X-Twilio-Signature` | HMAC vérifié avec le jeton lu dans Vault |
| LiveKit | `Authorization` (JWT LiveKit) | Vérifié avec la clé lue dans Vault |

Les secrets (LiveKit, Twilio, FCM, APNs, stockage objet, clients Keycloak des blocs) se lisent **uniquement** dans Vault KV v2. Aucun n'apparaît dans le contrat.

## 3. Invariants exprimés dans le contrat

- `CallToken.audioOnly = true` et `CallSession.media = AUDIO`. Le jeton LiveKit ne permet de publier que le micro (`canPublishSources = [microphone]`).
- Pièces jointes : `IMAGE`, `AUDIO` ou `DOCUMENT`. Tout type `video/*` est refusé.
- Jeton Push en écriture seule (`writeOnly`). En lecture, seuls ses 6 derniers caractères (`tokenSuffix`) sont renvoyés.
- Numéro de téléphone masqué en lecture dans le journal SMS.
- `Idempotency-Key` est obligatoire sur l'intégration et facultative sur les créations côté client (conversation, groupe, appel, statut). Le hors ligne repose aussi sur `localTempId`.

## 4. Réconciliation avec l'adaptateur V1 (`CoreMeshCommClient`)

L'adaptateur V1 de la phase 1 visait CORE-COM-CONTRACT-PROPOSAL-001. Les schémas stricts de l'atelier auraient refusé une partie de ses corps de requête. Le contrat unifié les accepte, sous règle stricte. Le contrôle API-V1-OK-* le vérifie avec les corps réels de l'adaptateur.

| Opération | Écart constaté | Règle retenue |
|---|---|---|
| `integration/sms` | L'atelier exigeait `userId` et refusait `phone` et `purpose` | `userId` **ou** `phone` ; un `phone` explicite n'est admis que si `purpose = OTP`. Un service ne peut donc pas écrire à un numéro arbitraire (contrôle API-V1-KO). |
| `integration/notifications` | `dedupeKey`, `push` et `payload` étaient refusés | Acceptés ; `payload` est limité à 20 valeurs scalaires |
| `integration/directory` | `full`, `status`, `province` et `countryCode` étaient refusés | Acceptés ; jamais d'e-mail |
| `integration/conversations` | V1 envoie `cooperative`, l'atelier exige `V<n>.<SUJET>` | **Le préfixe est conservé** (charte : le sujet porte sa version propriétaire). **Action V1** : envoyer `V1.COOPERATIVE`, etc. La réponse porte `id` et `conversationId`, l'adaptateur n'a donc rien d'autre à changer. |

## 5. Décisions proposées et réserves

| Id | Objet | Statut |
|---|---|---|
| D-COM-02 | Enveloppe CDC A.5 (`success`, `data`, `meta`) conservée pour la communication, parce que les clients Web et Mobile la consomment déjà. Elle diffère de l'erreur canonique CORE. | À ARBITRER |
| D-COM-05 | Contrat d'intégration unifié (§ 4) ; seul ajustement V1 : le préfixe `V1.` des sujets | PROPOSED |
| D-COM-06 | Jetons de service Keycloak au lieu des `INTEGRATION_SERVICE_TOKENS` statiques de l'atelier | PROPOSED |
| RES-COM-01 | `/api/v1/me` existe aussi en V1 : il faut préfixer côté CORE-MESH ou router par hôte dans APISIX | OUVERTE |
| RES-COM-06 | Les réponses sont décrites par leur forme minimale garantie ; la forme complète sera figée au Lot 8 par des tests de contrat | OUVERTE |
| RES-COM-08 | Alimentation de l'annuaire par les événements d'identité V1 : contrat à définir par le propriétaire de V1 | OUVERTE |
