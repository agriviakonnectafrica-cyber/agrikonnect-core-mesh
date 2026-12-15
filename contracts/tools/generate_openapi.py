# -*- coding: utf-8 -*-
"""Génère huit propositions OpenAPI 3.1 autonomes, sans code de production."""
from pathlib import Path
from collections import OrderedDict
import copy
import json
import re
import sys

import yaml

ROOT = Path(__file__).resolve().parents[1]
PHASE2 = ROOT.parent / "core-mesh-phase2"
sys.path.insert(0, str(PHASE2 / "tools"))
sys.path.insert(0, str(ROOT / "tools"))
from model import SCHEMAS
from api_model import SERVICES

OUT = ROOT / "CORE-API-CONTRACTS-001" / "openapi"
OUT.mkdir(parents=True, exist_ok=True)
SCHEMA_BY_KEY = {s["key"]: s for s in SCHEMAS}
TABLE_BY_KEY = {s["key"]: {t["name"]: t for t in s["tables"]} for s in SCHEMAS}

STATUS = "PROPOSED"
READ_ONLY = {
    "id", "created_at", "updated_at", "recorded_at", "queued_at", "started_at", "completed_at",
    "published_at", "delivered_at", "checked_at", "validated_at", "registered_at", "received_at",
    "verified_at", "available_at", "next_retry_at", "attempt_count", "integrity_hash",
    "configuration_snapshot", "transformation_rules_snapshot", "published_at",
}
WRITE_ONLY = {"configuration_parameters", "event_data", "context_data", "transformation_rules"}
EXCLUDED = {
    "event_payload", "configuration_snapshot", "transformation_rules_snapshot",
    "previous_state", "new_state", "previous_value", "new_value",
}


def camel(name):
    parts = name.split("_")
    return parts[0] + "".join(p[:1].upper() + p[1:] for p in parts[1:])


def ref(name):
    return {"$ref": "#/components/schemas/" + name}


def nullable(schema, is_nullable):
    if not is_nullable:
        return schema
    if "$ref" in schema:
        return {"oneOf": [schema, {"type": "null"}]}
    if "type" in schema and isinstance(schema["type"], str):
        out = dict(schema)
        out["type"] = [schema["type"], "null"]
        return out
    return {"oneOf": [schema, {"type": "null"}]}


def base_type(column, table_name):
    name, typ = column["name"], column["type"]
    if name == "id":
        return ref("UuidV7")
    if typ == "uuid":
        return ref("Uuid") if name in ("correlation_id", "causation_id") else ref("UuidV7")
    if typ == "timestamptz":
        return ref("Timestamp")
    if typ == "date":
        return {"type": "string", "format": "date"}
    if typ.startswith("numeric"):
        if name == "confidence_score":
            return {"type": "string", "pattern": r"^(0(\.[0-9]{1,4})?|1(\.0{1,4})?)$", "description": "Décimal sérialisé en chaîne ; proposition NUMERIC(5,4)."}
        return ref("DecimalAmount")
    if typ in ("integer", "bigint"):
        return {"type": "integer", "format": "int64" if typ == "bigint" else "int32"}
    if typ == "boolean":
        return {"type": "boolean"}
    if typ == "jsonb":
        return {"type": "object", "additionalProperties": True}
    if name.endswith("_hash"):
        return {"type": "string", "minLength": 1, "description": "Empreinte ou référence d'intégrité ; algorithme selon arbitrage."}
    if name.endswith("_reference") or name in ("credentials_reference", "endpoint_reference", "payload_reference", "scope_reference"):
        return {"type": "string", "minLength": 1}
    return {"type": "string"}


