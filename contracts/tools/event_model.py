# -*- coding: utf-8 -*-
"""Modèle du catalogue d'événements et payloads canoniques proposés."""

UUID = {"type": "string", "format": "uuid"}
UUID7 = {"type": "string", "format": "uuid", "pattern": r"^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"}
TS = {"type": "string", "format": "date-time", "description": "Instant RFC 3339 en UTC."}
DATE = {"type": "string", "format": "date"}
TEXT = {"type": "string", "minLength": 1}
NULL_TEXT = {"type": ["string", "null"]}
NULL_UUID = {"type": ["string", "null"], "format": "uuid"}
NULL_UUID7 = {"type": ["string", "null"], "format": "uuid", "pattern": UUID7["pattern"]}
NULL_TS = {"type": ["string", "null"], "format": "date-time"}
NULL_DATE = {"type": ["string", "null"], "format": "date"}
OBJ = {"type": "object", "additionalProperties": True}
BOOL = {"type": "boolean"}
INT = {"type": "integer", "minimum": 0}
AMOUNT = {"type": ["string", "null"], "pattern": r"^(0|[1-9][0-9]{0,14})(\.[0-9]{1,4})?$", "description": "NUMERIC(19,4) sérialisé en chaîne ; RES-17 à arbitrer."}
CURRENCY = {"type": ["string", "null"], "pattern": r"^[A-Z]{3}$"}
CONFIDENCE = {"type": ["string", "null"], "pattern": r"^(0(\.[0-9]{1,4})?|1(\.0{1,4})?)$"}


def payload(title, properties, required, extra=None):
    out = {"type": "object", "title": title, "additionalProperties": False, "properties": properties, "required": required}
    if extra:
        out.update(extra)
    return out


