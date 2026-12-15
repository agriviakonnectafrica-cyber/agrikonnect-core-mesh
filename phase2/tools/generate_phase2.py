# -*- coding: utf-8 -*-
"""Générateur documentaire Phase 2 — ne se connecte à aucune base."""
from pathlib import Path
from collections import OrderedDict
import hashlib
import json
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from model import SCHEMAS, DATABASES, CRITERIA, C, FK, UQ, CK, IX, T

OUT = ROOT / "CORE-PHYSICAL-DESIGN-001"
STATUS_WARNING = (
    "> **STATUT : PROPOSED — PROPOSITION NON APPROUVÉE.** "
    "DDL non exécuté, migration non exécutée, aucun code de production. "
    "Aucune création de base, de schéma ou de rôle n'est réalisée par ce livrable. "
    "GATE-D, GATE-E et GATE-F restent requises selon leur objet."
)


def short_identifier(name):
    if len(name.encode("utf-8")) <= 63:
        return name
    digest = hashlib.sha1(name.encode("utf-8")).hexdigest()[:7]
    return name[:55] + "_" + digest


def qident(name):
    return '"' + name.replace('"', '""') + '"' if not re.match(r"^[a-z_][a-z0-9_]*$", name) else name


def outbox_table(schema):
    cls = schema["classification"]
    return T("TECHNICAL_OUTBOX_EVENT", [
        C("event_type", "text", True),
        C("event_version", "integer", True),
        C("aggregate_type", "text", True),
        C("aggregate_id", "uuid", True),
        C("payload", "jsonb"),
        C("payload_reference", "text"),
        C("correlation_id", "uuid", True),
        C("causation_id", "uuid"),
        C("idempotency_key", "text", True),
        C("publication_status", "text", True, "'PENDING'"),
        C("attempt_count", "integer", True, "0"),
        C("occurred_at", "timestamptz", True),
        C("available_at", "timestamptz", True),
        C("next_retry_at", "timestamptz"),
        C("published_at", "timestamptz"),
        C("created_at", "timestamptz", True),
    ], uniques=[UQ("uq_technical_outbox_event_idempotency", ["idempotency_key"])],
       checks=[CK("ck_technical_outbox_event_version_positive", "event_version > 0"),
               CK("ck_technical_outbox_event_payload_choice", "(payload IS NOT NULL AND payload_reference IS NULL) OR (payload IS NULL AND payload_reference IS NOT NULL)"),
               CK("ck_technical_outbox_event_status", "publication_status IN ('PENDING','PROCESSING','RETRY_SCHEDULED','PUBLISHED','DEAD_LETTER')"),
               CK("ck_technical_outbox_event_attempt_count", "attempt_count >= 0"),
               CK("ck_technical_outbox_event_publication", "(publication_status = 'PUBLISHED' AND published_at IS NOT NULL) OR (publication_status <> 'PUBLISHED')")],
       indexes=[IX("idx_technical_outbox_event_ready", ["publication_status", "available_at", "occurred_at"], "published_at IS NULL"),
                IX("idx_technical_outbox_event_aggregate", ["aggregate_type", "aggregate_id", "occurred_at"]),
                IX("idx_technical_outbox_event_correlation", ["correlation_id"]),
                IX("idx_technical_outbox_event_payload_jsonb", ["payload"], method="gin")],
       classification=cls, grants="rw",
       retention="Lignes publiées : purge/archivage TBD (RES-08/RES-12) ; aucune durée fixée.",
       source="Proposition technique D09/D08 — hors 30 entités logiques",
       notes=["Table technique PROPOSED pour atomicité état métier + événement.", "Le nombre de schémas où l'instancier est à confirmer au GATE-C ; le DDL type est fourni dans chaque dossier.", "Redis Streams transporte les messages, mais ne remplace pas l'atomicité transactionnelle de l'outbox."])


