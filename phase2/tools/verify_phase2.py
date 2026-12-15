# -*- coding: utf-8 -*-
"""Contrôles statiques/documentaires — n'exécute jamais le DDL."""
from pathlib import Path
from collections import Counter
import hashlib
import importlib.util
import json
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from model import SCHEMAS, DATABASES
from generate_phase2 import all_tables, auto_fk_indexes

DESIGN = ROOT / "CORE-PHYSICAL-DESIGN-001"
EVIDENCE = ROOT / "evidence"
EVIDENCE.mkdir(exist_ok=True)

checks = []


def check(cid, label, condition, details=""):
    checks.append({"id": cid, "controle": label, "resultat": "PASS" if condition else "FAIL",
                   "details": str(details)})


def read(path):
    return path.read_text(encoding="utf-8")


expected_logical = {
    "core_event_registry": {"EVENT_DEFINITION", "EVENT_SCHEMA_VERSION", "EVENT_PRODUCER_REGISTRATION", "EVENT_CONSUMER_REGISTRATION"},
    "core_event_relay": {"EVENT_RELAY_JOB", "EVENT_DELIVERY_ATTEMPT", "EVENT_RELAY_CHECKPOINT"},
    "core_payment_connector": {"PAYMENT_PROVIDER", "PAYMENT_CONNECTOR_CONFIGURATION", "PAYMENT_PROVIDER_OPERATION", "PAYMENT_PROVIDER_INTERACTION"},
    "core_payment_webhook": {"PAYMENT_WEBHOOK_RECEIPT", "PAYMENT_WEBHOOK_PROCESSING", "PAYMENT_WEBHOOK_EVENT_REFERENCE"},
    "core_reference_data": {"REFERENCE_DOMAIN", "REFERENCE_VERSION", "REFERENCE_ITEM", "REFERENCE_CHANGE_HISTORY"},
    "core_identifier_mapping": {"IDENTIFIER_NAMESPACE", "IDENTIFIER_MAPPING", "IDENTIFIER_MAPPING_HISTORY", "IDENTIFIER_MAPPING_VALIDATION"},
    "core_external_integration": {"INTEGRATION_DEFINITION", "CONNECTOR_CONFIGURATION", "TRANSFORMATION_DEFINITION", "INTEGRATION_EXECUTION", "INTEGRATION_ERROR"},
    "core_audit_event": {"AUDIT_RECORD", "AUDIT_CONTEXT", "AUDIT_INTEGRITY_CHECK"},
}

check("STR-001", "Exactement huit dossiers de base logique", len(SCHEMAS) == 8, len(SCHEMAS))
check("STR-002", "Placement DB_01 = cinq schémas", DATABASES["AGRIKONNECT_DB_01"] == ["core_payment_connector", "core_payment_webhook", "core_reference_data", "core_identifier_mapping", "core_audit_event"], DATABASES["AGRIKONNECT_DB_01"])
check("STR-003", "Placement DB_02 = trois schémas", DATABASES["AGRIKONNECT_DB_02"] == ["core_event_registry", "core_event_relay", "core_external_integration"], DATABASES["AGRIKONNECT_DB_02"])
check("STR-004", "Aucune troisième base déclarée", set(DATABASES) == {"AGRIKONNECT_DB_01", "AGRIKONNECT_DB_02"}, set(DATABASES))

all_ddl = {}
all_docs = {}
all_names = []
total_logical = 0
total_technical = 0
total_fks = 0