def response_schema_for(resource, schema_key):
    table = TABLE_BY_KEY[schema_key][resource["table"]]
    props = OrderedDict()
    required = []
    excluded = []
    for col in [{"name": "id", "type": "uuid", "required": True, "default": None, "note": ""}] + table["columns"]:
        name = col["name"]
        if name in EXCLUDED:
            excluded.append(camel(name))
            continue
        prop = base_type(col, table["name"])
        prop = nullable(prop, not col["required"])
        if name in READ_ONLY or name == "id":
            prop = dict(prop)
            prop["readOnly"] = True
        if name in WRITE_ONLY:
            prop = dict(prop)
            prop["writeOnly"] = True
            prop["x-data-minimisation"] = "PROPOSED — non retourné par défaut ; habilitation et justification requises."
        if name in ("status", "delivery_status", "operation_status", "receipt_status", "processing_status", "version_status", "mapping_status", "execution_status", "check_status", "validation_status", "reference_status", "attempt_status", "interaction_status"):
            prop = dict(prop)
            prop["x-status-catalog"] = "PENDING_APPROVAL"
        if col.get("note"):
            prop["description"] = col["note"]
        props[camel(name)] = prop
        if col["required"]:
            required.append(camel(name))
    schema = {
        "type": "object",
        "additionalProperties": False,
        "properties": props,
        "required": sorted(set(required)),
        "x-persistence": {"logicalDatabase": schema_key, "table": table["name"], "classification": table["classification"], "status": STATUS},
        "x-excluded-sensitive-fields": sorted(set(excluded)),
    }
    if resource["table"] == "payment_provider_operation":
        schema["dependentRequired"] = {"amount": ["currency"], "currency": ["amount"]}
        schema["x-idempotency-scope"] = "PROPOSED : providerId + requestingService + operationType + Idempotency-Key (PAY-01-D03)."
    return schema


def request_schema_for(resource, schema_key, update=False):
    table = TABLE_BY_KEY[schema_key][resource["table"]]
    fields = resource["update_fields"] if update else resource["create_fields"]
    columns = {c["name"]: c for c in table["columns"]}
    props = OrderedDict()
    required = []
    for field in fields:
        col = columns[field]
        prop = base_type(col, table["name"])
        prop = nullable(prop, update or not col["required"])
        if field in WRITE_ONLY:
            prop = dict(prop)
            prop["writeOnly"] = True
        if col.get("note"):
            prop["description"] = col["note"]
        props[camel(field)] = prop
        if not update and col["required"]:
            required.append(camel(field))
    schema = {
        "type": "object",
        "additionalProperties": False,
        "properties": props,
        "x-status": STATUS,
    }
    if required:
        schema["required"] = sorted(set(required))
    if update:
        schema["minProperties"] = 1
    if resource["table"] == "payment_provider_operation":
        schema["dependentRequired"] = {"amount": ["currency"], "currency": ["amount"]}
    if resource["table"] == "audit_integrity_check" and not update:
        schema["oneOf"] = [
            {"properties": {"checkScopeType": {"const": "RECORD"}}, "required": ["checkScopeType", "auditRecordId"]},
            {"properties": {"checkScopeType": {"const": "BATCH"}}, "required": ["checkScopeType", "scopeReference"]},
        ]
    return schema