def migration_table(schema):
    return T("TECHNICAL_SCHEMA_MIGRATION", [
        C("version", "text", True),
        C("checksum_sha256", "text", True),
        C("description", "text", True),
        C("success", "boolean", True),
        C("applied_at", "timestamptz", True),
        C("applied_by", "text", True),
        C("execution_time_ms", "bigint", True),
    ], uniques=[UQ("uq_technical_schema_migration_version_success", ["version"], "success", "Une version réussie unique ; les tentatives échouées restent historisées.")],
       checks=[CK("ck_technical_schema_migration_checksum", "checksum_sha256 ~ '^[0-9a-f]{64}$'"),
               CK("ck_technical_schema_migration_execution_time", "execution_time_ms >= 0")],
       indexes=[IX("idx_technical_schema_migration_applied", ["applied_at"])],
       classification="Interne", grants="migration", append_only=True,
       retention="Journal indépendant conservé pour traçabilité ; durée TBD (RES-08).",
       source="Proposition technique D11 — hors 30 entités logiques",
       notes=["Journal indépendant par service, sans accès depuis les autres schémas.", "Structure à adapter à l'outil de migration choisi avant GATE-D ; l'outil reste TBD."])


def all_tables(schema):
    return list(schema["tables"]) + [outbox_table(schema), migration_table(schema)]


def column_sql(c):
    parts = [qident(c["name"]), c["type"]]
    if c["required"]:
        parts.append("NOT NULL")
    if c["default"] is not None:
        parts.append("DEFAULT " + c["default"])
    return " ".join(parts)


def table_constraint_sql(t):
    lines = []
    lines.append(f"CONSTRAINT {short_identifier('pk_' + t['name'])} PRIMARY KEY (id)")
    for u in t["uniques"]:
        if not u["where"]:
            lines.append(f"CONSTRAINT {short_identifier(u['name'])} UNIQUE ({', '.join(u['columns'])})")
    for f in t["fks"]:
        lines.append(
            f"CONSTRAINT {short_identifier(f['name'])} FOREIGN KEY ({', '.join(f['columns'])}) "
            f"REFERENCES {t.get('_schema_key')}.{f['ref_table']} ({', '.join(f['ref_columns'])}) "
            "ON UPDATE RESTRICT ON DELETE RESTRICT"
        )
    for c in t["checks"]:
        lines.append(f"CONSTRAINT {short_identifier(c['name'])} CHECK ({c['expression']})")
    return lines


def fk_index_covered(t, fk):
    cols = fk["columns"]
    for u in t["uniques"]:
        if u["columns"][:len(cols)] == cols:
            return True
    for ix in t["indexes"]:
        if ix["columns"][:len(cols)] == cols:
            return True
    return False


def auto_fk_indexes(t):
    result = []
    for fk in t["fks"]:
        if fk_index_covered(t, fk):
            continue
        name = short_identifier("idx_" + t["name"] + "_" + "_".join(fk["columns"]))
        result.append(IX(name, fk["columns"], note="Index automatique proposé pour la clé étrangère."))
    return result


def trigger_sql(schema, t):
    s = schema["key"]
    lines = []
    if t["append_only"]:
        fn = f"fn_{t['name']}_append_only"
        trg = short_identifier("trg_" + t["name"] + "_append_only")
        lines.append(f"""CREATE FUNCTION {s}.{fn}()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;""")
        lines.append(f"CREATE TRIGGER {trg} BEFORE UPDATE OR DELETE ON {s}.{t['name']} FOR EACH ROW EXECUTE FUNCTION {s}.{fn}();")
    guard = t.get("published_guard")
    if guard and guard.get("status_column"):
        fn = f"fn_{t['name']}_published_guard"
        trg = short_identifier("trg_" + t["name"] + "_published_guard")
        status_col = guard["status_column"]
        mutable = guard["mutable"]
        mutable_array = "ARRAY[" + ",".join("'" + x + "'" for x in mutable) + "]::text[]"
        lines.append(f"""CREATE FUNCTION {s}.{fn}()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.{status_col} IN ('PUBLISHED','DEPRECATED','RETIRED') THEN
            RAISE EXCEPTION 'Suppression interdite après publication sur %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
                USING ERRCODE = '55000';
        END IF;
        RETURN OLD;
    END IF;
    IF OLD.{status_col} IN ('PUBLISHED','DEPRECATED','RETIRED') THEN
        IF (to_jsonb(OLD) - {mutable_array}) IS DISTINCT FROM (to_jsonb(NEW) - {mutable_array}) THEN
            RAISE EXCEPTION 'Contenu publié immuable sur %.% ; seules les colonnes de cycle autorisées peuvent changer', TG_TABLE_SCHEMA, TG_TABLE_NAME
                USING ERRCODE = '55000';
        END IF;
    END IF;
    RETURN NEW;
END;
$function$;""")
        lines.append(f"CREATE TRIGGER {trg} BEFORE UPDATE OR DELETE ON {s}.{t['name']} FOR EACH ROW EXECUTE FUNCTION {s}.{fn}();")
    if guard and guard.get("parent_version"):
        fn = f"fn_{t['name']}_published_guard"
        trg = short_identifier("trg_" + t["name"] + "_published_guard")
        lines.append(f"""CREATE FUNCTION {s}.{fn}()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
DECLARE
    old_status text;
    new_status text;
BEGIN
    IF TG_OP IN ('UPDATE','DELETE') THEN
        SELECT version_status INTO old_status FROM {s}.reference_version WHERE id = OLD.reference_version_id;
    END IF;
    IF TG_OP IN ('INSERT','UPDATE') THEN
        SELECT version_status INTO new_status FROM {s}.reference_version WHERE id = NEW.reference_version_id;
    END IF;
    IF old_status IN ('PUBLISHED','DEPRECATED','RETIRED') OR new_status IN ('PUBLISHED','DEPRECATED','RETIRED') THEN
        RAISE EXCEPTION 'Items immuables dès que leur version est publiée'
            USING ERRCODE = '55000';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$function$;""")
        lines.append(f"CREATE TRIGGER {trg} BEFORE INSERT OR UPDATE OR DELETE ON {s}.{t['name']} FOR EACH ROW EXECUTE FUNCTION {s}.{fn}();")
    return lines


