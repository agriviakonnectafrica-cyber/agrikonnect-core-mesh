# -*- coding: utf-8 -*-
"""Génère l'enveloppe, les payloads, 45 schémas d'événements et exemples."""
from pathlib import Path
from collections import OrderedDict
import copy
import hashlib
import json
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from event_model import PAYLOADS, EVENTS

OUT = ROOT / "CORE-EVENT-CONTRACTS-001"
SCHEMAS = OUT / "schemas"
EVENT_SCHEMAS = SCHEMAS / "events"
EXAMPLES = OUT / "examples"
for d in (SCHEMAS, EVENT_SCHEMAS, EXAMPLES):
    d.mkdir(parents=True, exist_ok=True)
BASE_ID = "https://schemas.agrikonnect.invalid/core-mesh/events/v1"
PRODUCERS = ["CORE-EVT-01", "CORE-EVT-02", "CORE-PAY-01", "CORE-PAY-02", "CORE-MDM-01", "CORE-MDM-02", "CORE-INT-01", "CORE-OBS-01"]


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def envelope_schema():
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": BASE_ID + "/envelope.schema.json",
        "title": "AGRIKONNECT CORE-MESH — Enveloppe standard d'événement v1",
        "description": "PROPOSITION. Enveloppe commune ; payload ou payloadReference, jamais les deux. Aucun tenantId.",
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "eventId": {"type": "string", "format": "uuid", "pattern": r"^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", "description": "Identité UUIDv7 de l'occurrence."},
            "eventType": {"type": "string", "pattern": r"^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.v[1-9][0-9]*$", "description": "domain.entity.action.v1"},
            "eventVersion": {"type": "integer", "minimum": 1, "description": "Version majeure cohérente avec le suffixe eventType."},
            "schemaVersion": {"type": "string", "pattern": r"^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$", "description": "Version exacte du schéma dans le registre ; format SemVer proposé, RES-15."},
            "occurredAt": {"type": "string", "format": "date-time", "description": "Instant métier RFC 3339 en UTC."},
            "emittedAt": {"type": "string", "format": "date-time", "description": "Instant d'émission par le producteur, RFC 3339 en UTC."},
            "producerService": {"type": "string", "minLength": 1, "description": "Code du service producteur."},
            "producerInstance": {"type": "string", "minLength": 1, "description": "Instance facultative, sans donnée sensible."},
            "correlationId": {"type": "string", "format": "uuid"},
            "causationId": {"type": ["string", "null"], "format": "uuid"},
            "idempotencyKey": {"type": "string", "minLength": 1, "maxLength": 255, "description": "Clé de déduplication consommateur, stable en cas de rejeu."},
            "partitionKey": {"type": "string", "minLength": 1, "maxLength": 255, "description": "Clé d'ordre local et de partition ; aucun ordre global n'est revendiqué."},
            "dataClassification": {"type": "string", "enum": ["public", "interne", "confidentiel", "secret"]},
            "traceparent": {"type": "string", "pattern": r"^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$", "description": "Contexte W3C Trace Context facultatif."},
            "payload": {"type": "object", "additionalProperties": True, "description": "Payload inline minimisé ; présence mutuellement exclusive avec payloadReference."},
            "payloadReference": {"type": "string", "format": "uri-reference", "minLength": 1, "description": "Référence vers un stockage protégé ; mode à arbitrer RES-16."},
        },
        "required": ["eventId", "eventType", "eventVersion", "schemaVersion", "occurredAt", "emittedAt", "producerService", "correlationId", "idempotencyKey", "partitionKey", "dataClassification"],
        "oneOf": [
            {"required": ["payload"], "not": {"required": ["payloadReference"]}},
            {"required": ["payloadReference"], "not": {"required": ["payload"]}},
        ],
        "x-status": "PROPOSED",
        "x-compatibility": "BACKWARD",
        "x-tenant-id": False,
        "x-delivery": "at-least-once ; idempotence consommateur ; aucun exactly-once de bout en bout",
    }


def payloads_schema():
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": BASE_ID + "/payloads.schema.json",
        "title": "AGRIKONNECT CORE-MESH — Définitions de payloads",
        "description": "PROPOSITION. Les payloads excluent secrets, payloads bruts fournisseur et données d'audit libres.",
        "$defs": PAYLOADS,
        "x-status": "PROPOSED",
    }


