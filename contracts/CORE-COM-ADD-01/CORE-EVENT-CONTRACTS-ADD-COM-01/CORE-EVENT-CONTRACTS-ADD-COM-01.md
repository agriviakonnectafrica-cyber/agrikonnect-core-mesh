# CORE-EVENT-CONTRACTS-ADD-COM-01 — Addendum événements : communication

| Champ | Valeur |
|---|---|
| Référence | AGRIKONNECT-CORE-EVENT-CONTRACTS-ADD-COM-01 |
| Version | 0.1.0-proposal, 2026-12-10 |
| Statut | **PROPOSED / PENDING_APPROVAL** |
| Étend | CORE-EVENT-CONTRACTS-001, dont l'enveloppe est **réutilisée telle quelle** (lue, non modifiée) |
| Registre cible | CORE-EVT-01 : `EVENT_DEFINITION`, `EVENT_SCHEMA_VERSION`, `EVENT_PRODUCER_REGISTRATION` |
| Relais | CORE-EVT-02 (Lot 5), depuis `core_communication.comm_outbox_events` |
| Vérification | `../evidence/verification.json`, `../evidence/negative-results.json` |

> **Proposition non approuvée.** Aucun événement n'est enregistré ni publié.

## 1. Les 7 événements

Producteur : **CORE-COM-01** (COMP-05 ; anciennement libellé CORE-INT-01). Consommateur interne proposé : CORE-OBS-01. Consommateurs externes possibles : V1 à V10, que chaque propriétaire enregistre lui-même. Classification : `interne`.

| Type | Payload | Clé de partition | Idempotence | Stream |
|---|---|---|---|---|
| `comm.conversation.opened.v1` | `CommConversationOpened` | `conversationId` | `conversationId + OPENED` | `core-mesh.comm.conversation.v1` |
| `comm.message.sent.v1` | `CommMessageSent` | `conversationId` | `messageId + SENT` | `core-mesh.comm.message.v1` |
| `comm.call.started.v1` | `CommCallStarted` | `callId` | `callId + STARTED` | `core-mesh.comm.call.v1` |
| `comm.call.ended.v1` | `CommCallEnded` | `callId` | `callId + ENDED` | `core-mesh.comm.call.v1` |
| `comm.notification.requested.v1` | `CommNotificationRequested` | `notificationRequestId` | `notificationRequestId + REQUESTED` | `core-mesh.comm.notification.v1` |
| `comm.status.published.v1` | `CommStatusPublished` | `statusId` | `statusId + PUBLISHED` | `core-mesh.comm.status.v1` |
| `comm.push.dispatched.v1` | `CommPushDispatched` | `recipientId` | `dispatchId + DISPATCHED` | `core-mesh.comm.push.v1` |

Les messages d'une même conversation partagent une partition : leur ordre local est conservé.

## 2. Zéro donnée personnelle

Les payloads ne portent que des **identifiants pseudonymes** (UUID) et des compteurs. Ils ne contiennent jamais de nom, téléphone, e-mail, texte de message, titre, légende, clé de média ni jeton. Trois niveaux le garantissent :

1. **Schéma.** Chaque payload est fermé (`additionalProperties: false`). Un champ non prévu est refusé (contrôles EVT-PII-001 et EVT-PII-002).
2. **Cas négatifs.** 31 documents fautifs sont tous rejetés, dont un téléphone dans le payload, un `tenantId`, un producteur étranger, une vidéo, le texte d'un message et la légende d'un statut.
3. **Base.** La contrainte `ck_comm_outbox_events_no_pii` refuse ces clés dans l'Outbox (preuve DDL INV-OUTBOX-002 à 004).

## 3. Réalignement sur l'enveloppe canonique

L'atelier émettait une enveloppe à lui (snake_case, `tenant.organization_id`, `producer: core-int-01.communication`). Elle est remplacée par l'enveloppe CORE-EVT :

| Atelier | Canonique |
|---|---|
| `event_id` (UUID quelconque) | `eventId` (UUIDv7) |
| `schema_version: 1` (entier) | `eventVersion: 1` + `schemaVersion: "1.0.0"` |
| `tenant.organization_id` | supprimé : pas de `tenantId` ; l'organisation utile est dans le payload |
| `resource`, `actor_id` | supprimés : l'agrégat est dans le payload, l'acteur reste dans l'audit (CORE-OBS-01) |
| `classification: internal` | `dataClassification: interne` |
| — | `emittedAt`, `idempotencyKey`, `partitionKey`, `correlationId` (UUID) obligatoires |

## 4. Événements consommés

CORE-COM-01 consomme trois événements produits par V1 : `identity.session_revoked`, `identity.access_changed` et `membership.roles_changed`. Ils déconnectent le temps réel et mettent à jour l'annuaire. Leur contrat appartient à V1 et reste à publier par son propriétaire (RES-COM-08).

## 5. Fichiers

- `event-catalog.json` : catalogue (7 événements). Il est validé par `schemas/event-catalog-add-com-01.schema.json`, dérivé automatiquement du schéma de catalogue canonique.
- `schemas/payloads-com.schema.json` : les 7 définitions de payload.
- `schemas/events/<type>.schema.json` : un schéma 2020-12 par événement, qui référence l'enveloppe canonique par son `$id`.
- `examples/<type>.json` : un exemple valide par événement.
- `tests/negative-cases.json` : les 31 cas négatifs.