def generate_sql(schema):
    s = schema["key"]
    p = schema["prefix"]
    db = schema["database"]
    owner, migrator = p + "_owner", p + "_migrator"
    runtime, readonly = p + "_runtime", p + "_readonly"
    tables = all_tables(schema)
    for t in tables:
        t["_schema_key"] = s
    lines = [
        "-- ============================================================================",
        f"-- CORE-PHYSICAL-DESIGN-001 — {schema['service']} — {s}",
        "-- STATUT : PROPOSED / PROPOSITION NON APPROUVÉE",
        "-- DDL NON EXÉCUTÉ — MIGRATION NON EXÉCUTÉE — AUCUN CODE DE PRODUCTION",
        f"-- Cible documentaire : {db} ; schéma : {s}",
        "-- Ne pas exécuter avant GATE-C puis GATE-D. Implémentation soumise à GATE-F.",
        "-- UUIDv7 générés côté application ; aucune valeur de secret dans ce fichier.",
        "-- ============================================================================",
        "",
        "-- 1. Bootstrap des rôles par le DBA (hors migration applicative).",
        f"CREATE ROLE {owner} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;",
        f"CREATE ROLE {migrator} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;",
        f"CREATE ROLE {runtime} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;",
        f"CREATE ROLE {readonly} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;",
        f"GRANT {owner} TO {migrator};",
        "-- Les credentials des rôles LOGIN sont injectés depuis HashiCorp Vault, jamais dans ce SQL.",
        "",
        f"SET ROLE {owner};",
        f"CREATE SCHEMA {s} AUTHORIZATION {owner};",
        f"SET search_path TO {s}, pg_catalog;",
        "",
        "-- 2. Tables logiques et techniques (30 entités logiques au global + propositions techniques).",
    ]
    for t in tables:
        lines.append("")
        lines.append(f"-- {t['entity']} — {t['source']}")
        lines.append(f"CREATE TABLE {s}.{t['name']} (")
        col_lines = ["    id uuid NOT NULL"] + ["    " + column_sql(c) for c in t["columns"]]
        constraints = table_constraint_sql(t)
        body = col_lines + ["    " + x for x in constraints]
        lines.append(",\n".join(body))
        lines.append(");")
    lines.append("")
    lines.append("-- 3. Index uniques partiels et index de lecture.")
    for t in tables:
        for u in t["uniques"]:
            if u["where"]:
                lines.append(f"CREATE UNIQUE INDEX {short_identifier(u['name'])} ON {s}.{t['name']} ({', '.join(u['columns'])}) WHERE {u['where']};")
        for ix in list(t["indexes"]) + auto_fk_indexes(t):
            where = " WHERE " + ix["where"] if ix["where"] else ""
            lines.append(f"CREATE INDEX {short_identifier(ix['name'])} ON {s}.{t['name']} USING {ix['method']} ({', '.join(ix['columns'])}){where};")
    lines.append("")
    lines.append("-- 4. Protections append-only et immutabilité après publication (PROPOSED).")
    trigger_functions = []
    for t in tables:
        trig = trigger_sql(schema, t)
        if trig:
            lines.extend(trig)
            for name in re.findall(r"CREATE FUNCTION " + re.escape(s) + r"\.([a-z0-9_]+)\(\)", "\n".join(trig)):
                trigger_functions.append(name)
    lines.append("")
    lines.append("-- 5. Privilèges : aucun accès croisé, aucun DELETE runtime, aucune RLS.")
    lines.append(f"REVOKE ALL ON SCHEMA {s} FROM PUBLIC;")
    lines.append(f"GRANT USAGE ON SCHEMA {s} TO {runtime}, {readonly};")
    for t in tables:
        obj = f"{s}.{t['name']}"
        lines.append(f"REVOKE ALL ON TABLE {obj} FROM PUBLIC;")
        if t["grants"] == "rw":
            lines.append(f"GRANT SELECT, INSERT, UPDATE ON TABLE {obj} TO {runtime};")
        elif t["grants"] == "append":
            lines.append(f"GRANT SELECT, INSERT ON TABLE {obj} TO {runtime};")
        elif t["grants"] == "read":
            lines.append(f"GRANT SELECT ON TABLE {obj} TO {runtime};")
        elif t["grants"] == "migration":
            lines.append(f"-- Aucun privilège runtime sur {obj} ; réservé au propriétaire/migrator.")
        if t["classification"] in ("Public", "Interne"):
            lines.append(f"GRANT SELECT ON TABLE {obj} TO {readonly};")
        else:
            lines.append(f"-- Lecture {t['classification']} non accordée par défaut à {readonly} ; habilitation spécifique requise.")
    for fn in trigger_functions:
        lines.append(f"REVOKE ALL ON FUNCTION {s}.{fn}() FROM PUBLIC;")
        lines.append(f"GRANT EXECUTE ON FUNCTION {s}.{fn}() TO {runtime}, {migrator};")
    lines.append("RESET ROLE;")
    lines.append("")
    lines.append("-- 6. search_path minimal par compte ; aucune référence à public ou à un autre schéma.")
    for role in (migrator, runtime, readonly):
        lines.append(f"ALTER ROLE {role} IN DATABASE {db} SET search_path = {s}, pg_catalog;")
    lines.append("")
    lines.append("-- FIN DE PROPOSITION — AUCUNE EXÉCUTION AUTORISÉE À CE STADE.")
    return "\n".join(lines) + "\n"