def common_schemas():
    return {
        "UuidV7": {"type": "string", "format": "uuid", "pattern": r"^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", "description": "UUIDv7 canonique en minuscules."},
        "Uuid": {"type": "string", "format": "uuid", "description": "UUID de corrélation, sans contrainte de version."},
        "Timestamp": {"type": "string", "format": "date-time", "description": "Instant RFC 3339 ; stockage et échanges en UTC.", "examples": ["2026-12-08T12:00:00Z"]},
        "DecimalAmount": {"type": "string", "pattern": r"^(0|[1-9][0-9]{0,14})(\.[0-9]{1,4})?$", "description": "Montant non négatif sérialisé en chaîne, NUMERIC(19,4) PROPOSED ; RES-17 à arbitrer.", "examples": ["1250.0000"]},
        "Money": {"type": "object", "additionalProperties": False, "properties": {"amount": ref("DecimalAmount"), "currency": {"type": "string", "pattern": r"^[A-Z]{3}$"}}, "required": ["amount", "currency"]},
        "ErrorDetail": {"type": "object", "additionalProperties": False, "properties": {"field": {"type": ["string", "null"]}, "code": {"type": "string"}, "message": {"type": "string"}, "rejectedValue": {"description": "Valeur non sensible uniquement ; ne jamais retourner un secret."}}, "required": ["code", "message"]},
        "Error": {
            "type": "object", "additionalProperties": False,
            "properties": {
                "code": {"type": "string", "description": "Code stable, lisible par machine.", "examples": ["VALIDATION_FAILED"]},
                "message": {"type": "string", "description": "Message exploitable, sans secret ni payload sensible."},
                "correlationId": ref("Uuid"),
                "timestamp": ref("Timestamp"),
                "retryable": {"type": "boolean"},
                "traceId": {"type": ["string", "null"]},
                "spanId": {"type": ["string", "null"]},
                "details": {"type": "array", "items": ref("ErrorDetail")},
            },
            "required": ["code", "message", "correlationId", "timestamp", "retryable"],
            "x-decision": "D08",
        },
        "PageInfo": {"type": "object", "additionalProperties": False, "properties": {"nextCursor": {"type": ["string", "null"]}, "hasMore": {"type": "boolean"}}, "required": ["nextCursor", "hasMore"]},
        "LifecycleAction": {"type": "object", "additionalProperties": False, "properties": {"reason": {"type": ["string", "null"]}, "expectedCurrentStatus": {"type": ["string", "null"]}}, "required": ["reason"]},
        "RevocationAction": {"type": "object", "additionalProperties": False, "properties": {"reason": {"type": "string", "minLength": 1}, "effectiveAt": {"oneOf": [ref("Timestamp"), {"type": "null"}]}}, "required": ["reason"]},
        "RetryAction": {"type": "object", "additionalProperties": False, "properties": {"reason": {"type": "string", "minLength": 1}, "notBefore": {"oneOf": [ref("Timestamp"), {"type": "null"}]}}, "required": ["reason"], "x-thresholds": "RES-12 TBD"},
        "CancellationAction": {"type": "object", "additionalProperties": False, "properties": {"reason": {"type": "string", "minLength": 1}}, "required": ["reason"]},
        "ReconciliationAction": {
            "type": "object", "additionalProperties": False,
            "properties": {
                "outcome": {"type": "string", "enum": ["MATCHED", "NOT_FOUND", "STILL_UNKNOWN"]},
                "externalOperationReference": {"type": ["string", "null"]},
                "evidenceReference": {"type": ["string", "null"]},
                "note": {"type": ["string", "null"]},
            },
            "required": ["outcome", "note"],
        },
        "ReprocessingAction": {"type": "object", "additionalProperties": False, "properties": {"reason": {"type": "string", "minLength": 1}}, "required": ["reason"], "x-preservation": "Le reçu initial reste inchangé ; chaque tentative est historisée."},
        "PublicationRetryAction": {"type": "object", "additionalProperties": False, "properties": {"reason": {"type": "string", "minLength": 1}}, "required": ["reason"]},
        "ReferenceVersionTransition": {
            "type": "object", "additionalProperties": False,
            "properties": {"targetStatus": {"type": "string", "enum": ["VALIDATED", "PUBLISHED", "DEPRECATED", "RETIRED"]}, "reason": {"type": ["string", "null"]}, "expectedCurrentStatus": {"type": ["string", "null"]}},
            "required": ["targetStatus"],
        },
        "MappingResolutionAction": {
            "type": "object", "additionalProperties": False,
            "properties": {
                "resolution": {"type": "string", "enum": ["CONFIRMED", "REJECTED", "CONFLICT_RESOLVED"]},
                "targetIdentifier": {"type": ["string", "null"]},
                "justification": {"type": "string", "minLength": 1},
                "evidenceReference": {"type": ["string", "null"]},
            },
            "required": ["resolution", "justification"],
            "x-no-automatic-merge": True,
        },
        "WebhookPayload": {"type": "object", "additionalProperties": True, "description": "Payload fournisseur reçu puis persisté en stockage protégé ; taille et contrat fournisseur TBD (RES-16/RES-18)."},
        "AcceptedResponse": {"type": "object", "additionalProperties": False, "properties": {"status": {"type": "string"}, "correlationId": ref("Uuid"), "resource": {"type": "object", "additionalProperties": True}}, "required": ["status", "correlationId"]},
    }