PAYLOADS = {
    "EventDefinition": payload("Event definition payload", {
        "eventDefinitionId": UUID7, "eventCode": TEXT, "eventName": TEXT, "owningService": TEXT, "status": TEXT,
    }, ["eventDefinitionId", "eventCode", "eventName", "owningService", "status"]),
    "EventSchemaVersion": payload("Event schema version payload", {
        "eventSchemaVersionId": UUID7, "eventDefinitionId": UUID7, "version": TEXT,
        "schemaFormat": TEXT, "versionStatus": TEXT, "publishedAt": NULL_TS,
    }, ["eventSchemaVersionId", "eventDefinitionId", "version", "schemaFormat", "versionStatus"]),
    "EventProducerRegistration": payload("Event producer registration payload", {
        "registrationId": UUID7, "eventDefinitionId": UUID7, "producerService": TEXT,
        "status": TEXT, "registeredAt": TS, "revokedAt": NULL_TS,
    }, ["registrationId", "eventDefinitionId", "producerService", "status", "registeredAt"]),
    "EventConsumerRegistration": payload("Event consumer registration payload", {
        "registrationId": UUID7, "eventDefinitionId": UUID7, "consumerService": TEXT,
        "subscriptionMode": TEXT, "status": TEXT, "registeredAt": TS, "revokedAt": NULL_TS,
    }, ["registrationId", "eventDefinitionId", "consumerService", "subscriptionMode", "status", "registeredAt"]),
    "RelayDeliveryOutcome": payload("Relay delivery outcome payload", {
        "relayJobId": UUID7, "deliveryAttemptId": UUID7, "deliveryKey": TEXT,
        "eventId": UUID7, "eventCode": TEXT, "schemaVersion": TEXT,
        "producerService": TEXT, "destinationService": TEXT, "attemptNumber": INT,
        "deliveryStatus": TEXT, "completedAt": NULL_TS, "nextRetryAt": NULL_TS,
    }, ["relayJobId", "deliveryAttemptId", "deliveryKey", "eventId", "eventCode", "schemaVersion", "producerService", "destinationService", "attemptNumber", "deliveryStatus"]),
    "RelayCheckpoint": payload("Relay checkpoint payload", {
        "checkpointId": UUID7, "sourceService": TEXT, "sourceName": TEXT,
        "partitionKey": TEXT, "checkpointValue": TEXT, "checkpointAt": TS,
    }, ["checkpointId", "sourceService", "sourceName", "partitionKey", "checkpointValue", "checkpointAt"]),
    "PaymentOperation": payload("Payment operation payload", {
        "operationId": UUID7, "providerId": UUID7, "connectorConfigurationId": UUID7,
        "operationReference": TEXT, "externalReference": NULL_TEXT, "operationType": TEXT,
        "operationStatus": TEXT, "amount": AMOUNT, "currency": CURRENCY,
        "requestingService": TEXT, "requestedAt": TS, "completedAt": NULL_TS,
    }, ["operationId", "providerId", "connectorConfigurationId", "operationReference", "operationType", "operationStatus", "amount", "currency", "requestingService", "requestedAt"], {"dependentRequired": {"amount": ["currency"], "currency": ["amount"]}}),
    "PaymentInteraction": payload("Payment provider interaction payload", {
        "interactionId": UUID7, "providerOperationId": UUID7, "interactionNumber": INT,
        "interactionType": TEXT, "responseReference": NULL_TEXT, "responseCode": NULL_TEXT,
        "interactionStatus": TEXT, "errorCode": NULL_TEXT, "startedAt": TS, "completedAt": NULL_TS,
    }, ["interactionId", "providerOperationId", "interactionNumber", "interactionType", "interactionStatus", "startedAt"]),
    "WebhookReceipt": payload("Payment webhook receipt payload", {
        "webhookReceiptId": UUID7, "providerCode": TEXT, "providerEnvironment": TEXT,
        "externalNotificationId": NULL_TEXT, "notificationType": TEXT, "payloadHash": TEXT,
        "payloadReference": TEXT, "signatureValidationStatus": TEXT, "receiptStatus": TEXT,
        "receivedAt": TS, "verifiedAt": NULL_TS,
    }, ["webhookReceiptId", "providerCode", "providerEnvironment", "notificationType", "payloadHash", "payloadReference", "signatureValidationStatus", "receiptStatus", "receivedAt"]),
    "WebhookProcessing": payload("Payment webhook processing payload", {
        "processingId": UUID7, "webhookReceiptId": UUID7, "processingAttempt": INT,
        "processingStatus": TEXT, "processingResultCode": NULL_TEXT, "errorSummary": NULL_TEXT,
        "correlationId": UUID, "startedAt": TS, "completedAt": NULL_TS, "nextRetryAt": NULL_TS,
    }, ["processingId", "webhookReceiptId", "processingAttempt", "processingStatus", "correlationId", "startedAt"]),
    "WebhookEventReference": payload("Payment webhook event reference payload", {
        "eventReferenceId": UUID7, "webhookReceiptId": UUID7, "eventType": TEXT,
        "externalOperationReference": NULL_TEXT, "internalOperationReference": NULL_TEXT,
        "destinationService": NULL_TEXT, "referenceStatus": TEXT, "createdAt": TS, "publishedAt": NULL_TS,
    }, ["eventReferenceId", "webhookReceiptId", "eventType", "referenceStatus", "createdAt"], {"anyOf": [{"required": ["externalOperationReference"]}, {"required": ["internalOperationReference"]}]}),
    "ReferenceDomain": payload("Reference domain payload", {
        "domainId": UUID7, "domainCode": TEXT, "domainName": TEXT, "status": TEXT,
    }, ["domainId", "domainCode", "domainName", "status"]),
    "ReferenceVersion": payload("Reference version payload", {
        "referenceVersionId": UUID7, "domainId": UUID7, "versionNumber": INT,
        "versionStatus": TEXT, "effectiveFrom": NULL_DATE, "effectiveUntil": NULL_DATE, "publishedAt": NULL_TS,
    }, ["referenceVersionId", "domainId", "versionNumber", "versionStatus"]),
    "ReferenceItemChange": payload("Reference item change payload", {
        "changeHistoryId": UUID7, "domainId": UUID7, "referenceVersionId": UUID7,
        "referenceItemId": UUID7, "itemCode": TEXT, "itemLabel": TEXT, "attributes": OBJ,
        "status": TEXT, "changeType": TEXT, "changedBy": TEXT, "changedAt": TS,
    }, ["changeHistoryId", "domainId", "referenceVersionId", "referenceItemId", "itemCode", "itemLabel", "attributes", "status", "changeType", "changedBy", "changedAt"]),
    "IdentifierNamespace": payload("Identifier namespace payload", {
        "namespaceId": UUID7, "namespaceCode": TEXT, "namespaceName": TEXT,
        "systemOwner": TEXT, "identifierType": TEXT, "status": TEXT,
    }, ["namespaceId", "namespaceCode", "namespaceName", "systemOwner", "identifierType", "status"]),
    "IdentifierMapping": payload("Identifier mapping payload", {
        "mappingId": UUID7, "sourceNamespaceId": UUID7, "targetNamespaceId": UUID7,
        "sourceIdentifier": TEXT, "targetIdentifier": TEXT, "mappingStatus": TEXT,
        "mappingMethod": TEXT, "confidenceScore": CONFIDENCE, "createdBy": TEXT,
        "createdAt": TS, "updatedAt": TS,
    }, ["mappingId", "sourceNamespaceId", "targetNamespaceId", "sourceIdentifier", "targetIdentifier", "mappingStatus", "mappingMethod", "createdBy", "createdAt", "updatedAt"]),
    "IdentifierMappingValidation": payload("Identifier mapping validation payload", {
        "validationId": UUID7, "mappingId": UUID7, "validationType": TEXT,
        "validationStatus": TEXT, "validatedBy": NULL_TEXT, "validatedAt": NULL_TS,
    }, ["validationId", "mappingId", "validationType", "validationStatus"]),
    "IdentifierMappingResolution": payload("Identifier mapping resolution payload", {
        "mappingId": UUID7, "resolution": {"type": "string", "enum": ["CONFIRMED", "REJECTED", "CONFLICT_RESOLVED"]},
        "targetIdentifier": NULL_TEXT, "justification": TEXT, "evidenceReference": NULL_TEXT,
        "resolvedBy": TEXT, "resolvedAt": TS,
    }, ["mappingId", "resolution", "justification", "resolvedBy", "resolvedAt"]),
    "IntegrationDefinition": payload("Integration definition payload", {
        "integrationDefinitionId": UUID7, "integrationCode": TEXT, "integrationName": TEXT,
        "integrationType": TEXT, "externalSystem": TEXT, "direction": TEXT, "status": TEXT,
    }, ["integrationDefinitionId", "integrationCode", "integrationName", "integrationType", "externalSystem", "direction", "status"]),
    "ConnectorConfiguration": payload("Connector configuration payload", {
        "connectorConfigurationId": UUID7, "integrationDefinitionId": UUID7,
        "configurationCode": TEXT, "configurationVersion": INT, "environment": TEXT,
        "endpointReference": TEXT, "credentialsReference": TEXT, "status": TEXT,
    }, ["connectorConfigurationId", "integrationDefinitionId", "configurationCode", "configurationVersion", "environment", "endpointReference", "credentialsReference", "status"]),
    "TransformationDefinition": payload("Transformation definition payload", {
        "transformationDefinitionId": UUID7, "integrationDefinitionId": UUID7,
        "transformationCode": TEXT, "transformationVersion": TEXT, "sourceFormat": TEXT,
        "targetFormat": TEXT, "status": TEXT,
    }, ["transformationDefinitionId", "integrationDefinitionId", "transformationCode", "transformationVersion", "sourceFormat", "targetFormat", "status"]),
    "IntegrationExecution": payload("Integration execution payload", {
        "executionId": UUID7, "integrationDefinitionId": UUID7, "connectorConfigurationId": UUID7,
        "transformationDefinitionId": NULL_UUID7, "executionReference": TEXT,
        "executionStatus": TEXT, "requestingService": TEXT, "correlationId": UUID,
        "queuedAt": TS, "startedAt": NULL_TS, "completedAt": NULL_TS,
    }, ["executionId", "integrationDefinitionId", "connectorConfigurationId", "executionReference", "executionStatus", "requestingService", "correlationId", "queuedAt"]),
    "IntegrationError": payload("Integration error payload", {
        "integrationErrorId": UUID7, "integrationExecutionId": UUID7, "errorCode": TEXT,
        "errorCategory": TEXT, "retryable": BOOL, "occurredAt": TS,
    }, ["integrationErrorId", "integrationExecutionId", "errorCode", "errorCategory", "retryable", "occurredAt"]),
    "AuditRecord": payload("Audit record payload", {
        "auditRecordId": UUID7, "auditEventCode": TEXT, "eventVersion": TEXT,
        "sourceServiceCode": TEXT, "sourceSystemCode": TEXT, "actorType": TEXT,
        "actorReference": TEXT, "actionCode": TEXT, "resourceType": TEXT,
        "resourceReference": TEXT, "result": TEXT, "reasonCode": NULL_TEXT,
        "correlationId": UUID, "causationId": NULL_UUID, "occurredAt": TS,
        "recordedAt": TS, "integrityHash": NULL_TEXT,
    }, ["auditRecordId", "auditEventCode", "eventVersion", "sourceServiceCode", "sourceSystemCode", "actorType", "actorReference", "actionCode", "resourceType", "resourceReference", "result", "correlationId", "occurredAt", "recordedAt"]),
    "AuditIntegrityCheck": payload("Audit integrity check payload", {
        "integrityCheckId": UUID7, "checkScopeType": {"type": "string", "enum": ["RECORD", "BATCH"]},
        "auditRecordId": NULL_UUID7, "scopeReference": NULL_TEXT, "checkType": TEXT,
        "checkStatus": TEXT, "expectedIntegrityReference": NULL_TEXT,
        "actualIntegrityReference": NULL_TEXT, "failureReason": NULL_TEXT,
        "checkedAt": TS, "checkerReference": TEXT, "correlationId": UUID,
    }, ["integrityCheckId", "checkScopeType", "checkType", "checkStatus", "checkedAt", "checkerReference", "correlationId"], {"oneOf": [{"properties": {"checkScopeType": {"const": "RECORD"}}, "required": ["auditRecordId"]}, {"properties": {"checkScopeType": {"const": "BATCH"}}, "required": ["scopeReference"]}]}),
}


