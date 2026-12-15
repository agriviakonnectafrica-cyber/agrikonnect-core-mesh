# CORE-COM-CONTRACT-PROPOSAL-001 — Communication (CORE-COM-01)

**Statut :** PROPOSED, 2026-12-10. Aucun endpoint n'est implémenté.
**Repris par :** [`CORE-COM-ADD-01`](../CORE-COM-ADD-01/README.md) (contrat unifié et réconcilié avec l'atelier) : c'est ce dossier qui fait foi.
**Fichier :** `openapi/core-com-01.openapi.yaml`

## Pourquoi ce contrat

Le découplage d'AgriKonnect V1 (charte v1.1) déplace vers CORE-MESH la messagerie, les appels, les notifications in-app et push, les SMS et le temps réel. Aucun contrat CORE-MESH existant ne couvrait ces capacités : `CORE-INT-01` décrit un moteur d'intégration générique (connecteurs, exécutions, transformations), sans conversations, notifications, SMS ni annuaire.

Ce contrat décrit exactement ce que l'adaptateur V1 `CoreMeshCommClient` appelle, plus la surface client que le Web et le Mobile V1 viseront.

## Ce qu'il couvre

| Endpoint | Rôle |
|---|---|
| `POST /api/v1/integration/conversations` | ouvrir ou retrouver une conversation liée à un objet métier V1 |
| `POST /api/v1/integration/notifications` | notifier N utilisateurs (in-app, push, SMS), l'e-mail reste en V1 |
| `POST /api/v1/integration/sms` | acheminer un SMS (alerte ou vérification du téléphone) |
| `POST /api/v1/integration/directory` | projection idempotente de l'annuaire V1 |
| `x-client-surface` | `/messaging`, `/calls`, `/notifications`, `/statuses`, `/comm-profile`, `/me/push-devices` et Socket.IO `/realtime`, en parité avec la V1 |
| `x-events-consumed` | `identity.session_revoked`, `identity.access_changed`, `membership.roles_changed` depuis l'outbox V1 |

## Hors du périmètre scellé

Ce dossier est **ajouté** à côté des contrats scellés. Il ne modifie ni `CORE-API-CONTRACTS-001/`, ni `api-index.json`, ni aucun `MANIFEST*.sha256` : les lots 0 à 4 restent vérifiables à l'identique.

## Avant implémentation (GATE-E)

1. Revue architecte : frontière de propriété (V1 = comptes, organisations, RBAC, e-mail ; CORE-MESH = copie d'annuaire en lecture).
2. Validation du JWT utilisateur V1 (Supabase) par CORE-MESH pour la surface client.
3. Spécifier `/statuses` et `/comm-profile`, qui n'existent pas encore en V1.
4. Remplacer le jeton de service statique par JWT de service ou HMAC (cible du Bloc 2).
5. Migration contrôlée des tables historiques V1 (`conversations`, `messages`, `notifications`, `notification_preferences`, `sms_*`, `call_*`, `push_devices`), sans `DROP` côté V1.
