# -*- coding: utf-8 -*-
"""Validation automatique des contrats JSON Schema, exemples et tests négatifs."""
from collections import Counter
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
import hashlib
import importlib.metadata
import json
import re
import sys

from jsonschema import Draft202012Validator, FormatChecker
from referencing import Registry, Resource

ROOT = Path(__file__).resolve().parents[1]
EVENT_DIR = ROOT / "CORE-EVENT-CONTRACTS-001"
EVIDENCE = ROOT / "evidence"
TESTS = EVENT_DIR / "tests"
EVIDENCE.mkdir(exist_ok=True)
TESTS.mkdir(exist_ok=True)

EVENT_RE = re.compile(r"^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.v[1-9][0-9]*$")
SERVICES = {"CORE-EVT-01", "CORE-EVT-02", "CORE-PAY-01", "CORE-PAY-02", "CORE-MDM-01", "CORE-MDM-02", "CORE-INT-01", "CORE-OBS-01"}
EXPECTED_COUNTS = {"CORE-EVT-01": 10, "CORE-EVT-02": 7, "CORE-PAY-01": 6, "CORE-PAY-02": 10, "CORE-MDM-01": 7, "CORE-MDM-02": 8, "CORE-INT-01": 8, "CORE-OBS-01": 2}
checks = []


def check(cid, label, condition, details=""):
    checks.append({"id": cid, "controle": label, "resultat": "PASS" if condition else "FAIL", "details": str(details)})


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def walk(obj):
    if isinstance(obj, dict):
        yield obj
        for value in obj.values():
            yield from walk(value)
    elif isinstance(obj, list):
        for value in obj:
            yield from walk(value)


catalog = load(EVENT_DIR / "event-catalog.json")
catalog_schema = load(EVENT_DIR / "schemas/event-catalog.schema.json")
envelope = load(EVENT_DIR / "schemas/envelope.schema.json")
payloads = load(EVENT_DIR / "schemas/payloads.schema.json")
transport = load(EVENT_DIR / "transport-redis-streams.json")
baseline = load(EVENT_DIR / "compatibility-baseline.json")

schema_paths = sorted((EVENT_DIR / "schemas").rglob("*.schema.json"))
example_paths = sorted((EVENT_DIR / "examples").glob("*.json"))
events = catalog["events"]
by_type = {e["eventType"]: e for e in events}
registry = Registry()
ids = []
meta_failures = []
for path in schema_paths:
    schema = load(path)
    ids.append(schema.get("$id"))
    try:
        Draft202012Validator.check_schema(schema)
        registry = registry.with_resource(schema["$id"], Resource.from_contents(schema))
    except Exception as exc:
        meta_failures.append({"file": str(path), "error": f"{type(exc).__name__}: {exc}"})

check("EVT-STR-001", "58 événements canoniques", len(events) == 58, len(events))
check("EVT-STR-002", "58 types d'événements uniques", len(by_type) == len(events), len(by_type))
check("EVT-STR-003", "61 schémas JSON Schema (enveloppe, payloads, catalogue et 58 événements)", len(schema_paths) == 61, len(schema_paths))
check("EVT-STR-004", "58 exemples valides candidats", len(example_paths) == 58, len(example_paths))
check("EVT-STR-005", "25 définitions de payloads canoniques", len(payloads.get("$defs", {})) == 25, len(payloads.get("$defs", {})))
check("EVT-META-001", "Tous les schémas respectent JSON Schema 2020-12", not meta_failures, meta_failures)
check("EVT-META-002", "$id uniques", len(ids) == len(set(ids)), [x for x, c in Counter(ids).items() if c > 1])
check("EVT-NAME-001", "Nommage domain.entity.action.vN", all(EVENT_RE.match(e["eventType"]) for e in events), [e["eventType"] for e in events if not EVENT_RE.match(e["eventType"])])
check("EVT-PROD-001", "Producteurs limités aux huit services", set(e["producer"] for e in events) <= SERVICES, sorted(set(e["producer"] for e in events)))
check("EVT-PROD-002", "Couverture des événements par producteur", Counter(e["producer"] for e in events) == Counter(EXPECTED_COUNTS), dict(Counter(e["producer"] for e in events)))
check("EVT-CONS-001", "Consommateurs connus et distincts du producteur", all(set(e["consumers"]) <= SERVICES and e["producer"] not in e["consumers"] and len(e["consumers"]) == len(set(e["consumers"])) for e in events), [(e["eventType"], e["consumers"]) for e in events if e["producer"] in e["consumers"]])
check("EVT-COMPAT-001", "Compatibilité BACKWARD déclarée", all(e["compatibility"] == "BACKWARD" for e in events) and catalog["compatibility"] == "BACKWARD", catalog["compatibility"])
check("EVT-STATUS-001", "Tous les contrats restent PROPOSED", all(e["status"] == "PROPOSED" for e in events) and catalog["status"] == "PROPOSED", catalog["status"])