def E(event_type, title, producer, consumers, partition_key, idempotency, classification, payload_name, stream, description=""):
    return {
        "eventType": event_type, "title": title, "producer": producer,
        "consumers": consumers, "partitionKey": partition_key,
        "idempotencyKey": idempotency, "dataClassification": classification,
        "payloadDefinition": payload_name, "stream": stream, "description": description,
        "compatibility": "BACKWARD", "status": "PROPOSED",
    }


EVENTS = [
    E("event.definition.created.v1", "Définition d'événement créée", "CORE-EVT-01", ["CORE-EVT-02", "CORE-OBS-01"], "payload.eventDefinitionId", "eventDefinitionId + CREATED", "interne", "EventDefinition", "core-mesh.event.definition.v1"),
    E("event.schema_version.created.v1", "Version de schéma créée", "CORE-EVT-01", ["CORE-EVT-02", "CORE-OBS-01"], "payload.eventDefinitionId", "eventSchemaVersionId + CREATED", "interne", "EventSchemaVersion", "core-mesh.event.schema_version.v1"),
    E("event.schema_version.validated.v1", "Version de schéma validée", "CORE-EVT-01", ["CORE-EVT-02", "CORE-OBS-01"], "payload.eventDefinitionId", "eventSchemaVersionId + VALIDATED", "interne", "EventSchemaVersion", "core-mesh.event.schema_version.v1"),
    E("event.schema_version.published.v1", "Version de schéma publiée", "CORE-EVT-01", ["CORE-EVT-02", "CORE-OBS-01"], "payload.eventDefinitionId", "eventSchemaVersionId + PUBLISHED", "interne", "EventSchemaVersion", "core-mesh.event.schema_version.v1"),
    E("event.schema_version.deprecated.v1", "Version de schéma dépréciée", "CORE-EVT-01", ["CORE-EVT-02", "CORE-OBS-01"], "payload.eventDefinitionId", "eventSchemaVersionId + DEPRECATED", "interne", "EventSchemaVersion", "core-mesh.event.schema_version.v1"),
    E("event.schema_version.retired.v1", "Version de schéma retirée", "CORE-EVT-01", ["CORE-EVT-02", "CORE-OBS-01"], "payload.eventDefinitionId", "eventSchemaVersionId + RETIRED", "interne", "EventSchemaVersion", "core-mesh.event.schema_version.v1"),
    E("event.producer_registration.registered.v1", "Producteur inscrit", "CORE-EVT-01", ["CORE-EVT-02", "CORE-OBS-01"], "payload.eventDefinitionId", "registrationId", "interne", "EventProducerRegistration", "core-mesh.event.producer_registration.v1"),
    E("event.producer_registration.revoked.v1", "Producteur révoqué", "CORE-EVT-01", ["CORE-EVT-02", "CORE-OBS-01"], "payload.eventDefinitionId", "registrationId + revokedAt", "interne", "EventProducerRegistration", "core-mesh.event.producer_registration.v1"),
    E("event.consumer_registration.registered.v1", "Consommateur inscrit", "CORE-EVT-01", ["CORE-EVT-02", "CORE-OBS-01"], "payload.eventDefinitionId", "registrationId", "interne", "EventConsumerRegistration", "core-mesh.event.consumer_registration.v1"),
    E("event.consumer_registration.revoked.v1", "Consommateur révoqué", "CORE-EVT-01", ["CORE-EVT-02", "CORE-OBS-01"], "payload.eventDefinitionId", "registrationId + revokedAt", "interne", "EventConsumerRegistration", "core-mesh.event.consumer_registration.v1"),

    E("event.delivery.queued.v1", "Livraison en file", "CORE-EVT-02", ["CORE-OBS-01"], "payload.relayJobId", "relayJobId + QUEUED", "confidentiel", "RelayDeliveryOutcome", "core-mesh.event.delivery.v1"),
    E("event.delivery.started.v1", "Livraison démarrée", "CORE-EVT-02", ["CORE-OBS-01"], "payload.relayJobId", "deliveryAttemptId + STARTED", "confidentiel", "RelayDeliveryOutcome", "core-mesh.event.delivery.v1"),
    E("event.delivery.delivered.v1", "Livraison réussie", "CORE-EVT-02", ["CORE-OBS-01"], "payload.relayJobId", "deliveryAttemptId + DELIVERED", "confidentiel", "RelayDeliveryOutcome", "core-mesh.event.delivery.v1"),
    E("event.delivery.retry_scheduled.v1", "Nouvelle livraison programmée", "CORE-EVT-02", ["CORE-OBS-01"], "payload.relayJobId", "deliveryAttemptId + nextRetryAt", "confidentiel", "RelayDeliveryOutcome", "core-mesh.event.delivery.v1"),
    E("event.delivery.dead_lettered.v1", "Livraison placée en DLQ", "CORE-EVT-02", ["CORE-OBS-01"], "payload.relayJobId", "deliveryAttemptId + DEAD_LETTER", "confidentiel", "RelayDeliveryOutcome", "core-mesh.event.delivery.v1"),
    E("event.delivery.cancelled.v1", "Livraison annulée", "CORE-EVT-02", ["CORE-OBS-01"], "payload.relayJobId", "relayJobId + CANCELLED", "confidentiel", "RelayDeliveryOutcome", "core-mesh.event.delivery.v1"),
    E("event.checkpoint.updated.v1", "Checkpoint de relais mis à jour", "CORE-EVT-02", ["CORE-OBS-01"], "payload.sourceService + payload.partitionKey", "checkpointId + checkpointAt", "interne", "RelayCheckpoint", "core-mesh.event.checkpoint.v1"),

    E("payment.operation.requested.v1", "Opération de paiement demandée", "CORE-PAY-01", ["CORE-PAY-02", "CORE-OBS-01"], "payload.operationId", "operationId + REQUESTED", "confidentiel", "PaymentOperation", "core-mesh.payment.operation.v1"),
    E("payment.operation.succeeded.v1", "Opération de paiement réussie", "CORE-PAY-01", ["CORE-PAY-02", "CORE-OBS-01"], "payload.operationId", "operationId + SUCCEEDED", "confidentiel", "PaymentOperation", "core-mesh.payment.operation.v1"),
    E("payment.operation.failed.v1", "Opération de paiement échouée", "CORE-PAY-01", ["CORE-PAY-02", "CORE-OBS-01"], "payload.operationId", "operationId + FAILED", "confidentiel", "PaymentOperation", "core-mesh.payment.operation.v1"),
    E("payment.operation.unknown.v1", "Résultat de paiement incertain", "CORE-PAY-01", ["CORE-PAY-02", "CORE-OBS-01"], "payload.operationId", "operationId + UNKNOWN", "confidentiel", "PaymentOperation", "core-mesh.payment.operation.v1"),
    E("payment.operation.reconciled.v1", "Opération de paiement rapprochée", "CORE-PAY-01", ["CORE-PAY-02", "CORE-OBS-01"], "payload.operationId", "operationId + RECONCILED", "confidentiel", "PaymentOperation", "core-mesh.payment.operation.v1"),
    E("payment.provider_interaction.recorded.v1", "Interaction prestataire enregistrée", "CORE-PAY-01", ["CORE-OBS-01"], "payload.providerOperationId", "interactionId", "confidentiel", "PaymentInteraction", "core-mesh.payment.provider_interaction.v1"),

    E("payment.webhook.received.v1", "Webhook de paiement reçu", "CORE-PAY-02", ["CORE-PAY-01", "CORE-OBS-01"], "payload.webhookReceiptId", "webhookReceiptId + RECEIVED", "secret", "WebhookReceipt", "core-mesh.payment.webhook.v1"),
    E("payment.webhook.verified.v1", "Webhook de paiement vérifié", "CORE-PAY-02", ["CORE-PAY-01", "CORE-OBS-01"], "payload.webhookReceiptId", "webhookReceiptId + VERIFIED", "secret", "WebhookReceipt", "core-mesh.payment.webhook.v1"),
    E("payment.webhook.invalid_signature.v1", "Signature de webhook invalide", "CORE-PAY-02", ["CORE-OBS-01"], "payload.webhookReceiptId", "webhookReceiptId + INVALID_SIGNATURE", "secret", "WebhookReceipt", "core-mesh.payment.webhook.v1"),
    E("payment.webhook.duplicate.v1", "Webhook de paiement dupliqué", "CORE-PAY-02", ["CORE-OBS-01"], "payload.webhookReceiptId", "webhookReceiptId + DUPLICATE", "secret", "WebhookReceipt", "core-mesh.payment.webhook.v1"),
    E("payment.webhook.rejected.v1", "Webhook de paiement rejeté", "CORE-PAY-02", ["CORE-OBS-01"], "payload.webhookReceiptId", "webhookReceiptId + REJECTED", "secret", "WebhookReceipt", "core-mesh.payment.webhook.v1"),
    E("payment.webhook.processing_started.v1", "Traitement de webhook démarré", "CORE-PAY-02", ["CORE-OBS-01"], "payload.webhookReceiptId", "processingId + PROCESSING", "confidentiel", "WebhookProcessing", "core-mesh.payment.webhook.v1"),
    E("payment.webhook.processing_succeeded.v1", "Traitement de webhook réussi", "CORE-PAY-02", ["CORE-PAY-01", "CORE-OBS-01"], "payload.webhookReceiptId", "processingId + SUCCEEDED", "confidentiel", "WebhookProcessing", "core-mesh.payment.webhook.v1"),
    E("payment.webhook.processing_retry_scheduled.v1", "Nouveau traitement de webhook programmé", "CORE-PAY-02", ["CORE-OBS-01"], "payload.webhookReceiptId", "processingId + RETRY_SCHEDULED", "confidentiel", "WebhookProcessing", "core-mesh.payment.webhook.v1"),
    E("payment.webhook.processing_failed.v1", "Traitement de webhook échoué", "CORE-PAY-02", ["CORE-OBS-01"], "payload.webhookReceiptId", "processingId + FAILED", "confidentiel", "WebhookProcessing", "core-mesh.payment.webhook.v1"),
    E("payment.webhook.reconciled.v1", "Webhook rapproché d'une opération", "CORE-PAY-02", ["CORE-PAY-01", "CORE-OBS-01"], "payload.webhookReceiptId", "eventReferenceId", "confidentiel", "WebhookEventReference", "core-mesh.payment.webhook.v1"),

    E("reference.domain.created.v1", "Domaine de référentiel créé", "CORE-MDM-01", ["CORE-OBS-01"], "payload.domainId", "domainId", "interne", "ReferenceDomain", "core-mesh.reference.domain.v1"),
    E("reference.version.created.v1", "Version de référentiel créée", "CORE-MDM-01", ["CORE-OBS-01"], "payload.referenceVersionId", "referenceVersionId", "interne", "ReferenceVersion", "core-mesh.reference.version.v1"),
    E("reference.version.validated.v1", "Version de référentiel validée", "CORE-MDM-01", ["CORE-OBS-01"], "payload.referenceVersionId", "referenceVersionId + VALIDATED", "interne", "ReferenceVersion", "core-mesh.reference.version.v1"),
    E("reference.version.published.v1", "Version de référentiel publiée", "CORE-MDM-01", ["CORE-INT-01", "CORE-OBS-01"], "payload.referenceVersionId", "referenceVersionId + PUBLISHED", "interne", "ReferenceVersion", "core-mesh.reference.version.v1"),
    E("reference.version.deprecated.v1", "Version de référentiel dépréciée", "CORE-MDM-01", ["CORE-INT-01", "CORE-OBS-01"], "payload.referenceVersionId", "referenceVersionId + DEPRECATED", "interne", "ReferenceVersion", "core-mesh.reference.version.v1"),
    E("reference.version.retired.v1", "Version de référentiel retirée", "CORE-MDM-01", ["CORE-INT-01", "CORE-OBS-01"], "payload.referenceVersionId", "referenceVersionId + RETIRED", "interne", "ReferenceVersion", "core-mesh.reference.version.v1"),
    E("reference.item.changed.v1", "Item de référentiel modifié", "CORE-MDM-01", ["CORE-INT-01", "CORE-OBS-01"], "payload.referenceVersionId", "changeHistoryId", "interne", "ReferenceItemChange", "core-mesh.reference.item.v1"),

    E("identifier.mapping.created.v1", "Correspondance d'identifiants créée", "CORE-MDM-02", ["CORE-OBS-01"], "payload.mappingId", "mappingId + CREATED", "confidentiel", "IdentifierMapping", "core-mesh.identifier.mapping.v1"),
    E("identifier.mapping.updated.v1", "Correspondance d'identifiants modifiée", "CORE-MDM-02", ["CORE-OBS-01"], "payload.mappingId", "mappingId + updatedAt", "confidentiel", "IdentifierMapping", "core-mesh.identifier.mapping.v1"),
    E("identifier.mapping.validated.v1", "Correspondance d'identifiants validée", "CORE-MDM-02", ["CORE-OBS-01"], "payload.mappingId", "validationId + VALIDATED", "confidentiel", "IdentifierMappingValidation", "core-mesh.identifier.mapping.v1"),
    E("identifier.mapping.rejected.v1", "Correspondance d'identifiants rejetée", "CORE-MDM-02", ["CORE-OBS-01"], "payload.mappingId", "validationId + REJECTED", "confidentiel", "IdentifierMappingValidation", "core-mesh.identifier.mapping.v1"),
    E("identifier.mapping.deactivated.v1", "Correspondance d'identifiants désactivée", "CORE-MDM-02", ["CORE-OBS-01"], "payload.mappingId", "mappingId + DEACTIVATED", "confidentiel", "IdentifierMapping", "core-mesh.identifier.mapping.v1"),
    E("identifier.mapping.reactivated.v1", "Correspondance d'identifiants réactivée", "CORE-MDM-02", ["CORE-OBS-01"], "payload.mappingId", "mappingId + REACTIVATED", "confidentiel", "IdentifierMapping", "core-mesh.identifier.mapping.v1", "Réactivation proposée après nouvelle vérification et validation (MDM-02-D08)."),
    E("identifier.mapping.conflict_detected.v1", "Conflit de correspondance détecté", "CORE-MDM-02", ["CORE-OBS-01"], "payload.mappingId", "mappingId + CONFLICT", "confidentiel", "IdentifierMapping", "core-mesh.identifier.mapping.v1"),
    E("identifier.mapping.resolved.v1", "Conflit de correspondance résolu", "CORE-MDM-02", ["CORE-OBS-01"], "payload.mappingId", "mappingId + resolvedAt", "confidentiel", "IdentifierMappingResolution", "core-mesh.identifier.mapping.v1"),

    E("integration.execution.queued.v1", "Exécution d'intégration en file", "CORE-INT-01", ["CORE-OBS-01"], "payload.executionId", "executionId + QUEUED", "confidentiel", "IntegrationExecution", "core-mesh.integration.execution.v1"),
    E("integration.execution.started.v1", "Exécution d'intégration démarrée", "CORE-INT-01", ["CORE-OBS-01"], "payload.executionId", "executionId + STARTED", "confidentiel", "IntegrationExecution", "core-mesh.integration.execution.v1"),
    E("integration.execution.succeeded.v1", "Exécution d'intégration réussie", "CORE-INT-01", ["CORE-OBS-01"], "payload.executionId", "executionId + SUCCEEDED", "confidentiel", "IntegrationExecution", "core-mesh.integration.execution.v1"),
    E("integration.execution.partially_succeeded.v1", "Exécution d'intégration partiellement réussie", "CORE-INT-01", ["CORE-OBS-01"], "payload.executionId", "executionId + PARTIALLY_SUCCEEDED", "confidentiel", "IntegrationExecution", "core-mesh.integration.execution.v1"),
    E("integration.execution.failed.v1", "Exécution d'intégration échouée", "CORE-INT-01", ["CORE-OBS-01"], "payload.executionId", "executionId + FAILED", "confidentiel", "IntegrationExecution", "core-mesh.integration.execution.v1"),
    E("integration.execution.retry_scheduled.v1", "Nouvelle exécution d'intégration programmée", "CORE-INT-01", ["CORE-OBS-01"], "payload.executionId", "executionId + RETRY_SCHEDULED", "confidentiel", "IntegrationExecution", "core-mesh.integration.execution.v1"),
    E("integration.execution.cancelled.v1", "Exécution d'intégration annulée", "CORE-INT-01", ["CORE-OBS-01"], "payload.executionId", "executionId + CANCELLED", "confidentiel", "IntegrationExecution", "core-mesh.integration.execution.v1"),
    E("integration.error.recorded.v1", "Erreur d'intégration enregistrée", "CORE-INT-01", ["CORE-OBS-01"], "payload.integrationExecutionId", "integrationErrorId", "confidentiel", "IntegrationError", "core-mesh.integration.error.v1"),

    E("audit.record.recorded.v1", "Trace d'audit enregistrée", "CORE-OBS-01", [], "payload.auditRecordId", "auditRecordId", "secret", "AuditRecord", "core-mesh.audit.record.v1", "Aucun consommateur métier CORE-MESH contractuel dans ce lot ; transport et supervision restent proposés."),
    E("audit.integrity_check.completed.v1", "Contrôle d'intégrité d'audit terminé", "CORE-OBS-01", [], "payload.integrityCheckId", "integrityCheckId", "secret", "AuditIntegrityCheck", "core-mesh.audit.integrity_check.v1", "Le mécanisme cryptographique reste RES-22 ; l'événement ne prouve pas à lui seul l'intégrité."),
]
