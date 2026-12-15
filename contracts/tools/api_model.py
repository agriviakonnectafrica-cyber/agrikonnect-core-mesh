# -*- coding: utf-8 -*-
"""Définitions documentaires des ressources API proposées — CORE-MESH."""


def R(table, name, collection, item, create_fields=None, update_fields=None,
      filters=None, create=True, update=False, get=True, scopes=None,
      list_description="", create_description=""):
    if isinstance(get, dict) and scopes is None:
        scopes = get
        get = True
    if isinstance(update, dict) and scopes is None:
        scopes = update
        update = False
    return {
        "table": table, "name": name, "collection": collection, "item": item,
        "create_fields": create_fields or [], "update_fields": update_fields or [],
        "filters": filters or [], "create": create, "update": update, "get": get,
        "scopes": scopes or {}, "list_description": list_description,
        "create_description": create_description,
    }


SERVICES = [
    {
        "code": "CORE-EVT-01", "title": "Event Registry API", "version": "1.0.0-proposal",
        "schema": "core_event_registry", "database": "AGRIKONNECT_DB_02", "component": "COMP-01 / COMP-02",
        "description": "Catalogue des définitions, schémas versionnés et inscriptions des producteurs/consommateurs.",
        "scopes": {
            "core_evt_01.read": "Lire le registre et les inscriptions.",
            "core_evt_01.write": "Créer des définitions, schémas et inscriptions.",
            "core_evt_01.publish": "Publier ou retirer une version de schéma.",
            "core_evt_01.admin": "Révoquer des inscriptions.",
        },
        "resources": [
            R("event_definition", "EventDefinition", "/api/v1/event-definitions", "/api/v1/event-definitions/{id}",
              ["event_code", "event_name", "description", "owning_service"], ["event_name", "description"],
              [("owning_service", "string"), ("status", "string")], True, True,
              {"read": "core_evt_01.read", "write": "core_evt_01.write"}),
            R("event_schema_version", "EventSchemaVersion", "/api/v1/event-definitions/{id}/schema-versions", "/api/v1/event-schema-versions/{id}",
              ["version", "schema_format", "schema_definition"], [],
              [("version_status", "string"), ("is_active", "boolean")], True, False,
              {"read": "core_evt_01.read", "write": "core_evt_01.write"}),
            R("event_producer_registration", "EventProducerRegistration", "/api/v1/event-definitions/{id}/producer-registrations", "/api/v1/event-producer-registrations/{id}",
              ["producer_service"], [], [("status", "string")], True, False,
              {"read": "core_evt_01.read", "write": "core_evt_01.write"}),
            R("event_consumer_registration", "EventConsumerRegistration", "/api/v1/event-definitions/{id}/consumer-registrations", "/api/v1/event-consumer-registrations/{id}",
              ["consumer_service", "subscription_mode"], [], [("status", "string")], True, False,
              {"read": "core_evt_01.read", "write": "core_evt_01.write"}),
        ],
        "actions": [
            {"path": "/api/v1/event-schema-versions/{id}/publication", "name": "publishEventSchemaVersion", "summary": "Publier une version de schéma validée", "scope": "core_evt_01.publish", "request": "LifecycleAction", "response": "EventSchemaVersion"},
            {"path": "/api/v1/event-producer-registrations/{id}/revocation", "name": "revokeEventProducerRegistration", "summary": "Révoquer une inscription producteur sans la supprimer", "scope": "core_evt_01.admin", "request": "RevocationAction", "response": "EventProducerRegistration"},
            {"path": "/api/v1/event-consumer-registrations/{id}/revocation", "name": "revokeEventConsumerRegistration", "summary": "Révoquer une inscription consommateur sans la supprimer", "scope": "core_evt_01.admin", "request": "RevocationAction", "response": "EventConsumerRegistration"},
        ],
    },
    {
        "code": "CORE-EVT-02", "title": "Event Relay API", "version": "1.0.0-proposal",
        "schema": "core_event_relay", "database": "AGRIKONNECT_DB_02", "component": "COMP-01 / COMP-02",
        "description": "Consultation et opérations contrôlées de relais, tentatives et checkpoints. Aucune garantie exactly-once.",
        "scopes": {"core_evt_02.read": "Lire jobs, tentatives et checkpoints.", "core_evt_02.operate": "Reprogrammer ou annuler un relais de façon auditée."},
        "resources": [
            R("event_relay_job", "EventRelayJob", "/api/v1/event-relay-jobs", "/api/v1/event-relay-jobs/{id}", [], [],
              [("delivery_status", "string"), ("destination_service", "string"), ("event_code", "string"), ("correlation_id", "uuid")], False, False, True,
              {"read": "core_evt_02.read"}),
            R("event_delivery_attempt", "EventDeliveryAttempt", "/api/v1/event-relay-jobs/{id}/delivery-attempts", "/api/v1/event-delivery-attempts/{id}", [], [],
              [("attempt_status", "string")], False, False, True, {"read": "core_evt_02.read"}),
            R("event_relay_checkpoint", "EventRelayCheckpoint", "/api/v1/event-relay-checkpoints", "/api/v1/event-relay-checkpoints/{id}", [], [],
              [("source_service", "string"), ("source_name", "string"), ("partition_key", "string")], False, False, True,
              {"read": "core_evt_02.read"}),
        ],
        "actions": [
            {"path": "/api/v1/event-relay-jobs/{id}/retry", "name": "retryEventRelayJob", "summary": "Reprogrammer manuellement un job sans fixer de seuil de retry", "scope": "core_evt_02.operate", "request": "RetryAction", "response": "EventRelayJob"},
            {"path": "/api/v1/event-relay-jobs/{id}/cancellation", "name": "cancelEventRelayJob", "summary": "Annuler un job non terminal sans le supprimer", "scope": "core_evt_02.operate", "request": "CancellationAction", "response": "EventRelayJob"},
        ],
    },
    {
        "code": "CORE-PAY-01", "title": "Payment Connector API", "version": "1.0.0-proposal",
        "schema": "core_payment_connector", "database": "AGRIKONNECT_DB_01", "component": "COMP-03",
        "description": "Opérations techniques de paiement et configurations non secrètes des prestataires. Aucun objet métier commande/facture/solde.",
        "scopes": {
            "core_pay_01.read": "Lire prestataires, configurations, opérations et interactions.",
            "core_pay_01.configure": "Gérer les configurations non secrètes.",
            "core_pay_01.operate": "Initier une opération de paiement.",
            "core_pay_01.reconcile": "Rapprocher une opération incertaine.",
        },
        "resources": [
            R("payment_provider", "PaymentProvider", "/api/v1/payment-providers", "/api/v1/payment-providers/{id}",
              ["provider_code", "provider_name", "provider_type", "country_code"], ["provider_name", "status"],
              [("status", "string"), ("provider_type", "string"), ("country_code", "string")], True, True,
              {"read": "core_pay_01.read", "write": "core_pay_01.configure"}),
            R("payment_connector_configuration", "PaymentConnectorConfiguration", "/api/v1/payment-provider-configurations", "/api/v1/payment-provider-configurations/{id}",
              ["provider_id", "configuration_code", "configuration_version", "environment", "endpoint_reference", "credentials_reference", "configuration_parameters"], ["status"],
              [("provider_id", "uuid"), ("environment", "string"), ("status", "string")], True, True,
              {"read": "core_pay_01.read", "write": "core_pay_01.configure"}),
            R("payment_provider_operation", "PaymentProviderOperation", "/api/v1/payment-operations", "/api/v1/payment-operations/{id}",
              ["provider_id", "connector_configuration_id", "operation_reference", "external_reference", "operation_type", "amount", "currency", "requesting_service", "correlation_id"], [],
              [("provider_id", "uuid"), ("operation_status", "string"), ("operation_type", "string"), ("requesting_service", "string"), ("correlation_id", "uuid")], True, False,
              {"read": "core_pay_01.read", "write": "core_pay_01.operate"}),
            R("payment_provider_interaction", "PaymentProviderInteraction", "/api/v1/payment-operations/{id}/interactions", "/api/v1/payment-provider-interactions/{id}", [], [],
              [("interaction_status", "string"), ("interaction_type", "string")], False, False, True, {"read": "core_pay_01.read"}),
        ],
        "actions": [
            {"path": "/api/v1/payment-operations/{id}/reconciliation", "name": "reconcilePaymentOperation", "summary": "Rapprocher une opération UNKNOWN/PENDING sans répétition aveugle", "scope": "core_pay_01.reconcile", "request": "ReconciliationAction", "response": "PaymentProviderOperation"},
        ],
    },
    {
        "code": "CORE-PAY-02", "title": "Payment Webhook API", "version": "1.0.0-proposal",
        "schema": "core_payment_webhook", "database": "AGRIKONNECT_DB_01", "component": "COMP-03",
        "description": "Réception durable, signature, déduplication, traitement et rapprochement des notifications de paiement.",
        "scopes": {"core_pay_02.read": "Lire reçus, traitements et références.", "core_pay_02.operate": "Publier une référence de rapprochement.", "core_pay_02.reprocess": "Autoriser un retraitement contrôlé."},
        "resources": [
            R("payment_webhook_receipt", "PaymentWebhookReceipt", "/api/v1/payment-webhook-receipts", "/api/v1/payment-webhook-receipts/{id}", [], [],
              [("provider_code", "string"), ("provider_environment", "string"), ("receipt_status", "string"), ("notification_type", "string")], False, False, True,
              {"read": "core_pay_02.read"}),
            R("payment_webhook_processing", "PaymentWebhookProcessing", "/api/v1/payment-webhook-receipts/{id}/processing-attempts", "/api/v1/payment-webhook-processing/{id}", [], [],
              [("processing_status", "string")], False, False, True, {"read": "core_pay_02.read"}),
            R("payment_webhook_event_reference", "PaymentWebhookEventReference", "/api/v1/payment-webhook-receipts/{id}/event-references", "/api/v1/payment-webhook-event-references/{id}", [], [],
              [("reference_status", "string"), ("event_type", "string")], False, False, True, {"read": "core_pay_02.read"}),
        ],
        "actions": [
            {"path": "/api/v1/payment-webhook-receipts/{id}/reprocessing", "name": "reprocessPaymentWebhook", "summary": "Retraiter un reçu persisté sans modifier sa preuve initiale", "scope": "core_pay_02.reprocess", "request": "ReprocessingAction", "response": "PaymentWebhookReceipt"},
            {"path": "/api/v1/payment-webhook-event-references/{id}/publication", "name": "publishPaymentWebhookReference", "summary": "Publier ou republier une référence de rapprochement", "scope": "core_pay_02.operate", "request": "PublicationRetryAction", "response": "PaymentWebhookEventReference"},
        ],
        "public_ingest": True,
    },
    {
        "code": "CORE-MDM-01", "title": "Reference Data API", "version": "1.0.0-proposal",
        "schema": "core_reference_data", "database": "AGRIKONNECT_DB_01", "component": "COMP-04",
        "description": "Domaines, versions, items et historique de référentiels avec publication immuable.",
        "scopes": {
            "core_mdm_01.read": "Lire référentiels et historique.",
            "core_mdm_01.edit": "Créer et modifier les versions non publiées.",
            "core_mdm_01.validate": "Valider une version.",
            "core_mdm_01.publish": "Publier, déprécier ou retirer une version.",
        },
        "resources": [
            R("reference_domain", "ReferenceDomain", "/api/v1/reference-domains", "/api/v1/reference-domains/{id}",
              ["domain_code", "domain_name", "description"], ["domain_name", "description", "status"],
              [("status", "string")], True, True, {"read": "core_mdm_01.read", "write": "core_mdm_01.edit"}),
            R("reference_version", "ReferenceVersion", "/api/v1/reference-domains/{id}/versions", "/api/v1/reference-versions/{id}",
              ["version_number", "effective_from", "effective_until"], [], [("version_status", "string")], True, False,
              {"read": "core_mdm_01.read", "write": "core_mdm_01.edit"}),
            R("reference_item", "ReferenceItem", "/api/v1/reference-versions/{id}/items", "/api/v1/reference-items/{id}",
              ["item_code", "item_label", "description", "attributes", "parent_item_id"], ["item_label", "description", "attributes", "status"],
              [("status", "string"), ("item_code", "string")], True, True, {"read": "core_mdm_01.read", "write": "core_mdm_01.edit"}),
            R("reference_change_history", "ReferenceChangeHistory", "/api/v1/reference-change-history", "/api/v1/reference-change-history/{id}", [], [],
              [("change_type", "string"), ("domain_id", "uuid"), ("reference_version_id", "uuid"), ("reference_item_id", "uuid")], False, False, True,
              {"read": "core_mdm_01.read"}),
        ],
        "actions": [
            {"path": "/api/v1/reference-versions/{id}/transition", "name": "transitionReferenceVersion", "summary": "Valider, publier, déprécier ou retirer une version", "scope": "core_mdm_01.publish", "request": "ReferenceVersionTransition", "response": "ReferenceVersion", "scopes_by_target": {"VALIDATED": "core_mdm_01.validate", "PUBLISHED": "core_mdm_01.publish", "DEPRECATED": "core_mdm_01.publish", "RETIRED": "core_mdm_01.publish"}},
        ],
    },
    {
        "code": "CORE-MDM-02", "title": "Identifier Mapping API", "version": "1.0.0-proposal",
        "schema": "core_identifier_mapping", "database": "AGRIKONNECT_DB_01", "component": "COMP-04",
        "description": "Correspondances explicites, validations et résolution de conflits sans fusion automatique.",
        "scopes": {
            "core_mdm_02.read": "Lire namespaces, correspondances, validations et historique.",
            "core_mdm_02.edit": "Créer namespaces et correspondances.",
            "core_mdm_02.validate": "Valider une correspondance.",
            "core_mdm_02.resolve": "Résoudre explicitement un conflit.",
        },
        "resources": [
            R("identifier_namespace", "IdentifierNamespace", "/api/v1/identifier-namespaces", "/api/v1/identifier-namespaces/{id}",
              ["namespace_code", "namespace_name", "system_owner", "identifier_type"], ["namespace_name", "system_owner", "identifier_type", "status"],
              [("status", "string"), ("identifier_type", "string")], True, True, {"read": "core_mdm_02.read", "write": "core_mdm_02.edit"}),
            R("identifier_mapping", "IdentifierMapping", "/api/v1/identifier-mappings", "/api/v1/identifier-mappings/{id}",
              ["source_namespace_id", "target_namespace_id", "source_identifier", "target_identifier", "mapping_method", "confidence_score"], ["mapping_status", "mapping_method", "confidence_score"],
              [("mapping_status", "string"), ("source_namespace_id", "uuid"), ("target_namespace_id", "uuid")], True, True,
              {"read": "core_mdm_02.read", "write": "core_mdm_02.edit"}),
            R("identifier_mapping_history", "IdentifierMappingHistory", "/api/v1/identifier-mappings/{id}/history", "/api/v1/identifier-mapping-history/{id}", [], [],
              [("action_type", "string")], False, False, True, {"read": "core_mdm_02.read"}),
            R("identifier_mapping_validation", "IdentifierMappingValidation", "/api/v1/identifier-mappings/{id}/validations", "/api/v1/identifier-mapping-validations/{id}",
              ["validation_type", "validation_result"], [], [("validation_status", "string"), ("validation_type", "string")], True, False,
              {"read": "core_mdm_02.read", "write": "core_mdm_02.validate"}),
        ],
        "actions": [
            {"path": "/api/v1/identifier-mappings/{id}/resolution", "name": "resolveIdentifierMapping", "summary": "Résoudre explicitement un conflit sans fusion automatique", "scope": "core_mdm_02.resolve", "request": "MappingResolutionAction", "response": "IdentifierMapping"},
        ],
    },
    {
        "code": "CORE-INT-01", "title": "External Integration API", "version": "1.0.0-proposal",
        "schema": "core_external_integration", "database": "AGRIKONNECT_DB_02", "component": "COMP-05",
        "description": "Définitions, configurations, transformations et exécutions d'intégration sans propriété des données métier.",
        "scopes": {
            "core_int_01.read": "Lire définitions, configurations, exécutions et erreurs.",
            "core_int_01.configure": "Gérer définitions, configurations et transformations.",
            "core_int_01.execute": "Déclencher, reprendre ou annuler une exécution.",
        },
        "resources": [
            R("integration_definition", "IntegrationDefinition", "/api/v1/integration-definitions", "/api/v1/integration-definitions/{id}",
              ["integration_code", "integration_name", "integration_type", "external_system", "direction"], ["integration_name", "integration_type", "external_system", "direction", "status"],
              [("status", "string"), ("direction", "string"), ("integration_type", "string")], True, True,
              {"read": "core_int_01.read", "write": "core_int_01.configure"}),
            R("connector_configuration", "ConnectorConfiguration", "/api/v1/connector-configurations", "/api/v1/connector-configurations/{id}",
              ["integration_definition_id", "configuration_code", "configuration_version", "environment", "endpoint_reference", "credentials_reference", "configuration_parameters"], ["status"],
              [("integration_definition_id", "uuid"), ("environment", "string"), ("status", "string")], True, True,
              {"read": "core_int_01.read", "write": "core_int_01.configure"}),
            R("transformation_definition", "TransformationDefinition", "/api/v1/transformation-definitions", "/api/v1/transformation-definitions/{id}",
              ["integration_definition_id", "transformation_code", "transformation_version", "source_format", "target_format", "transformation_rules"], ["status"],
              [("integration_definition_id", "uuid"), ("status", "string"), ("source_format", "string"), ("target_format", "string")], True, True,
              {"read": "core_int_01.read", "write": "core_int_01.configure"}),
            R("integration_execution", "IntegrationExecution", "/api/v1/integration-executions", "/api/v1/integration-executions/{id}",
              ["integration_definition_id", "connector_configuration_id", "transformation_definition_id", "execution_reference", "requesting_service", "correlation_id"], [],
              [("execution_status", "string"), ("requesting_service", "string"), ("correlation_id", "uuid")], True, False,
              {"read": "core_int_01.read", "write": "core_int_01.execute"}),
            R("integration_error", "IntegrationError", "/api/v1/integration-executions/{id}/errors", "/api/v1/integration-errors/{id}", [], [],
              [("error_category", "string"), ("retryable", "boolean")], False, False, True, {"read": "core_int_01.read"}),
        ],
        "actions": [
            {"path": "/api/v1/integration-executions/{id}/retry", "name": "retryIntegrationExecution", "summary": "Reprogrammer une exécution selon la politique validée, sans seuil inventé", "scope": "core_int_01.execute", "request": "RetryAction", "response": "IntegrationExecution"},
            {"path": "/api/v1/integration-executions/{id}/cancellation", "name": "cancelIntegrationExecution", "summary": "Annuler une exécution non terminale sans la supprimer", "scope": "core_int_01.execute", "request": "CancellationAction", "response": "IntegrationExecution"},
        ],
    },
    {
        "code": "CORE-OBS-01", "title": "Audit Event API", "version": "1.0.0-proposal",
        "schema": "core_audit_event", "database": "AGRIKONNECT_DB_01", "component": "COMP-06",
        "description": "Ingestion et consultation append-only des traces, contextes et contrôles d'intégrité. Aucune route UPDATE/DELETE.",
        "scopes": {
            "core_obs_01.read": "Lire les traces selon habilitation et minimisation.",
            "core_obs_01.ingest": "Ajouter des traces et contextes.",
            "core_obs_01.integrity": "Déclencher et consulter les contrôles d'intégrité.",
        },
        "resources": [
            R("audit_record", "AuditRecord", "/api/v1/audit-records", "/api/v1/audit-records/{id}",
              ["audit_event_code", "event_version", "source_service_code", "source_system_code", "actor_type", "actor_reference", "action_code", "resource_type", "resource_reference", "result", "reason_code", "correlation_id", "causation_id", "event_data", "occurred_at"], [],
              [("source_service_code", "string"), ("action_code", "string"), ("resource_type", "string"), ("result", "string"), ("correlation_id", "uuid"), ("occurred_after", "date-time"), ("occurred_before", "date-time")], True, False,
              {"read": "core_obs_01.read", "write": "core_obs_01.ingest"}),
            R("audit_context", "AuditContext", "/api/v1/audit-records/{id}/contexts", "/api/v1/audit-contexts/{id}",
              ["context_type", "context_data", "context_reference"], [], [("context_type", "string")], True, False,
              {"read": "core_obs_01.read", "write": "core_obs_01.ingest"}),
            R("audit_integrity_check", "AuditIntegrityCheck", "/api/v1/audit-integrity-checks", "/api/v1/audit-integrity-checks/{id}",
              ["check_scope_type", "audit_record_id", "scope_reference", "check_type", "correlation_id"], [],
              [("check_status", "string"), ("check_scope_type", "string"), ("check_type", "string")], True, False,
              {"read": "core_obs_01.read", "write": "core_obs_01.integrity"}),
        ],
        "actions": [],
    },
]

SERVICE_BY_CODE = {s["code"]: s for s in SERVICES}