try:
    catalog_errors = sorted(Draft202012Validator(catalog_schema, format_checker=FormatChecker()).iter_errors(catalog), key=lambda e: list(e.path))
except Exception as exc:
    catalog_errors = [exc]
check("EVT-CATALOG-001", "Catalogue valide selon son JSON Schema", not catalog_errors, [getattr(e, "message", str(e)) for e in catalog_errors[:5]])

# Référentiel des propriétés utilisables dans les expressions de partition et d'idempotence.
envelope_props = set(envelope["properties"])
payload_props = {name: set(defn.get("properties", {})) for name, defn in payloads["$defs"].items()}
all_payload_props = set().union(*payload_props.values())


def expression_fields(expression):
    return [part.strip() for part in expression.split("+")]


def field_known(token, event):
    if token.startswith("payload."):
        return token[len("payload."):] in payload_props[event["payloadDefinition"]]
    if token in envelope_props:
        return True
    if token in payload_props[event["payloadDefinition"]]:
        return True
    # Constantes symboliques des formules, jamais des valeurs chiffrées.
    return bool(re.match(r"^[A-Z][A-Z0-9_]*$", token))


def evaluate_expression(expression, payload):
    values = []
    for token in expression_fields(expression):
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


schema_validation = []
for event in events:
    et = event["eventType"]
    schema_path = EVENT_DIR / "schemas/events" / (et + ".schema.json")
    example_path = EVENT_DIR / "examples" / (et + ".json")
    check(f"EVT-FILE-SCHEMA-{et}", f"{et} : schéma présent", schema_path.is_file(), schema_path)
    check(f"EVT-FILE-EXAMPLE-{et}", f"{et} : exemple présent", example_path.is_file(), example_path)
    if not schema_path.is_file() or not example_path.is_file():
        continue
    schema = load(schema_path)
    example = load(example_path)
    check(f"EVT-FILE-NAME-{et}", f"{et} : nom de fichier canonique", schema_path.name == et + ".schema.json", schema_path.name)
    check(f"EVT-LINK-SCHEMA-{et}", f"{et} : lien catalogue/schéma exact", event["schema"] == "schemas/events/" + schema_path.name, event["schema"])
    check(f"EVT-LINK-EXAMPLE-{et}", f"{et} : lien catalogue/exemple exact", event["example"] == "examples/" + example_path.name, event["example"])
    check(f"EVT-XMETA-{et}", f"{et} : métadonnées de schéma cohérentes", schema.get("x-producer") == event["producer"] and schema.get("x-consumers") == event["consumers"] and schema.get("x-partition-key") == event["partitionKey"] and schema.get("x-idempotency-key") == event["idempotencyKey"] and schema.get("x-data-classification") == event["dataClassification"] and schema.get("x-payload-definition") == event["payloadDefinition"] and schema.get("x-stream") == event["stream"], schema.get("$id"))
    check(f"EVT-PART-{et}", f"{et} : clé de partition renseignée et résoluble", bool(event["partitionKey"]) and all(field_known(t, event) for t in expression_fields(event["partitionKey"])), event["partitionKey"])
    check(f"EVT-IDEM-{et}", f"{et} : clé d'idempotence renseignée et résoluble", bool(event["idempotencyKey"]) and all(field_known(t, event) for t in expression_fields(event["idempotencyKey"])), event["idempotencyKey"])
    check(f"EVT-STREAM-{et}", f"{et} : nom de stream conforme", re.match(r"^core-mesh\.[a-z0-9_.]+\.v1$", event["stream"]) is not None, event["stream"])
    check(f"EVT-CLASS-{et}", f"{et} : classification à quatre niveaux", event["dataClassification"] in {"public", "interne", "confidentiel", "secret"}, event["dataClassification"])
    check(f"EVT-PAYLOAD-DEF-{et}", f"{et} : payload défini", event["payloadDefinition"] in payloads["$defs"], event["payloadDefinition"])
    check(f"EVT-NO-TENANT-{et}", f"{et} : aucun tenantId/tenant_id", not any({"tenantId", "tenant_id"} & set(obj.keys()) for obj in walk(schema)), "schema")
    check(f"EVT-NO-TENANT-EX-{et}", f"{et} : exemple sans tenantId/tenant_id", not any({"tenantId", "tenant_id"} & set(obj.keys()) for obj in walk(example)), "example")
    forbidden_secret_names = {"password", "secret", "token", "privateKey", "credentialValue", "clientSecret", "rawPayload", "eventPayload"}
    found_secrets = set()
    for obj in walk(schema):
        found_secrets.update(forbidden_secret_names & set(obj.keys()))
    check(f"EVT-SECRET-{et}", f"{et} : aucun secret ou payload brut exposé", not found_secrets, sorted(found_secrets))

    validator = Draft202012Validator(schema, registry=registry, format_checker=FormatChecker())
    errors = sorted(validator.iter_errors(example), key=lambda e: list(e.path))
    schema_validation.append({"eventType": et, "schema": str(schema_path.relative_to(ROOT)), "example": str(example_path.relative_to(ROOT)), "result": "PASS" if not errors else "FAIL", "errors": [e.message for e in errors[:5]]})
    check(f"EVT-VALID-{et}", f"{et} : exemple valide", not errors, [e.message for e in errors[:3]])
    check(f"EVT-VERSION-{et}", f"{et} : événement et schéma en version majeure 1", example.get("eventVersion") == 1 and example.get("schemaVersion") == "1.0.0" and et.endswith(".v1"), {"eventVersion": example.get("eventVersion"), "schemaVersion": example.get("schemaVersion")})
    check(f"EVT-CLASS-EX-{et}", f"{et} : classification exemple cohérente", example.get("dataClassification") == event["dataClassification"], example.get("dataClassification"))
    check(f"EVT-PART-EX-{et}", f"{et} : partitionKey exemple cohérente avec la règle", example.get("partitionKey") == evaluate_expression(event["partitionKey"], example.get("payload", {})), example.get("partitionKey"))
    check(f"EVT-IDEM-EX-{et}", f"{et} : idempotencyKey exemple cohérente avec la règle", example.get("idempotencyKey") == evaluate_expression(event["idempotencyKey"], example.get("payload", {})), example.get("idempotencyKey"))