def event_schema(event):
    event_type = event["eventType"]
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": BASE_ID + "/" + event_type + "/1.0.0",
        "title": event["title"],
        "description": event["description"] or (event["title"] + " — contrat proposé."),
        "allOf": [
            {"$ref": BASE_ID + "/envelope.schema.json"},
            {
                "type": "object",
                "properties": {
                    "eventType": {"const": event_type},
                    "eventVersion": {"const": 1},
                    "schemaVersion": {"const": "1.0.0"},
                },
                "required": ["eventType", "eventVersion", "schemaVersion"],
            },
            {
                "if": {"properties": {"payload": {"type": "object"}}, "required": ["payload"]},
                "then": {"properties": {"payload": {"$ref": BASE_ID + "/payloads.schema.json#/$defs/" + event["payloadDefinition"]}}},
            },
        ],
        "x-status": "PROPOSED",
        "x-compatibility": "BACKWARD",
        "x-producer": event["producer"],
        "x-consumers": event["consumers"],
        "x-partition-key": event["partitionKey"],
        "x-idempotency-key": event["idempotencyKey"],
        "x-data-classification": event["dataClassification"],
        "x-stream": event["stream"],
        "x-payload-definition": event["payloadDefinition"],
        "x-retry-thresholds": "TBD (RES-12)",
        "x-max-payload-size": "TBD (RES-16)",
    }


def catalog_schema():
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": BASE_ID + "/event-catalog.schema.json",
        "title": "Schéma du catalogue d'événements CORE-MESH",
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "reference": {"const": "CORE-EVENT-CONTRACTS-001"},
            "version": {"type": "string"},
            "status": {"const": "PROPOSED"},
            "compatibility": {"const": "BACKWARD"},
            "envelope": {"type": "string"},
            "payloads": {"type": "string"},
            "transport": {"type": "object", "additionalProperties": True},
            "events": {
                "type": "array", "minItems": 1,
                "items": {
                    "type": "object", "additionalProperties": False,
                    "properties": {
                        "eventType": {"type": "string", "pattern": r"^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.v[1-9][0-9]*$"},
                        "title": {"type": "string", "minLength": 1},
                        "description": {"type": "string"},
                        "producer": {"type": "string", "enum": PRODUCERS},
                        "consumers": {"type": "array", "items": {"type": "string", "enum": PRODUCERS}, "uniqueItems": True},
                        "partitionKey": {"type": "string", "minLength": 1},
                        "idempotencyKey": {"type": "string", "minLength": 1},
                        "dataClassification": {"type": "string", "enum": ["public", "interne", "confidentiel", "secret"]},
                        "payloadDefinition": {"type": "string", "enum": sorted(PAYLOADS)},
                        "schema": {"type": "string", "minLength": 1},
                        "example": {"type": "string", "minLength": 1},
                        "stream": {"type": "string", "pattern": r"^core-mesh\.[a-z0-9_.]+\.v1$"},
                        "compatibility": {"const": "BACKWARD"},
                        "status": {"const": "PROPOSED"},
                    },
                    "required": ["eventType", "title", "producer", "consumers", "partitionKey", "idempotencyKey", "dataClassification", "payloadDefinition", "schema", "example", "stream", "compatibility", "status"],
                },
            },
        },
        "required": ["reference", "version", "status", "compatibility", "envelope", "payloads", "transport", "events"],
    }


def uuid7(n):
    return f"018f0f2e-7c1a-7{n % 4096:03x}-8{(n * 7) % 4096:03x}-{n:012x}"


def example_value(schema, name="value", counter=None):
    counter = counter or [0]
    if "$ref" in schema:
        target = schema["$ref"].split("/")[-1]
        return example_value(PAYLOADS[target], target, counter)
    if "const" in schema:
        return schema["const"]
    if "enum" in schema:
        return schema["enum"][0]
    typ = schema.get("type")
    if isinstance(typ, list):
        non_null = [x for x in typ if x != "null"]
        return example_value({**schema, "type": non_null[0]}, name, counter)
    if typ == "object" or (typ is None and "properties" in schema):
        result = {}
        for prop in schema.get("required", []):
            result[prop] = example_value(schema.get("properties", {}).get(prop, {}), prop, counter)
        return result
    if "oneOf" in schema:
        return example_value(schema["oneOf"][0], name, counter)
    if "anyOf" in schema:
        return example_value(schema["anyOf"][0], name, counter)
    if typ == "array":
        return []
    if typ == "boolean":
        return True
    if typ == "integer":
        return 1
    if typ == "number":
        return 1.0
    pattern = schema.get("pattern", "")
    fmt = schema.get("format")
    if fmt == "uuid":
        counter[0] += 1
        return uuid7(counter[0])
    if fmt == "date-time":
        return "2026-12-08T12:00:00Z"
    if fmt == "date":
        return "2026-12-08"
    if fmt == "uri-reference":
        return "https://objects.agrikonnect.invalid/example/payload-001"
    if "currency" in name.lower() or pattern == r"^[A-Z]{3}$":
        return "XOF"
    if "amount" in name.lower() or "NUMERIC" in schema.get("description", ""):
        return "1250.0000"
    if "confidence" in name.lower():
        return "0.9500"
    if pattern:
        return "example-001"
    return "example-" + re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def evaluate_expression(expression, payload):
    values = []
    for token in [part.strip() for part in expression.split("+")]:
        if token.startswith("payload."):
            value = payload.get(token[len("payload."):])
        elif token == "eventVersion":
            value = 1
        elif token in payload:
            value = payload[token]
        else:
            value = token
        values.append(str(value))
    return ":".join(values)