def common_parameters():
    return {
        "ResourceId": {"name": "id", "in": "path", "required": True, "description": "UUIDv7 de la ressource ciblée ou de la ressource parente selon le chemin.", "schema": ref("UuidV7")},
        "Cursor": {"name": "cursor", "in": "query", "required": False, "description": "Curseur opaque retourné par la page précédente.", "schema": {"type": "string", "minLength": 1}},
        "Limit": {"name": "limit", "in": "query", "required": False, "description": "Nombre maximal demandé. La borne effective du serveur reste configurable et TBD (RES-10).", "schema": {"type": "integer", "minimum": 1}},
        "CorrelationHeader": {"name": "X-Correlation-Id", "in": "header", "required": False, "description": "Corrélation de bout en bout ; générée par le serveur si absente.", "schema": ref("Uuid")},
        "CausationHeader": {"name": "X-Causation-Id", "in": "header", "required": False, "schema": ref("Uuid")},
        "IdempotencyHeader": {"name": "Idempotency-Key", "in": "header", "required": True, "description": "Clé opaque de répétition sûre. Même clé + même contenu = même résultat ; même clé + contenu différent = 409.", "schema": {"type": "string", "minLength": 1, "maxLength": 255}},
        "IfMatch": {"name": "If-Match", "in": "header", "required": True, "description": "ETag de la représentation lue, pour éviter les mises à jour concurrentes perdues.", "schema": {"type": "string", "minLength": 1}},
        "ProviderCode": {"name": "providerCode", "in": "path", "required": True, "schema": {"type": "string", "minLength": 1}},
        "ProviderEnvironment": {"name": "environment", "in": "path", "required": True, "schema": {"type": "string", "minLength": 1}},
        "ProviderNotificationId": {"name": "X-Provider-Notification-Id", "in": "header", "required": False, "description": "Identifiant externe facultatif selon le fournisseur ; clé de déduplication privilégiée.", "schema": {"type": "string", "minLength": 1}},
    }


def common_headers():
    return {
        "X-Correlation-Id": {"description": "Corrélation de la réponse.", "schema": ref("Uuid")},
        "ETag": {"description": "Version de représentation pour contrôle de concurrence.", "schema": {"type": "string"}},
        "Idempotency-Replayed": {"description": "true si la réponse persistée est rejouée.", "schema": {"type": "boolean"}},
        "Retry-After": {"description": "Délai ou date de nouvelle tentative ; valeur déterminée par la politique RES-12.", "schema": {"type": "string"}},
    }


def error_response(description):
    return {"description": description, "content": {"application/json": {"schema": ref("Error")}}}


def common_responses():
    return {
        "BadRequest": error_response("Requête invalide."),
        "Unauthorized": error_response("Authentification ou signature invalide."),
        "Forbidden": error_response("Scope ou habilitation insuffisant."),
        "NotFound": error_response("Ressource introuvable."),
        "Conflict": error_response("Conflit d'état, d'unicité ou de réutilisation d'Idempotency-Key."),
        "PreconditionFailed": error_response("ETag ou précondition d'état non satisfaite."),
        "UnprocessableEntity": error_response("Validation métier ou contrat non satisfait."),
        "TooManyRequests": error_response("Limite de débit atteinte ; politique RES-10/RES-12 à configurer."),
        "InternalError": error_response("Erreur interne sans fuite d'information sensible."),
        "ServiceUnavailable": error_response("Dépendance indisponible ; répétition seulement si sûre."),
    }


def path_parameters(path):
    params = []
    if "{id}" in path:
        params.append({"$ref": "#/components/parameters/ResourceId"})
    if "{providerCode}" in path:
        params.append({"$ref": "#/components/parameters/ProviderCode"})
    if "{environment}" in path:
        params.append({"$ref": "#/components/parameters/ProviderEnvironment"})
    return params


def filter_parameter(name, typ):
    schema = ref("Uuid") if typ == "uuid" else {"type": typ}
    if typ == "date-time":
        schema = ref("Timestamp")
    return {"name": camel(name), "in": "query", "required": False, "schema": schema, "description": f"Filtre proposé sur `{camel(name)}`."}