def md_table(headers, rows):
    def clean(x):
        return str(x).replace("|", "\\|").replace("\n", " ")
    out = ["| " + " | ".join(map(clean, headers)) + " |", "|" + "|".join(["---"] * len(headers)) + "|"]
    out += ["| " + " | ".join(clean(x) for x in row) + " |" for row in rows]
    return "\n".join(out)


def table_dictionary(t):
    rows = [["id", "uuid", "NOT NULL", "—", "PK ; UUIDv7 généré côté application, sans DEFAULT."]]
    for c in t["columns"]:
        req = "NOT NULL" if c["required"] else "NULL"
        default = c["default"] if c["default"] is not None else "—"
        note = c["note"] or "—"
        rows.append([c["name"], c["type"], req, default, note])
    return md_table(["Colonne", "Type proposé", "Nullabilité", "Défaut", "Précision / statut"], rows)


def constraint_lines(t):
    rows = [["PK", "pk_" + t["name"], "id"]]
    for f in t["fks"]:
        rows.append(["FK intra-schéma", f["name"], ", ".join(f["columns"]) + " → " + f["ref_table"] + "(" + ", ".join(f["ref_columns"]) + ")" + ((" — " + f["note"]) if f["note"] else "")])
    for u in t["uniques"]:
        rows.append(["UNIQUE" + (" partiel" if u["where"] else ""), u["name"], ", ".join(u["columns"]) + ((" WHERE " + u["where"]) if u["where"] else "") + ((" — " + u["note"]) if u["note"] else "")])
    for c in t["checks"]:
        rows.append(["CHECK", c["name"], c["expression"] + ((" — " + c["note"]) if c["note"] else "")])
    return md_table(["Type", "Nom", "Règle proposée"], rows)


def index_lines(t):
    rows = []
    for ix in list(t["indexes"]) + auto_fk_indexes(t):
        rows.append([ix["name"], ix["method"], ", ".join(ix["columns"]), ix["where"] or "—", ix["note"] or "—"])
    if not rows:
        rows.append(["—", "—", "Index de PK/UNIQUE seulement", "—", "—"])
    return md_table(["Index", "Méthode", "Colonnes", "Prédicat", "Justification / limite"], rows)