def apply_status_examples(event, payload):
    et = event["eventType"]
    action = et.split(".")[-2]
    maps = {
        "operationStatus": {"requested": "REQUESTED", "succeeded": "SUCCEEDED", "failed": "FAILED", "unknown": "UNKNOWN", "reconciled": "RECONCILED"},
        "receiptStatus": {"received": "RECEIVED", "verified": "VERIFIED", "invalid_signature": "INVALID_SIGNATURE", "duplicate": "DUPLICATE", "rejected": "REJECTED"},
        "signatureValidationStatus": {"received": "PENDING", "verified": "VALID", "invalid_signature": "INVALID", "duplicate": "VALID", "rejected": "INVALID"},
        "processingStatus": {"processing_started": "PROCESSING", "processing_succeeded": "SUCCEEDED", "processing_retry_scheduled": "RETRY_SCHEDULED", "processing_failed": "FAILED"},
        "deliveryStatus": {"queued": "QUEUED", "started": "PROCESSING", "delivered": "DELIVERED", "retry_scheduled": "RETRY_SCHEDULED", "dead_lettered": "DEAD_LETTER", "cancelled": "CANCELLED"},
        "versionStatus": {"created": "DRAFT", "validated": "VALIDATED", "published": "PUBLISHED", "deprecated": "DEPRECATED", "retired": "RETIRED"},
        "mappingStatus": {"created": "PROPOSED", "updated": "PROPOSED", "validated": "ACTIVE", "rejected": "REJECTED", "deactivated": "INACTIVE", "reactivated": "ACTIVE", "conflict_detected": "CONFLICT", "resolved": "ACTIVE"},
        "validationStatus": {"validated": "VALIDATED", "rejected": "REJECTED"},
        "executionStatus": {"queued": "QUEUED", "started": "RUNNING", "succeeded": "SUCCEEDED", "partially_succeeded": "PARTIALLY_SUCCEEDED", "failed": "FAILED", "retry_scheduled": "RETRY_SCHEDULED", "cancelled": "CANCELLED"},
    }
    for field, values in maps.items():
        if field in payload and action in values:
            payload[field] = values[action]
    if "checkStatus" in payload:
        payload["checkStatus"] = "COMPLETED"
    if "referenceStatus" in payload:
        payload["referenceStatus"] = "PUBLISHED"
    if "schemaFormat" in payload:
        payload["schemaFormat"] = "JSON_SCHEMA"
    if "status" in payload:
        if action == "revoked":
            payload["status"] = "REVOKED"
        elif action in ("registered", "created"):
            payload["status"] = "ACTIVE"
    if action == "revoked" and "revokedAt" in PAYLOADS[event["payloadDefinition"]].get("properties", {}):
        payload["revokedAt"] = "2026-12-08T12:00:02Z"
    if action in ("retry_scheduled", "processing_retry_scheduled") and "nextRetryAt" in PAYLOADS[event["payloadDefinition"]].get("properties", {}):
        payload["nextRetryAt"] = "2026-12-08T12:05:00Z"
    if action == "updated" and "updatedAt" in PAYLOADS[event["payloadDefinition"]].get("properties", {}):
        payload["updatedAt"] = "2026-12-08T12:00:02Z"
    return payload


def event_example(event, index):
    counter = [index * 100]
    payload = example_value(PAYLOADS[event["payloadDefinition"]], event["payloadDefinition"], counter)
    if event["payloadDefinition"] == "WebhookEventReference":
        payload["internalOperationReference"] = "operation-example-001"
    if event["payloadDefinition"] == "AuditIntegrityCheck":
        payload["auditRecordId"] = uuid7(index * 100 + 90)
    payload = apply_status_examples(event, payload)
    return {
        "eventId": uuid7(index * 100 + 91),
        "eventType": event["eventType"],
        "eventVersion": 1,
        "schemaVersion": "1.0.0",
        "occurredAt": "2026-12-08T12:00:00Z",
        "emittedAt": "2026-12-08T12:00:01Z",
        "producerService": event["producer"],
        "producerInstance": "instance-example-01",
        "correlationId": uuid7(index * 100 + 92),
        "causationId": None,
        "idempotencyKey": evaluate_expression(event["idempotencyKey"], payload),
        "partitionKey": evaluate_expression(event["partitionKey"], payload),
        "dataClassification": event["dataClassification"],
        "payload": payload,
    }