def base_operation(operation_id, summary, tag, scopes, path, write=False, update=False):
    op = {
        "operationId": operation_id,
        "summary": summary,
        "tags": [tag],
        "security": [{"oauth2": scopes}],
        "parameters": path_parameters(path) + [{"$ref": "#/components/parameters/CorrelationHeader"}],
        "responses": {},
        "x-status": STATUS,
    }
    if write:
        op["parameters"].append({"$ref": "#/components/parameters/CausationHeader"})
        op["parameters"].append({"$ref": "#/components/parameters/IdempotencyHeader"})
    if update:
        op["parameters"].append({"$ref": "#/components/parameters/IfMatch"})
    return op


def add_standard_errors(op, write=False, update=False, not_found=True):
    op["responses"].update({
        "400": {"$ref": "#/components/responses/BadRequest"},
        "401": {"$ref": "#/components/responses/Unauthorized"},
        "403": {"$ref": "#/components/responses/Forbidden"},
        "429": {"$ref": "#/components/responses/TooManyRequests"},
        "500": {"$ref": "#/components/responses/InternalError"},
        "503": {"$ref": "#/components/responses/ServiceUnavailable"},
    })
    if not_found:
        op["responses"]["404"] = {"$ref": "#/components/responses/NotFound"}
    if write:
        op["responses"]["409"] = {"$ref": "#/components/responses/Conflict"}
        op["responses"]["422"] = {"$ref": "#/components/responses/UnprocessableEntity"}
    if update:
        op["responses"]["412"] = {"$ref": "#/components/responses/PreconditionFailed"}


def success_response(description, schema_name, code="200", list_response=False):
    headers = {"X-Correlation-Id": {"$ref": "#/components/headers/X-Correlation-Id"}}
    if code in ("200", "201"):
        headers["Idempotency-Replayed"] = {"$ref": "#/components/headers/Idempotency-Replayed"}
    return {code: {"description": description, "headers": headers, "content": {"application/json": {"schema": ref(schema_name)}}}}


def list_schema_name(resource_name):
    return resource_name + "List"


def create_schema_name(resource_name, update=False):
    return resource_name + ("Update" if update else "Create")


def add_crud_operations(spec, service, resource):
    tag = resource["name"]
    read_scope = resource["scopes"]["read"]
    write_scope = resource["scopes"].get("write")
    collection, item = resource["collection"], resource["item"]
    if resource["create"] or True:
        if collection not in spec["paths"]:
            spec["paths"][collection] = {}
        if resource["get"]:
            op = base_operation("list" + resource["name"], "Lister " + resource["name"], tag, [read_scope], collection)
            op["parameters"] += [{"$ref": "#/components/parameters/Cursor"}, {"$ref": "#/components/parameters/Limit"}]
            op["parameters"] += [filter_parameter(n, t) for n, t in resource["filters"]]
            op["responses"].update(success_response("Page de résultats.", list_schema_name(resource["name"])))
            add_standard_errors(op, not_found=False)
            spec["paths"][collection]["get"] = op
        if resource["create"]:
            op = base_operation("create" + resource["name"], "Créer " + resource["name"], tag, [write_scope], collection, write=True)
            op["requestBody"] = {"required": True, "content": {"application/json": {"schema": ref(create_schema_name(resource["name"]))}}}
            op["responses"].update(success_response("Ressource créée ou réponse idempotente rejouée.", resource["name"], "201"))
            add_standard_errors(op, write=True, not_found=False)
            op["x-idempotency-policy"] = "Idempotency-Key obligatoire ; unicité métier et/ou magasin de déduplication durable à confirmer avant GATE-E."
            spec["paths"][collection]["post"] = op
    if resource["get"] or resource["update"]:
        if item not in spec["paths"]:
            spec["paths"][item] = {}
        if resource["get"]:
            op = base_operation("get" + resource["name"], "Lire " + resource["name"], tag, [read_scope], item)
            op["responses"].update(success_response("Ressource trouvée.", resource["name"]))
            op["responses"]["200"]["headers"]["ETag"] = {"$ref": "#/components/headers/ETag"}
            add_standard_errors(op)
            spec["paths"][item]["get"] = op
        if resource["update"]:
            op = base_operation("update" + resource["name"], "Modifier " + resource["name"], tag, [write_scope], item, write=True, update=True)
            op["requestBody"] = {"required": True, "content": {"application/json": {"schema": ref(create_schema_name(resource["name"], update=True))}}}
            op["responses"].update(success_response("Ressource mise à jour.", resource["name"]))
            op["responses"]["200"]["headers"]["ETag"] = {"$ref": "#/components/headers/ETag"}
            add_standard_errors(op, write=True, update=True)
            spec["paths"][item]["patch"] = op