def generate_dossier(schema, folder):
    s, p, db = schema["key"], schema["prefix"], schema["database"]
    tables = all_tables(schema)
    logical = schema["tables"]
    tech = tables[len(logical):]
    roles = [
        [p + "_owner", "NOLOGIN", "Propriétaire des objets ; aucun accès interactif."],
        [p + "_migrator", "LOGIN / NOINHERIT", "Compte CI technique, SET ROLE owner, migrations après GATE-D."],
        [p + "_runtime", "LOGIN / NOINHERIT", "Compte applicatif, DML minimal, aucun DELETE."],
        [p + "_readonly", "NOLOGIN", "Groupe de lecture optionnel ; attribution nominative et temporaire après approbation."],
    ]
    criteria_rows = [[cid, label, schema["criteria"][i], "Reprise de la matrice de placement ; hypothèse qualitative à confirmer, pas une mesure." if cid in ("DB-C02", "DB-C04", "DB-C09") else "Placement validé par la mission ; conception détaillée PROPOSED."] for i, (cid, label) in enumerate(CRITERIA)]
    open_rows = [[x, y] for x, y in schema["open_points"]]
    open_rows += [
        ["RES-08", "Durées de rétention/archivage/purge : TBD ; aucune durée chiffrée."],
        ["RES-10", "Volumes, SLO et seuils de performance : TBD ; partitionnement initial non retenu."],
        ["GATE-C", "Le présent dossier et son DDL sont PROPOSED ; aucun statut APPROVED n'est auto-attribué."],
    ]
    parts = [
        f"# CORE-PHYSICAL-DESIGN-001 — {schema['service']} — `{s}`",
        "",
        md_table(["Champ", "Valeur"], [
            ["Référence", "AGRIKONNECT-CORE-PHYSICAL-DESIGN-001"],
            ["Version", "1.0 — proposition Phase 2"],
            ["Statut", "PROPOSED / PENDING_APPROVAL pour les choix ouverts"],
            ["Service", schema["service"] + " — " + schema["service_name"]],
            ["Composant", schema["component"]],
            ["Base physique cible", db],
            ["Schéma / propriétaire logique", s],
            ["Périmètre", "CORE-MESH exclusivement ; aucun objet métier des Blocs 1/2/3"],
            ["DDL associé", "`DDL_PROPOSITION.sql` — NON EXÉCUTÉ"],
        ]),
        "",
        STATUS_WARNING,
        "",
        "## 1. Objet et limites",
        "",
        schema["summary"],
        "",
        f"Le dossier couvre **{len(logical)} entités logiques** issues de l'ERD/du dictionnaire et **{len(tech)} tables techniques proposées** (`technical_outbox_event`, `technical_schema_migration`). Les tables techniques ne sont pas comptées comme entités logiques validées et leur présence reste à arbitrer au GATE-C.",
        "",
        "Les noms de colonnes absents des fiches sources et nécessaires à la conception sont explicitement identifiés comme ajouts dans les notes. Aucun texte intégral d'ADR n'est reconstitué. Les choix encore ouverts ne sont pas transformés en décisions approuvées.",
        "",
        "## 2. Placement et évaluation DB-C01..DB-C09",
        "",
        md_table(["Critère", "Intitulé", "Évaluation", "Lecture"], criteria_rows),
        "",
        "Les évaluations F/M/É reprennent la matrice de placement. Elles décrivent un enjeu relatif, pas une mesure de production. Les définitions officielles détaillées des critères ne figurent pas dans le corpus joint ; la mission les déclare validés, tandis que `CORE-PHYSICAL-DB-MAP-001` les présente encore comme un cadre candidat. Cette divergence documentaire est conservée et signalée, sans bloquer la production des propositions.",
        "",
        "## 3. Types, identifiants et conventions",
        "",
        "- Identifiants techniques : `uuid`, générés en **UUIDv7 côté application**, sans `DEFAULT` en base (D01). Les références interservices restent des UUID/textes logiques sans FK.",
        "- Instants : `timestamptz`, stockage et échanges en UTC (D03). Les dates d'effet sans heure utilisent `date` lorsque le modèle le justifie.",
        "- Nommage : anglais, minuscules, `snake_case`, tables au singulier, PK `id`, préfixes `idx_`, `uq_`, `fk_`, `ck_` (D02). Le préfixe `technical_` identifie les tables techniques proposées.",
        "- Montants : `numeric(19,4)` et devise en code à trois lettres, **PROPOSED** et subordonnés à RES-17. Aucun calcul monétaire en virgule flottante.",
        "- JSONB : limité aux définitions, paramètres non secrets, snapshots, états et contextes explicitement décrits ; validation applicative et minimisation obligatoires. Les index GIN sont des options à mesurer, pas des obligations de production.",
        "- Les valeurs de statuts reprises de l'ERD restent candidates. Les autres catalogues de statuts ne sont pas inventés.",
        "",
        "## 4. Schéma physique proposé",
        "",
        "### 4.1 Inventaire",
        "",
        md_table(["Table", "Origine", "Classification proposée", "Rétention"], [[t["name"], "Entité logique" if i < len(logical) else "Technique PROPOSED", t["classification"], t["retention"]] for i, t in enumerate(tables)]),
        "",
        "### 4.2 Dictionnaire physique et contraintes",
        "",
    ]
    for i, t in enumerate(tables):
        parts += [
            f"#### {i+1}. `{t['name']}` — {t['entity']}",
            "",
            f"**Source :** {t['source']}  ",
            f"**Classification proposée :** {t['classification']} (matrice fine RES-13 à approuver)  ",
            f"**Privilège runtime :** `{t['grants']}` ; **append-only :** {'oui' if t['append_only'] else 'non'}  ",
            f"**Rétention :** {t['retention']}",
            "",
            table_dictionary(t),
            "",
            constraint_lines(t),
            "",
            "**Index proposés**",
            "",
            index_lines(t),
            "",
        ]
        if t["notes"]:
            parts.append("Notes de conception :")
            parts.extend("- " + n for n in t["notes"])
            parts.append("")
    parts += [
        "### 4.3 DDL",
        "",
        "Le fichier `DDL_PROPOSITION.sql` contient les rôles, le schéma, les tables, contraintes, index, triggers et privilèges. Il est un support de revue et ne doit pas être présenté comme une migration prête à exécuter. Les noms d'objets de plus de 63 octets sont raccourcis avec un suffixe SHA-1 de sept caractères par le générateur documentaire afin d'éviter les collisions de troncature PostgreSQL.",
        "",
        "## 5. Index et partitionnement",
        "",
        "Les index de clés étrangères, de recherche et de files temporelles sont proposés dans le DDL. Les index GIN JSONB sont explicitement optionnels et doivent être justifiés par des requêtes mesurées. **Aucun partitionnement initial n'est retenu** : RES-08/RES-10 ne fournissent ni volumétrie ni durée validée.",
        "",
        "Pour les tables temporelles à forte croissance, un partitionnement ultérieur par intervalle de temps est un candidat. Il nécessitera une nouvelle revue : dans PostgreSQL, les contraintes uniques d'une table partitionnée doivent inclure la clé de partition, ce qui peut entrer en tension avec une PK `id` globale. Aucun changement de PK ni seuil de partition n'est décidé ici.",
        "",
        "## 6. Rôles, comptes techniques et privilèges",
        "",
        md_table(["Rôle proposé", "Connexion", "Responsabilité / limite"], roles),
        "",
        f"- `{p}_owner` possède le schéma et les objets. `{p}_migrator` est le seul compte de déploiement de schéma, après GATE-D, via `SET ROLE`.",
        f"- `{p}_runtime` ne reçoit que `USAGE` sur `{s}` et les privilèges table par table du DDL. Il ne reçoit **aucun DELETE**, aucun droit sur un autre schéma et aucun privilège d'administration.",
        f"- `{p}_readonly` est un groupe `NOLOGIN`, sans compte humain partagé. La lecture par défaut est limitée aux tables classées Public/Interne. Les tables Confidentiel/Secret exigent une habilitation spécifique approuvée, limitée dans le temps et tracée (D19/RES-14).",
        "- Aucun mot de passe n'apparaît dans le DDL. Les identifiants techniques sont stockés dans HashiCorp Vault, séparés par environnement, avec rotation/révocation.",
        "- Les tables append-only refusent `UPDATE` et `DELETE` par privilèges **et** par triggers de défense en profondeur. Le runtime n'a aucun droit sur `technical_schema_migration`.",
        "- RLS n'est ni activée ni créée. Aucun `tenant_id`, aucune policy et aucun contexte tenant ne sont proposés (RES-09).",
        "",
        "## 7. Migrations Expand/Contract — description NON exécutée",
        "",
        md_table(["Champ", "Proposition"], [
            ["Propriétaire", schema["service"] + " / " + p + "_owner"],
            ["Journal", s + ".technical_schema_migration, indépendant, SHA-256 et tentatives historisées"],
            ["Outil", "TBD avant GATE-D ; le DDL reste une proposition SQL indépendante de l'ORM"],
            ["Ordre des objets", "rôles/schéma → tables parentes → tables enfants → index → triggers → privilèges → outbox"],
            ["Transaction", "Une transaction par lot cohérent de migration, si l'outil retenu le permet"],
            ["Retour arrière", "Roll-forward privilégié ; aucun script destructif automatique ; restauration D12 pour incident majeur"],
            ["Approbation", "GATE-C pour la conception, GATE-D pour DDL/migrations, GATE-F pour l'implémentation"],
        ]),
        "",
        "### 7.1 Expand",
        "",
        "1. Après autorisations, bootstrap des rôles par le DBA et création du schéma par son propriétaire.",
        "2. Création du journal de migration puis des tables parentes et enfants. Tous les objets sont nouveaux dans cette première proposition : aucun verrou sur une table métier existante n'est anticipé.",
        "3. Création des contraintes et index, puis des triggers append-only/immutabilité et des privilèges minimaux.",
        "4. Création de la table d'outbox technique si son instanciation est approuvée. L'écriture métier et l'outbox devront être atomiques dans une même transaction locale.",
        "5. Vérifications isolées : UUIDv7 applicatif, UTC, contraintes, refus des mutations historiques, absence de droits croisés, restauration et reprise.",
        "6. Toute reprise de données éventuelle est réalisée par le seul service propriétaire, par lots idempotents et sans requête SQL vers un autre schéma. Aucune reprise n'est décrite comme exécutée.",
        "",
        "### 7.2 Contract",
        "",
        "Aucune phase Contract destructive n'est prévue dans cette version initiale. Toute suppression ou transformation future suivra : ajout du nouvel objet → double écriture/lecture si nécessaire → backfill contrôlé → bascule → observation → retrait explicitement approuvé au GATE-D. Les versions publiées et les historiques ne seront pas supprimés silencieusement.",
        "",
        "### 7.3 Points propres au service",
        "",
        "".join("- " + n + "\n" for n in schema["migration_notes"]),
        "",
        "## 8. Volumétrie, classification et rétention",
        "",
        f"Classification dominante proposée : **{schema['classification']}**. Cette proposition applique le cadre à quatre niveaux (public / interne / confidentiel / secret), sans clore la matrice détaillée RES-13. Les payloads, contextes et snapshots doivent être minimisés ; les secrets, mots de passe, tokens et clés privées sont interdits en base.",
        "",
        "La volumétrie reste qualitative. Aucun volume, RPO/RTO, seuil de performance, délai de purge ou fréquence de test n'est chiffré. Les durées de rétention, règles d'archivage et suppressions exceptionnelles sont **TBD (RES-08)**. La stratégie technique de sauvegarde/PITR et de HA reste soumise à D12/D13 et aux validations opérationnelles, sans objectif chiffré inventé.",
        "",
        "## 9. Vérifications obligatoires de conception",
        "",
        md_table(["Contrôle", "Résultat documentaire", "Statut"], [
            ["Deux bases physiques seulement", db + " ; aucun CREATE DATABASE et aucune troisième base", "VERIFIED (statique)"],
            ["FK interschéma/interbase", "Aucune ; toutes les FK du DDL référencent le même schéma", "VERIFIED (statique)"],
            ["Accès SQL croisé", "Aucun privilège accordé hors schéma ; références externes sans FK", "VERIFIED (statique)"],
            ["Isolation propriétaire/migrations", "Rôles, schéma et journal indépendants par service", "PROPOSED"],
            ["Mono-tenant", "Zéro tenant_id, zéro RLS, zéro policy", "VERIFIED (statique)"],
            ["PK id", "Toutes les tables possèdent id uuid PK sans DEFAULT", "VERIFIED (statique)"],
            ["UTC", "Tous les instants utilisent timestamptz", "VERIFIED (statique)"],
            ["Secrets", "Références Vault seulement ; contrôles JSON de premier niveau, validation applicative requise", "PROPOSED"],
            ["Exécution SQL", "Non réalisée : interdite avant GATE-D", "BLOCKED"],
            ["Tests sur PostgreSQL isolé", "Non réalisés : à planifier après autorisation", "BLOCKED"],
        ]),
        "",
        "## 10. Points ouverts et décisions nécessaires",
        "",
        md_table(["Référence", "Point à arbitrer / limite conservée"], open_rows),
        "",
        "## 11. Traçabilité",
        "",
        "Sources principales : `CORE-PHASE0-GATEA-001`, `CORE-TECH-FOUNDATIONS-001`, `CORE-PHYSICAL-DB-MAP-001`, `AGRIKONNECT-CORE-ERD-001 v1.1`, `AGRIKONNECT-CORE-DICT-001`, `AGRIKONNECT-CORE-TECH-DECISION-REGISTER-001`, `CORE-TECH-D01..D20`, mission Phase 2 validée. Les sources ne sont ni réécrites ni remplacées par ce dossier.",
        "",
        "**Arrêt de phase :** ce dossier ne déclenche ni GATE-C automatique, ni Phase 3 OpenAPI, ni Phase 4 JSON Schema, ni DDL/migration, ni implémentation.",
        "",
    ]
    (folder / "CORE-PHYSICAL-DESIGN-001.md").write_text("\n".join(parts), encoding="utf-8")
    (folder / "DDL_PROPOSITION.sql").write_text(generate_sql(schema), encoding="utf-8")