def transport_document():
    return {
        "reference": "CORE-EVENT-TRANSPORT-001",
        "version": "1.0.0-proposal",
        "status": "PROPOSED",
        "broker": "Redis Streams — phase 1 (RES-01)",
        "deliveryGuarantee": "at-least-once",
        "exactlyOnceEndToEnd": False,
        "producerPattern": [
            "Écrire l'état métier et technical_outbox_event dans la même transaction locale.",
            "Le relayeur lit les lignes disponibles, publie dans Redis Streams, puis marque la publication.",
            "Un échec après publication mais avant marquage peut produire un doublon : le consommateur doit être idempotent.",
        ],
        "consumerPattern": [
            "Valider l'enveloppe et le schéma avant traitement.",
            "Dédupliquer par (consumerService, idempotencyKey) dans un magasin durable.",
            "Appliquer l'effet métier et enregistrer la déduplication dans la même transaction locale.",
            "Accuser réception seulement après persistance ; les paramètres de retry/DLQ restent TBD (RES-12).",
        ],
        "streamNaming": "core-mesh.<domain>.<entity>.v1",
        "consumerGroupNaming": "cg.<consumer-service>.<event-type>.v1",
        "deadLetterStreamNaming": "core-mesh.dlq.<domain>.v1 — rétention TBD (RES-12)",
        "partitionOrdering": "Ordre local par partitionKey ; aucun ordre global ni exactly-once.",
        "checkpoint": "Un checkpoint par source/nom/partition dans CORE-EVT-02 ; sémantique exacte à confirmer.",
        "payloadMode": "TBD — inline ou référence (RES-16) ; les exemples inline servent uniquement à la validation.",
        "limits": {"retryThresholds": "TBD (RES-12)", "maxPayloadBytes": "TBD (RES-16)", "retention": "TBD (RES-08/RES-12)"},
        "addendumDependencies": [
            "technical_outbox_event : ajouter schema_version, partition_key, data_classification et producer_instance si retenus.",
            "event_relay_job : ajouter event_type, partition_key, data_classification, causation_id et producer_instance si retenus.",
            "technical_inbox_receipt : proposition de magasin de déduplication consommateur, unicité (consumer_service, idempotency_key), à ajouter par addendum si approuvé.",
        ],
        "x-no-ddl-executed": True,
    }


def main():
    # Nettoie uniquement les artefacts générés par ce script afin d'éviter les contrats obsolètes.
    for directory, pattern in ((EVENT_SCHEMAS, "*.schema.json"), (EXAMPLES, "*.json")):
        for old in directory.glob(pattern):
            old.unlink()
    write_json(SCHEMAS / "envelope.schema.json", envelope_schema())
    write_json(SCHEMAS / "payloads.schema.json", payloads_schema())
    catalog_events = []
    for index, event in enumerate(EVENTS, 1):
        schema_path = EVENT_SCHEMAS / (event["eventType"] + ".schema.json")
        example_path = EXAMPLES / (event["eventType"] + ".json")
        write_json(schema_path, event_schema(event))
        write_json(example_path, event_example(event, index))
        item = {k: event[k] for k in ("eventType", "title", "description", "producer", "consumers", "partitionKey", "idempotencyKey", "dataClassification", "payloadDefinition", "stream", "compatibility", "status")}
        item["schema"] = "schemas/events/" + schema_path.name
        item["example"] = "examples/" + example_path.name
        catalog_events.append(item)
    catalog = OrderedDict([
        ("reference", "CORE-EVENT-CONTRACTS-001"),
        ("version", "1.0.0-proposal"),
        ("status", "PROPOSED"),
        ("compatibility", "BACKWARD"),
        ("envelope", "schemas/envelope.schema.json"),
        ("payloads", "schemas/payloads.schema.json"),
        ("transport", transport_document()),
        ("events", catalog_events),
    ])
    write_json(OUT / "event-catalog.json", catalog)
    write_json(SCHEMAS / "event-catalog.schema.json", catalog_schema())
    write_json(OUT / "transport-redis-streams.json", transport_document())
    print(json.dumps({"events": len(EVENTS), "payload_definitions": len(PAYLOADS), "schemas": len(EVENTS) + 3, "examples": len(EVENTS), "output": str(OUT)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