# Enveloppe seule avec payloadReference : valide sans dupliquer le payload.
reference_example = {
    "eventId": "018f0f2e-7c1a-7001-8001-000000000001",
    "eventType": "payment.operation.requested.v1",
    "eventVersion": 1,
    "schemaVersion": "1.0.0",
    "occurredAt": "2026-12-08T12:00:00Z",
    "emittedAt": "2026-12-08T12:00:01Z",
    "producerService": "CORE-PAY-01",
    "correlationId": "018f0f2e-7c1a-7002-8002-000000000002",
    "causationId": None,
    "idempotencyKey": "reference-example-001",
    "partitionKey": "operation-example-001",
    "dataClassification": "confidentiel",
    "payloadReference": "https://objects.agrikonnect.invalid/example/payload-001",
}
(TESTS / "envelope-payload-reference.json").write_text(json.dumps(reference_example, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
ref_errors = list(Draft202012Validator(envelope, format_checker=FormatChecker()).iter_errors(reference_example))
check("EVT-REF-001", "Enveloppe payloadReference valide sans payload inline", not ref_errors, [e.message for e in ref_errors])

# Transport, Outbox/relay et limites non arbitrées.
check("EVT-OUTBOX-001", "Outbox transactionnelle fondée sur technical_outbox_event", any("technical_outbox_event" in x and "même transaction locale" in x for x in transport["producerPattern"]), transport["producerPattern"])
check("EVT-OUTBOX-002", "Relayage at-least-once sans exactly-once", transport["deliveryGuarantee"] == "at-least-once" and transport["exactlyOnceEndToEnd"] is False, {"delivery": transport["deliveryGuarantee"], "exactlyOnce": transport["exactlyOnceEndToEnd"]})
check("EVT-OUTBOX-003", "Consommateur idempotent et persistance avant acquittement", any("Dédupliquer" in x for x in transport["consumerPattern"]) and any("Accuser réception" in x for x in transport["consumerPattern"]), transport["consumerPattern"])
check("EVT-OUTBOX-004", "Dépendances d'addendum Outbox/inbox documentées", len(transport["addendumDependencies"]) >= 3 and any("technical_inbox_receipt" in x for x in transport["addendumDependencies"]), transport["addendumDependencies"])
check("EVT-LIMIT-001", "Seuils RES-12 non chiffrés", transport["limits"]["retryThresholds"] == "TBD (RES-12)" and transport["limits"]["maxPayloadBytes"] == "TBD (RES-16)" and transport["limits"]["retention"] == "TBD (RES-08/RES-12)", transport["limits"])
check("EVT-LIMIT-002", "Aucun seuil de retry dans les schémas", all(s.get("x-retry-thresholds", "TBD (RES-12)") == "TBD (RES-12)" and s.get("x-max-payload-size", "TBD (RES-16)") == "TBD (RES-16)" for s in [load(p) for p in (EVENT_DIR / "schemas/events").glob("*.schema.json")]), "TBD")

# Tests négatifs : chaque document doit être rejeté pour au moins une violation.
def base(event_type):
    return deepcopy(load(EVENT_DIR / "examples" / (event_type + ".json")))


def case(cid, description, event_type, mutate):
    doc = base(event_type)
    mutate(doc)
    return {"id": cid, "description": description, "targetSchema": "schemas/events/" + event_type + ".schema.json", "document": doc}


def remove(key):
    return lambda d: d.pop(key, None)


def setv(key, value):
    return lambda d: d.__setitem__(key, value)


negative_cases = [
    case("NEG-001", "eventId obligatoire", "payment.operation.requested.v1", remove("eventId")),
    case("NEG-002", "eventType doit suivre domain.entity.action.vN", "payment.operation.requested.v1", setv("eventType", "Payment.Operation.Requested.v1")),
    case("NEG-003", "eventVersion strictement positif", "payment.operation.requested.v1", setv("eventVersion", 0)),
    case("NEG-004", "eventId doit être un UUIDv7", "payment.operation.requested.v1", setv("eventId", "123e4567-e89b-42d3-a456-426614174000")),
    case("NEG-005", "occurredAt doit être un date-time RFC 3339", "payment.operation.requested.v1", setv("occurredAt", "08/12/2026 12:00")),
    case("NEG-006", "partitionKey obligatoire", "payment.operation.requested.v1", remove("partitionKey")),
    case("NEG-007", "idempotencyKey obligatoire", "payment.operation.requested.v1", remove("idempotencyKey")),
    case("NEG-008", "classification limitée à quatre niveaux", "payment.operation.requested.v1", setv("dataClassification", "public ")),
    case("NEG-009", "payload et payloadReference mutuellement exclusifs", "payment.operation.requested.v1", lambda d: d.update({"payloadReference": "https://objects.agrikonnect.invalid/payload-001"})),
    case("NEG-010", "payload ou payloadReference obligatoire", "payment.operation.requested.v1", remove("payload")),
    case("NEG-011", "tenantId interdit", "payment.operation.requested.v1", lambda d: d.update({"tenantId": "tenant-001"})),
    case("NEG-012", "propriété supplémentaire interdite dans payload", "payment.operation.requested.v1", lambda d: d["payload"].update({"unexpectedField": "x"})),
    case("NEG-013", "montant négatif interdit", "payment.operation.requested.v1", lambda d: d["payload"].update({"amount": "-1.0000"})),
    case("NEG-014", "montant et devise dépendants", "payment.operation.requested.v1", lambda d: d["payload"].pop("currency", None)),
    case("NEG-015", "rapprochement webhook avec référence externe ou interne", "payment.webhook.reconciled.v1", lambda d: d["payload"].pop("internalOperationReference", None)),
    case("NEG-016", "contrôle RECORD avec auditRecordId", "audit.integrity_check.completed.v1", lambda d: (d["payload"].update({"checkScopeType": "RECORD"}), d["payload"].pop("auditRecordId", None))),
    case("NEG-017", "schéma d'un autre type d'événement refusé", "payment.operation.requested.v1", setv("eventType", "payment.operation.failed.v1")),
    case("NEG-018", "producerService obligatoire", "payment.operation.requested.v1", remove("producerService")),
    case("NEG-019", "version de schéma exacte et immuable", "payment.operation.requested.v1", setv("schemaVersion", "2.0.0")),
    case("NEG-020", "devise en majuscules ISO 4217 proposée", "payment.operation.requested.v1", lambda d: d["payload"].update({"currency": "xof"})),
    case("NEG-021", "traceparent W3C invalide", "payment.operation.requested.v1", setv("traceparent", "invalid-trace")),
    case("NEG-022", "eventVersion cohérent avec le suffixe v1", "payment.operation.requested.v1", setv("eventVersion", 2)),
]
negative_results = []
for nc in negative_cases:
    schema = load(EVENT_DIR / nc["targetSchema"])
    validator = Draft202012Validator(schema, registry=registry, format_checker=FormatChecker())
    errors = sorted(validator.iter_errors(nc["document"]), key=lambda e: list(e.path))
    result = {"id": nc["id"], "description": nc["description"], "targetSchema": nc["targetSchema"], "result": "PASS" if errors else "FAIL", "expected": "INVALID", "observed": "INVALID" if errors else "VALID", "violations": [{"path": list(e.path), "message": e.message} for e in errors[:6]]}
    negative_results.append(result)
    check("EVT-" + nc["id"], nc["id"] + " : rejet attendu — " + nc["description"], bool(errors), [e.message for e in errors[:3]])
(TESTS / "negative-cases.json").write_text(json.dumps({"reference": "CORE-EVENT-CONTRACTS-001", "status": "PROPOSED", "cases": negative_cases}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
(TESTS / "negative-results.json").write_text(json.dumps({"reference": "CORE-EVENT-CONTRACTS-001", "status": "PROPOSED", "cases": negative_results}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

# Compatibilité : la baseline publiée comme proposition est immuable ; seuls des ajouts restent admis.
baseline_by_type = {x["eventType"]: x for x in baseline["events"]}
compat_results = []
for old in baseline["events"]:
    et = old["eventType"]
    path = EVENT_DIR / "schemas/events" / (et + ".schema.json")
    current_hash = hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None
    compatible = et in by_type and current_hash == old["sha256"] and by_type[et]["compatibility"] == "BACKWARD"
    compat_results.append({"eventType": et, "baselineSchemaVersion": old["schemaVersion"], "baselineSha256": old["sha256"], "currentSha256": current_hash, "result": "PASS" if compatible else "FAIL", "rule": "schéma de baseline inchangé ; tout changement incompatible exige un nouveau type majeur"})
    check(f"EVT-BASELINE-{et}", f"{et} : schéma de baseline immuable", compatible, current_hash)
new_types = sorted(set(by_type) - set(baseline_by_type))
compatibility = {
    "reference": "CORE-EVENT-CONTRACTS-001",
    "policy": "BACKWARD",
    "status": "PROPOSED",
    "baseline": "compatibility-baseline.json",
    "baselineEventTypes": len(baseline_by_type),
    "currentEventTypes": len(by_type),
    "newEventTypes": new_types,
    "removedEventTypes": sorted(set(baseline_by_type) - set(by_type)),
    "changedBaselineSchemas": [x["eventType"] for x in compat_results if x["result"] == "FAIL"],
    "rules": [
        "Ajouter un type d'événement ou un champ optionnel est compatible si les consommateurs ignorent les ajouts.",
        "Ajouter un champ obligatoire, retirer/renommer un champ, changer un type/format/pattern, réduire une enum ou changer la sémantique d'idempotence/partition est incompatible.",
        "Tout changement incompatible exige un nouveau suffixe .vN, un eventVersion cohérent et un nouveau $id de schéma ; l'ancien contrat reste lisible.",
        "Un schéma publié est immuable ; les changements compatibles produisent une nouvelle schemaVersion SemVer et un nouveau $id.",
        "Les contrôles de compatibilité automatisés restent à exécuter contre chaque nouvelle baseline avant publication dans CORE-EVT-01.",
    ],
    "checks": compat_results,
}
(EVIDENCE / "event-compatibility.json").write_text(json.dumps(compatibility, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
check("EVT-COMPAT-BASELINE", "Baseline complète, sans retrait ni modification", not compatibility["removedEventTypes"] and not compatibility["changedBaselineSchemas"], {"ajoutes": new_types, "retires": compatibility["removedEventTypes"], "modifies": compatibility["changedBaselineSchemas"]})

failed = [c for c in checks if c["resultat"] == "FAIL"]
evidence = {
    "reference": "CORE-EVENT-CONTRACTS-001 — JSON Schema validation evidence",
    "date": "2026-12-08",
    "mode": "VALIDATION AUTOMATIQUE / PROPOSITION — AUCUNE IMPLÉMENTATION",
    "validator": {
        "name": "jsonschema",
        "version": importlib.metadata.version("jsonschema"),
        "draft": "2020-12",
        "format_assertions": True,
        "command": "python tools/verify_events.py",
    },
    "summary": {
        "event_types": len(events),
        "payload_definitions": len(payloads["$defs"]),
        "schemas": len(schema_paths),
        "valid_examples": sum(1 for x in schema_validation if x["result"] == "PASS"),
        "negative_cases": len(negative_results),
        "negative_cases_rejected": sum(1 for x in negative_results if x["result"] == "PASS"),
        "checks_total": len(checks),
        "checks_pass": len(checks) - len(failed),
        "checks_fail": len(failed),
        "implemented": False,
    },
    "producer_counts": dict(sorted(Counter(e["producer"] for e in events).items())),
    "schema_validations": schema_validation,
    "negative_tests": negative_results,
    "checks": checks,
}
(EVIDENCE / "jsonschema-validation.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(json.dumps(evidence["summary"], ensure_ascii=False))
if failed:
    print(json.dumps(failed[:20], ensure_ascii=False, indent=2))
    sys.exit(1)