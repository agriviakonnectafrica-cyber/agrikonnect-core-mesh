| Champ | Valeur |
|---|---|
| Référence | AGRIKONNECT-CORE-EVENT-CONTRACTS-001 |
| Version | 1.0 — 8 décembre 2026 |
| Statut | **PROPOSED / PENDING_APPROVAL** |
| Périmètre | CORE-MESH, COMP-01..06 et interfaces uniquement |
| Autorisation déclarée | `GATE-C` déclarée franchie par `AGRIKONNECT-CORE-GATE-C-PRONONCE-001` v1.0 ; acte non disponible dans le workspace, contenu non vérifié |
| Porte de sortie | **`GATE-E` non prononcée** |
| Exécution | **Aucun DDL, aucune migration, aucun code de production, aucun déploiement** |

> **PROPOSITION NON APPROUVÉE.** La déclaration du propriétaire relative à `GATE-C` est conservée comme telle ; elle n'est pas présentée comme une vérification documentaire. Les validations ci-dessous portent sur les artefacts de contrats, pas sur une implémentation.

# CORE-EVENT-CONTRACTS-001 — Catalogue canonique des événements

## 1. Périmètre et structure

Le catalogue contient **58 types d'événements**, **25 définitions de payloads**, **61 JSON Schema** et **58 exemples valides**. Chaque contrat possède un producteur, des consommateurs proposés, une clé de partition, une règle d'idempotence et une classification.

| Producteur | Nombre d'événements |
|---|---:|
| CORE-EVT-01 | 10 |
| CORE-EVT-02 | 7 |
| CORE-INT-01 | 8 |
| CORE-MDM-01 | 7 |
| CORE-MDM-02 | 8 |
| CORE-OBS-01 | 2 |
| CORE-PAY-01 | 6 |
| CORE-PAY-02 | 10 |

Artefacts :

- `event-catalog.json` : catalogue machine, transport, producteurs/consommateurs et liens ;
- `schemas/envelope.schema.json` : enveloppe standard ;
- `schemas/payloads.schema.json` : définitions canoniques des payloads ;
- `schemas/events/<eventType>.schema.json` : 58 schémas 2020-12 ;
- `examples/<eventType>.json` : 58 exemples valides ;
- `compatibility-baseline.json` et `../evidence/event-compatibility.json` : baseline et contrôle d'immutabilité ;
- `tests/negative-cases.json` et `tests/negative-results.json` : 22 tests négatifs.

## 2. Règles de contrat

- Nommage `domain.entity.action.v1` ; `eventVersion` et suffixe majeur cohérents.
- `$id` versionné par `schemaVersion` (`1.0.0`) pour garantir l'immuabilité et permettre une nouvelle version de schéma sans collision.
- `schemaVersion` SemVer et JSON Schema **2020-12** sont des choix **PROPOSED**, soumis à `RES-15`.
- Compatibilité `BACKWARD`, sans revendiquer la validation contre un historique publié absent du workspace.
- Une occurrence est identifiée par `eventId` UUIDv7 ; `idempotencyKey` sert à la déduplication, et `partitionKey` à l'ordre local.
- `payload` inline et `payloadReference` sont mutuellement exclusifs. Le choix de mode par défaut reste `RES-16` ; les exemples inline ne tranchent pas ce choix.
- La classification utilise `public`, `interne`, `confidentiel`, `secret` (`RES-13`). Les payloads de webhooks contiennent des références protégées, jamais le corps brut.
- Les consommateurs listés sont des contrats proposés, pas des abonnements déployés. L'absence de consommateur métier pour les événements d'audit est explicitement conservée.
- Les seuils de retry/backoff/DLQ, baux, rétention et taille maximale restent **TBD** ; aucune valeur n'est inventée.

## 3. Catalogue