def add_action(spec, service, action):
    path = action["path"]
    spec["paths"].setdefault(path, {})
    resource_name = action["response"]
    op = base_operation(action["name"], action["summary"], resource_name, [action["scope"]], path, write=True)
    op["requestBody"] = {"required": True, "content": {"application/json": {"schema": ref(action["request"])}}}
    code = "202" if any(x in action["name"].lower() for x in ("retry", "reprocess")) else "200"
    op["responses"].update(success_response("Action acceptée ou exécutée selon son état.", resource_name, code))
    add_standard_errors(op, write=True)
    if action["name"] == "transitionReferenceVersion":
        op["x-authorization-by-target"] = action["scopes_by_target"]
    op["x-idempotency-policy"] = "Action idempotente par Idempotency-Key et état courant ; persistance de la clé à confirmer si aucune unicité métier ne la couvre."
    spec["paths"][path]["post"] = op


def add_webhook_ingest(spec, service):
    path = "/api/v1/payment-webhooks/{providerCode}/{environment}"
    spec["paths"][path] = {}
    op = {
        "operationId": "receivePaymentWebhook",
        "summary": "Recevoir et persister une notification fournisseur avant traitement",
        "tags": ["PaymentWebhookReceipt"],
        "security": [{"providerSignature": []}],
        "parameters": path_parameters(path) + [
            {"$ref": "#/components/parameters/ProviderNotificationId"},
            {"$ref": "#/components/parameters/CorrelationHeader"},
        ],
        "requestBody": {"required": True, "content": {"application/json": {"schema": ref("WebhookPayload")}}},
        "responses": {},
        "x-status": STATUS,
        "x-dedup-scope": "providerCode + environment + X-Provider-Notification-Id si présent ; stratégie de secours non tranchée (PAY-02-D03).",
        "x-payload-persistence": "Le corps brut n'est pas stocké dans PostgreSQL ; une référence protégée est conservée. Taille maximale TBD (RES-16).",
    }
    op["responses"].update(success_response("Notification nouvellement persistée avant traitement.", "PaymentWebhookReceipt", "202"))
    op["responses"].update(success_response("Notification déjà connue ; reçu existant retourné sans double traitement.", "PaymentWebhookReceipt", "200"))
    add_standard_errors(op, write=True, not_found=False)
    spec["paths"][path]["post"] = op