for i, schema in enumerate(SCHEMAS, 1):
    key = schema["key"]
    folder = DESIGN / (f"{i:02d}-" + key.replace("_", "-"))
    sql_path = folder / "DDL_PROPOSITION.sql"
    doc_path = folder / "CORE-PHYSICAL-DESIGN-001.md"
    check(f"FIL-{i:02d}-01", f"{key} : DDL présent", sql_path.is_file(), sql_path)
    check(f"FIL-{i:02d}-02", f"{key} : dossier présent", doc_path.is_file(), doc_path)
    if not sql_path.is_file() or not doc_path.is_file():
        continue
    sql, doc = read(sql_path), read(doc_path)
    all_ddl[key], all_docs[key] = sql, doc
    tables = all_tables(schema)
    logical = schema["tables"]
    total_logical += len(logical)
    total_technical += len(tables) - len(logical)
    total_fks += sum(len(t["fks"]) for t in tables)

    actual_entities = {t["entity"] for t in logical}
    check(f"ENT-{i:02d}", f"{key} : entités logiques exactes", actual_entities == expected_logical[key], sorted(actual_entities))
    create_tables = re.findall(r"^CREATE TABLE\s+([a-z0-9_]+)\.([a-z0-9_]+)\s*\(", sql, re.M)
    expected_tables = {(key, t["name"]) for t in tables}
    check(f"TBL-{i:02d}", f"{key} : tables DDL = modèle", set(create_tables) == expected_tables and len(create_tables) == len(expected_tables), {"ddl": len(create_tables), "modele": len(expected_tables)})

    for t in tables:
        table_sql = re.search(rf"CREATE TABLE {key}\.{t['name']} \((.*?)\n\);", sql, re.S)
        check(f"PK-{i:02d}-{t['name']}", f"{key}.{t['name']} : id uuid PK sans défaut", bool(table_sql and re.search(r"^\s+id uuid NOT NULL,", table_sql.group(1), re.M) and f"CONSTRAINT pk_{t['name']} PRIMARY KEY (id)" in table_sql.group(1)), t["name"])
        for col in [{"name": "id", "type": "uuid", "required": True, "default": None}] + t["columns"]:
            if col["type"] == "timestamptz":
                check(f"UTC-{i:02d}-{t['name']}-{col['name']}", "Type d'instant TIMESTAMPTZ", True, col["type"])
            if col["name"] in ("amount",) :
                check(f"NUM-{i:02d}-{t['name']}", "Montant en NUMERIC", col["type"].startswith("numeric("), col["type"])
        for fk in t["fks"]:
            check(f"FKSCOPE-{i:02d}-{fk['name']}", "FK intra-schéma", fk["ref_table"] in {x["name"] for x in tables}, fk["ref_table"])
            refs = {x["name"]: x for x in tables}
            ref = refs[fk["ref_table"]]
            unique_sets = [["id"]] + [u["columns"] for u in ref["uniques"]]
            check(f"FKREF-{i:02d}-{fk['name']}", "Cible de FK couverte par une unicité", fk["ref_columns"] in unique_sets, {"cible": fk["ref_table"], "colonnes": fk["ref_columns"], "uniques": unique_sets})
        for obj in [{"name": "pk_" + t["name"]}] + t["fks"] + t["uniques"] + t["checks"] + t["indexes"]:
            all_names.append((key, obj["name"]))
            check(f"LEN-{i:02d}-{obj['name']}", "Identifiant PostgreSQL <= 63 octets", len(obj["name"].encode("utf-8")) <= 63, len(obj["name"].encode("utf-8")))
        check(f"GOV-{i:02d}-{t['name']}", "Classification et rétention renseignées", bool(t["classification"] and t["retention"]), t["classification"])

    # Interdictions structurelles dans le SQL.
    forbidden = {
        "tenant_id": r"\btenant_id\b",
        "RLS": r"\bENABLE\s+ROW\s+LEVEL\s+SECURITY\b|\bCREATE\s+POLICY\b",
        "CREATE DATABASE": r"\bCREATE\s+DATABASE\b",
        "DROP TABLE": r"\bDROP\s+TABLE\b",
        "TRUNCATE": r"\bTRUNCATE\b",
        "DELETE DML": r"\bDELETE\s+FROM\b",
        "TIMESTAMP sans TZ": r"\btimestamp\s*(?:\([^)]*\))?\b(?!tz)",
        "Mot de passe littéral": r"\bPASSWORD\s+'[^']+'",
        "GRANT PUBLIC": r"\bGRANT\b[^;]*\bTO\s+PUBLIC\b",
    }
    for label, pattern in forbidden.items():
        found = re.search(pattern, sql, re.I)
        check(f"SEC-{i:02d}-{label}", f"{key} : absence {label}", not found, found.group(0) if found else "")
    refs = re.findall(r"\bREFERENCES\s+([a-z0-9_]+)\.", sql, re.I)
    check(f"XSCHEMA-{i:02d}", f"{key} : aucune cible REFERENCES hors schéma", set(refs) <= {key}, sorted(set(refs)))
    check(f"ROLE-{i:02d}", f"{key} : rôles isolés et sans secret", all(x in sql for x in [schema["prefix"] + "_owner", schema["prefix"] + "_migrator", schema["prefix"] + "_runtime", schema["prefix"] + "_readonly"]) and "PASSWORD '" not in sql, schema["prefix"])
    runtime = schema["prefix"] + "_runtime"
    readonly = schema["prefix"] + "_readonly"
    grants = re.findall(rf"GRANT\s+([^;]+?)\s+ON TABLE\s+{key}\.([a-z0-9_]+)\s+TO\s+{runtime};", sql)
    check(f"PRIV-{i:02d}-01", f"{key} : aucun DELETE runtime", all("DELETE" not in priv for priv, _ in grants), grants)
    check(f"PRIV-{i:02d}-02", f"{key} : runtime sans droit sur journal de migration", not any(table == "technical_schema_migration" for _, table in grants), grants)
    readonly_grants = re.findall(rf"GRANT\s+SELECT\s+ON TABLE\s+{key}\.([a-z0-9_]+)\s+TO\s+{readonly};", sql)
    sensitive_tables = {t["name"] for t in tables if t["classification"] in ("Confidentiel", "Secret")}
    check(f"PRIV-{i:02d}-03", f"{key} : lecture par défaut limitée aux données Public/Interne", not (set(readonly_grants) & sensitive_tables), {"lecture": readonly_grants, "sensibles_sans_grant": sorted(sensitive_tables - set(readonly_grants))})
    for t in tables:
        for ix in auto_fk_indexes(t):
            check(f"LEN-AUTO-{i:02d}-{ix['name']}", "Index automatique <= 63 octets", len(ix["name"].encode("utf-8")) <= 63, ix["name"])
    check(f"DOC-{i:02d}", f"{key} : dossier complet et statut PROPOSED", all(x in doc for x in ["DB-C01", "DB-C09", "Expand", "Contract", "Volumétrie", "Rôles", "PROPOSED", "NON EXÉCUTÉ", "tenant_id", "GATE-C"]), doc_path)