| Type d'événement | Producteur | Consommateurs proposés | Clé de partition | Règle d'idempotence | Classification |
|---|---|---|---|---|---|
| `event.definition.created.v1` | CORE-EVT-01 | CORE-EVT-02, CORE-OBS-01 | `payload.eventDefinitionId` | `eventDefinitionId + CREATED` | interne |
| `event.schema_version.created.v1` | CORE-EVT-01 | CORE-EVT-02, CORE-OBS-01 | `payload.eventDefinitionId` | `eventSchemaVersionId + CREATED` | interne |
| `event.schema_version.validated.v1` | CORE-EVT-01 | CORE-EVT-02, CORE-OBS-01 | `payload.eventDefinitionId` | `eventSchemaVersionId + VALIDATED` | interne |
| `event.schema_version.published.v1` | CORE-EVT-01 | CORE-EVT-02, CORE-OBS-01 | `payload.eventDefinitionId` | `eventSchemaVersionId + PUBLISHED` | interne |
| `event.schema_version.deprecated.v1` | CORE-EVT-01 | CORE-EVT-02, CORE-OBS-01 | `payload.eventDefinitionId` | `eventSchemaVersionId + DEPRECATED` | interne |
| `event.schema_version.retired.v1` | CORE-EVT-01 | CORE-EVT-02, CORE-OBS-01 | `payload.eventDefinitionId` | `eventSchemaVersionId + RETIRED` | interne |
| `event.producer_registration.registered.v1` | CORE-EVT-01 | CORE-EVT-02, CORE-OBS-01 | `payload.eventDefinitionId` | `registrationId` | interne |
| `event.producer_registration.revoked.v1` | CORE-EVT-01 | CORE-EVT-02, CORE-OBS-01 | `payload.eventDefinitionId` | `registrationId + revokedAt` | interne |
| `event.consumer_registration.registered.v1` | CORE-EVT-01 | CORE-EVT-02, CORE-OBS-01 | `payload.eventDefinitionId` | `registrationId` | interne |
| `event.consumer_registration.revoked.v1` | CORE-EVT-01 | CORE-EVT-02, CORE-OBS-01 | `payload.eventDefinitionId` | `registrationId + revokedAt` | interne |
| `event.delivery.queued.v1` | CORE-EVT-02 | CORE-OBS-01 | `payload.relayJobId` | `relayJobId + QUEUED` | confidentiel |
| `event.delivery.started.v1` | CORE-EVT-02 | CORE-OBS-01 | `payload.relayJobId` | `deliveryAttemptId + STARTED` | confidentiel |
| `event.delivery.delivered.v1` | CORE-EVT-02 | CORE-OBS-01 | `payload.relayJobId` | `deliveryAttemptId + DELIVERED` | confidentiel |
| `event.delivery.retry_scheduled.v1` | CORE-EVT-02 | CORE-OBS-01 | `payload.relayJobId` | `deliveryAttemptId + nextRetryAt` | confidentiel |
| `event.delivery.dead_lettered.v1` | CORE-EVT-02 | CORE-OBS-01 | `payload.relayJobId` | `deliveryAttemptId + DEAD_LETTER` | confidentiel |
| `event.delivery.cancelled.v1` | CORE-EVT-02 | CORE-OBS-01 | `payload.relayJobId` | `relayJobId + CANCELLED` | confidentiel |
| `event.checkpoint.updated.v1` | CORE-EVT-02 | CORE-OBS-01 | `payload.sourceService + payload.partitionKey` | `checkpointId + checkpointAt` | interne |
| `payment.operation.requested.v1` | CORE-PAY-01 | CORE-PAY-02, CORE-OBS-01 | `payload.operationId` | `operationId + REQUESTED` | confidentiel |
| `payment.operation.succeeded.v1` | CORE-PAY-01 | CORE-PAY-02, CORE-OBS-01 | `payload.operationId` | `operationId + SUCCEEDED` | confidentiel |
| `payment.operation.failed.v1` | CORE-PAY-01 | CORE-PAY-02, CORE-OBS-01 | `payload.operationId` | `operationId + FAILED` | confidentiel |
| `payment.operation.unknown.v1` | CORE-PAY-01 | CORE-PAY-02, CORE-OBS-01 | `payload.operationId` | `operationId + UNKNOWN` | confidentiel |
| `payment.operation.reconciled.v1` | CORE-PAY-01 | CORE-PAY-02, CORE-OBS-01 | `payload.operationId` | `operationId + RECONCILED` | confidentiel |
| `payment.provider_interaction.recorded.v1` | CORE-PAY-01 | CORE-OBS-01 | `payload.providerOperationId` | `interactionId` | confidentiel |
| `payment.webhook.received.v1` | CORE-PAY-02 | CORE-PAY-01, CORE-OBS-01 | `payload.webhookReceiptId` | `webhookReceiptId + RECEIVED` | secret |
| `payment.webhook.verified.v1` | CORE-PAY-02 | CORE-PAY-01, CORE-OBS-01 | `payload.webhookReceiptId` | `webhookReceiptId + VERIFIED` | secret |
| `payment.webhook.invalid_signature.v1` | CORE-PAY-02 | CORE-OBS-01 | `payload.webhookReceiptId` | `webhookReceiptId + INVALID_SIGNATURE` | secret |
| `payment.webhook.duplicate.v1` | CORE-PAY-02 | CORE-OBS-01 | `payload.webhookReceiptId` | `webhookReceiptId + DUPLICATE` | secret |
| `payment.webhook.rejected.v1` | CORE-PAY-02 | CORE-OBS-01 | `payload.webhookReceiptId` | `webhookReceiptId + REJECTED` | secret |
| `payment.webhook.processing_started.v1` | CORE-PAY-02 | CORE-OBS-01 | `payload.webhookReceiptId` | `processingId + PROCESSING` | confidentiel |
| `payment.webhook.processing_succeeded.v1` | CORE-PAY-02 | CORE-PAY-01, CORE-OBS-01 | `payload.webhookReceiptId` | `processingId + SUCCEEDED` | confidentiel |
| `payment.webhook.processing_retry_scheduled.v1` | CORE-PAY-02 | CORE-OBS-01 | `payload.webhookReceiptId` | `processingId + RETRY_SCHEDULED` | confidentiel |
| `payment.webhook.processing_failed.v1` | CORE-PAY-02 | CORE-OBS-01 | `payload.webhookReceiptId` | `processingId + FAILED` | confidentiel |
| `payment.webhook.reconciled.v1` | CORE-PAY-02 | CORE-PAY-01, CORE-OBS-01 | `payload.webhookReceiptId` | `eventReferenceId` | confidentiel |
| `reference.domain.created.v1` | CORE-MDM-01 | CORE-OBS-01 | `payload.domainId` | `domainId` | interne |
| `reference.version.created.v1` | CORE-MDM-01 | CORE-OBS-01 | `payload.referenceVersionId` | `referenceVersionId` | interne |
| `reference.version.validated.v1` | CORE-MDM-01 | CORE-OBS-01 | `payload.referenceVersionId` | `referenceVersionId + VALIDATED` | interne |
| `reference.version.published.v1` | CORE-MDM-01 | CORE-INT-01, CORE-OBS-01 | `payload.referenceVersionId` | `referenceVersionId + PUBLISHED` | interne |
| `reference.version.deprecated.v1` | CORE-MDM-01 | CORE-INT-01, CORE-OBS-01 | `payload.referenceVersionId` | `referenceVersionId + DEPRECATED` | interne |
| `reference.version.retired.v1` | CORE-MDM-01 | CORE-INT-01, CORE-OBS-01 | `payload.referenceVersionId` | `referenceVersionId + RETIRED` | interne |
| `reference.item.changed.v1` | CORE-MDM-01 | CORE-INT-01, CORE-OBS-01 | `payload.referenceVersionId` | `changeHistoryId` | interne |
| `identifier.mapping.created.v1` | CORE-MDM-02 | CORE-OBS-01 | `payload.mappingId` | `mappingId + CREATED` | confidentiel |
| `identifier.mapping.updated.v1` | CORE-MDM-02 | CORE-OBS-01 | `payload.mappingId` | `mappingId + updatedAt` | confidentiel |
| `identifier.mapping.validated.v1` | CORE-MDM-02 | CORE-OBS-01 | `payload.mappingId` | `validationId + VALIDATED` | confidentiel |
| `identifier.mapping.rejected.v1` | CORE-MDM-02 | CORE-OBS-01 | `payload.mappingId` | `validationId + REJECTED` | confidentiel |
| `identifier.mapping.deactivated.v1` | CORE-MDM-02 | CORE-OBS-01 | `payload.mappingId` | `mappingId + DEACTIVATED` | confidentiel |
| `identifier.mapping.reactivated.v1` | CORE-MDM-02 | CORE-OBS-01 | `payload.mappingId` | `mappingId + REACTIVATED` | confidentiel |
| `identifier.mapping.conflict_detected.v1` | CORE-MDM-02 | CORE-OBS-01 | `payload.mappingId` | `mappingId + CONFLICT` | confidentiel |
| `identifier.mapping.resolved.v1` | CORE-MDM-02 | CORE-OBS-01 | `payload.mappingId` | `mappingId + resolvedAt` | confidentiel |
| `integration.execution.queued.v1` | CORE-INT-01 | CORE-OBS-01 | `payload.executionId` | `executionId + QUEUED` | confidentiel |
| `integration.execution.started.v1` | CORE-INT-01 | CORE-OBS-01 | `payload.executionId` | `executionId + STARTED` | confidentiel |
| `integration.execution.succeeded.v1` | CORE-INT-01 | CORE-OBS-01 | `payload.executionId` | `executionId + SUCCEEDED` | confidentiel |
| `integration.execution.partially_succeeded.v1` | CORE-INT-01 | CORE-OBS-01 | `payload.executionId` | `executionId + PARTIALLY_SUCCEEDED` | confidentiel |
| `integration.execution.failed.v1` | CORE-INT-01 | CORE-OBS-01 | `payload.executionId` | `executionId + FAILED` | confidentiel |
| `integration.execution.retry_scheduled.v1` | CORE-INT-01 | CORE-OBS-01 | `payload.executionId` | `executionId + RETRY_SCHEDULED` | confidentiel |
| `integration.execution.cancelled.v1` | CORE-INT-01 | CORE-OBS-01 | `payload.executionId` | `executionId + CANCELLED` | confidentiel |
| `integration.error.recorded.v1` | CORE-INT-01 | CORE-OBS-01 | `payload.integrationExecutionId` | `integrationErrorId` | confidentiel |
| `audit.record.recorded.v1` | CORE-OBS-01 | aucun consommateur métier déclaré | `payload.auditRecordId` | `auditRecordId` | secret |
| `audit.integrity_check.completed.v1` | CORE-OBS-01 | aucun consommateur métier déclaré | `payload.integrityCheckId` | `integrityCheckId` | secret |

## 4. Couverture des cycles

Le catalogue couvre les cycles proposés du registre/relais, les opérations de paiement et leurs incertitudes, la réception/vérification/déduplication/traitement/rapprochement des webhooks, les versions de référentiels, la création/modification/validation/désactivation/réactivation et les conflits de correspondances, les exécutions d'intégration et les contrôles d'audit.

Cette couverture est une proposition de contrats CORE-MESH. Elle ne crée aucun événement métier des Blocs 1, 2 ou 3 et ne préjuge pas des consommateurs métier futurs.