def generate_readme():
    rows = []
    for i, schema in enumerate(SCHEMAS, 1):
        folder = f"{i:02d}-" + schema["key"].replace("_", "-")
        rows.append([schema["service"], schema["database"], schema["key"], str(len(schema["tables"])), "2", f"`{folder}/CORE-PHYSICAL-DESIGN-001.md`", "PROPOSED"])
    text = f"""# CORE-MESH — Phase 2 — Conception physique documentaire

**Références :** `CORE-PHYSICAL-DESIGN-001` et `CORE-SQL-REVIEW-001`  
**Version :** 1.0  
**Date de consolidation :** 8 décembre 2026  
**Statut global :** **PROPOSED — en attente de revue et de prononcé GATE-C**

{STATUS_WARNING}

## Contenu

{md_table(["Service", "Base physique", "Schéma", "Entités logiques", "Tables techniques proposées", "Dossier", "Statut"], rows)}

- **30 entités logiques** sont traduites en 30 tables `id uuid` PK.
- **16 tables techniques** sont proposées séparément : 8 outbox et 8 journaux de migration. Leur instanciation définitive doit être arbitrée au GATE-C ; elles ne modifient pas le décompte logique validé.
- Les deux seules bases nommées sont `AGRIKONNECT_DB_01` et `AGRIKONNECT_DB_02`.
- Aucun DDL, aucune migration et aucun test PostgreSQL n'a été exécuté. Les contrôles réalisés sont statiques/documentaires.
- `GATE-C` n'est pas prononcée par ce livrable. Les Phases 3 et 4 ne sont pas ouvertes.

## Organisation

- `CORE-PHYSICAL-DESIGN-001/` : huit dossiers et huit propositions DDL.
- `CORE-SQL-REVIEW-001.md` : revue transversale et résultats des contrôles statiques.
- `CORE-PHASE2-PROGRESS-001.md` : examiné / réalisé / testé / restant / décisions / risques / fichiers / prochaines actions.
- `registres/` : décisions, réserves, risques, modifications, tests et livraisons.
- `evidence/static-verification.json` : preuves machine des contrôles statiques.
- `tools/` : générateur et vérificateur documentaires, sans connexion à PostgreSQL.

## Règles de lecture

`APPROVED` n'est utilisé que pour un principe ou un arbitrage explicitement validé dans la mission ou les sources. `PROPOSED` désigne les choix physiques soumis à revue. `PENDING_APPROVAL` et `TBD` conservent les décisions ouvertes. Aucun statut `IMPLEMENTED` n'est revendiqué.
"""
    (ROOT / "README.md").write_text(text, encoding="utf-8")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for i, schema in enumerate(SCHEMAS, 1):
        folder = OUT / (f"{i:02d}-" + schema["key"].replace("_", "-"))
        folder.mkdir(parents=True, exist_ok=True)
        generate_dossier(schema, folder)
    generate_readme()
    print(json.dumps({"schemas": len(SCHEMAS), "logical_tables": sum(len(s["tables"]) for s in SCHEMAS), "technical_tables": sum(2 for _ in SCHEMAS), "output": str(OUT)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