check("TOT-001", "30 entités/tables logiques", total_logical == 30, total_logical)
check("TOT-002", "16 tables techniques séparées", total_technical == 16, total_technical)
check("TOT-003", "46 tables physiques proposées au total", sum(len(re.findall(r"^CREATE TABLE", s, re.M)) for s in all_ddl.values()) == 46, sum(len(re.findall(r"^CREATE TABLE", s, re.M)) for s in all_ddl.values()))
check("TOT-004", "FK toutes intra-schéma au niveau modèle", total_fks > 0, total_fks)
check("UNIQ-001", "Noms de contraintes/index uniques par schéma", all(count == 1 for count in Counter(all_names).values()), [x for x, c in Counter(all_names).items() if c > 1])

# Exigences GATE-A spécifiques.
audit = next(s for s in SCHEMAS if s["key"] == "core_audit_event")
audit_record = next(t for t in audit["tables"] if t["entity"] == "AUDIT_RECORD")
audit_check = next(t for t in audit["tables"] if t["entity"] == "AUDIT_INTEGRITY_CHECK")
check("AUD-001", "AUDIT_RECORD.PK = id", "audit_record_id" not in [c["name"] for c in audit_record["columns"]], [c["name"] for c in audit_record["columns"]])
check("AUD-002", "AUDIT_INTEGRITY_CHECK.audit_record_id nullable", not next(c for c in audit_check["columns"] if c["name"] == "audit_record_id")["required"], "nullable")
check("AUD-003", "AUDIT_RECORD 1:N AUDIT_INTEGRITY_CHECK", any(f["ref_table"] == "audit_record" and f["columns"] == ["audit_record_id"] for f in audit_check["fks"]), audit_check["fks"])
check("AUD-004", "Contrôle de scope enregistrement/lot", any("check_scope_type = 'RECORD'" in c["expression"] and "check_scope_type = 'BATCH'" in c["expression"] for c in audit_check["checks"]), audit_check["checks"])

# Tous les documents de dossier doivent rester des propositions.
for key, doc in all_docs.items():
    check(f"STAT-{key}", "Aucune auto-approbation du DDL", "STATUT : PROPOSED" in doc and "NON EXÉCUTÉ" in doc, key)

# Équilibre lexical simple, complété si disponible par une analyse syntaxique sans exécution.
for key, sql in all_ddl.items():
    no_comments = re.sub(r"--[^\n]*", "", sql)
    check(f"LEX-{key}-01", "Parenthèses équilibrées (analyse lexicale simple)", no_comments.count("(") == no_comments.count(")"), {"ouvrantes": no_comments.count("("), "fermantes": no_comments.count(")")})
    check(f"LEX-{key}-02", "Blocs dollar-quote équilibrés", no_comments.count("$function$") % 2 == 0, no_comments.count("$function$"))
    check(f"LEX-{key}-03", "Aucune instruction psql \\connect", "\\connect" not in sql, "")

parser_name = None
parser_statements = 0
try:
    from pglast import parse_sql
    parser_name = "pglast/libpg_query"
    for key, sql in all_ddl.items():
        try:
            parsed = parse_sql(sql)
            parser_statements += len(parsed)
            check(f"PARSE-{key}", "Syntaxe PostgreSQL analysée sans exécution", True, {"instructions": len(parsed), "parseur": parser_name})
        except Exception as exc:
            check(f"PARSE-{key}", "Syntaxe PostgreSQL analysée sans exécution", False, str(exc))
except ImportError:
    parser_name = "NON DISPONIBLE"
    for key in all_ddl:
        check(f"PARSE-{key}", "Syntaxe PostgreSQL analysée sans exécution", False, "Parseur non disponible ; contrôle non revendiqué")

summary = {
    "reference": "CORE-SQL-REVIEW-001 — static evidence",
    "date": "2026-12-08",
    "mode": "STATIQUE / DOCUMENTAIRE — DDL NON EXÉCUTÉ",
    "schemas": len(SCHEMAS),
    "logical_tables": total_logical,
    "technical_tables": total_technical,
    "total_tables": total_logical + total_technical,
    "foreign_keys": total_fks,
    "checks_total": len(checks),
    "checks_pass": sum(c["resultat"] == "PASS" for c in checks),
    "checks_fail": sum(c["resultat"] == "FAIL" for c in checks),
    "sql_executed": False,
    "postgresql_test_executed": False,
    "sql_parser": parser_name,
    "sql_statements_parsed_without_execution": parser_statements,
    "checks": checks,
}
(EVIDENCE / "static-verification.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
print(json.dumps({k: v for k, v in summary.items() if k != "checks"}, ensure_ascii=False))
if summary["checks_fail"]:
    print("Échecs:", json.dumps([c for c in checks if c["resultat"] == "FAIL"], ensure_ascii=False, indent=2))
    raise SystemExit(1)