def build_spec(service):
    schema_key = service["schema"]
    schema = {
        "openapi": "3.1.0",
        "jsonSchemaDialect": "https://json-schema.org/draft/2020-12/schema",
        "info": {
            "title": f"AGRIKONNECT CORE-MESH — {service['code']} {service['title']}",
            "version": service["version"],
            "description": service["description"] + "\n\nStatut PROPOSED : aucun endpoint n'est implémenté ou déployé.",
            "x-status": STATUS,
            "x-gate": "GATE-E PENDING_APPROVAL",
            "x-service-code": service["code"],
            "x-component": service["component"],
            "x-logical-database": schema_key,
            "x-physical-database": service["database"],
            "x-mono-tenant": True,
            "x-tenant-id": False,
            "x-audit-record-pk": "id" if service["code"] == "CORE-OBS-01" else "N/A",
            "x-deprecation-policy": "Toute dépréciation est annoncée, datée et historisée ; aucune suppression silencieuse. Les en-têtes Deprecation/Sunset seront ajoutés lors d'une dépréciation effective.",
            "x-idempotency-conventions": "Idempotency-Key sur POST/PATCH/actions ; unicité métier ou stockage durable de déduplication à confirmer avant GATE-E.",
            "x-sensitive-data-policy": "Aucun secret, mot de passe, token, clé privée ou credential en clair. Les champs sensibles sont exclus ou writeOnly/minimisés.",
        },
        "servers": [{"url": "/", "description": "Serveur relatif ; origine et routage APISIX à configurer sans exposer directement les services internes."}],
        "security": [{"oauth2": []}],
        "tags": [],
        "paths": {},
        "components": {
            "securitySchemes": {
                "oauth2": {
                    "type": "oauth2",
                    "description": "OAuth 2.0 Client Credentials / JWT court. URL Keycloak non opérationnelle, à remplacer après configuration (RES-03).",
                    "flows": {"clientCredentials": {"tokenUrl": "https://keycloak.agrikonnect.invalid/realms/agrikonnect/protocol/openid-connect/token", "scopes": service["scopes"]}},
                },
                "oidc": {"type": "openIdConnect", "description": "Découverte OIDC proposée ; URL non opérationnelle.", "openIdConnectUrl": "https://keycloak.agrikonnect.invalid/realms/agrikonnect/.well-known/openid-configuration"},
                "mutualTLS": {"type": "mutualTLS", "description": "mTLS lorsque pertinent, supporté et confirmé (D05/D20)."},
            },
            "schemas": common_schemas(),
            "parameters": common_parameters(),
            "headers": common_headers(),
            "responses": common_responses(),
        },
        "x-contract-limits": [
            "Aucune implémentation, aucun déploiement et aucune migration.",
            "Pagination : borne effective TBD (RES-10).",
            "Idempotence durable : couverture par unicité métier ou complément technique à confirmer avant GATE-E.",
            "Les catalogues de statuts restent PROPOSED/PENDING_APPROVAL.",
        ],
    }
    if service.get("public_ingest"):
        schema["components"]["securitySchemes"]["providerSignature"] = {
            "type": "apiKey", "in": "header", "name": "X-Provider-Signature",
            "description": "Signature fournisseur ; en-tête et algorithme exacts à lier au contrat de chaque fournisseur (RES-18).",
        }
    for resource in service["resources"]:
        schema["tags"].append({"name": resource["name"], "description": f"Ressource {resource['name']} — {schema_key}.{resource['table']}"})
        schema["components"]["schemas"][resource["name"]] = response_schema_for(resource, schema_key)
        schema["components"]["schemas"][list_schema_name(resource["name"])] = {
            "type": "object", "additionalProperties": False,
            "properties": {"items": {"type": "array", "items": ref(resource["name"])}, "page": ref("PageInfo")},
            "required": ["items", "page"],
        }
        if resource["create"]:
            schema["components"]["schemas"][create_schema_name(resource["name"])] = request_schema_for(resource, schema_key)
        if resource["update"]:
            schema["components"]["schemas"][create_schema_name(resource["name"], update=True)] = request_schema_for(resource, schema_key, update=True)
        add_crud_operations(schema, service, resource)
    for action in service["actions"]:
        add_action(schema, service, action)
    if service.get("public_ingest"):
        add_webhook_ingest(schema, service)
    # Tri déterministe des chemins sans changer l'ordre des opérations.
    schema["paths"] = OrderedDict(sorted(schema["paths"].items()))
    return schema


def main():
    index = []
    for service in SERVICES:
        spec = build_spec(service)
        path = OUT / (service["code"].lower() + ".openapi.yaml")
        path.write_text(yaml.safe_dump(json.loads(json.dumps(spec)), sort_keys=False, allow_unicode=True, width=120), encoding="utf-8")
        index.append({"service": service["code"], "file": str(path.relative_to(ROOT)), "paths": len(spec["paths"]), "operations": sum(len([m for m in methods if m in ("get", "post", "patch", "put", "delete")]) for methods in spec["paths"].values()), "schemas": len(spec["components"]["schemas"]), "status": STATUS})
    (ROOT / "CORE-API-CONTRACTS-001" / "api-index.json").write_text(json.dumps({"reference": "CORE-API-CONTRACTS-001", "version": "1.0.0-proposal", "status": STATUS, "specifications": index}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"specifications": len(index), "paths": sum(x["paths"] for x in index), "operations": sum(x["operations"] for x in index), "output": str(OUT)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
