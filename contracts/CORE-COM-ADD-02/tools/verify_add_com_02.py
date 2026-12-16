# -*- coding: utf-8 -*-
"""Vérification automatique de la révision additive CORE-COM-ADD-02.

Contrôle, sans rien écrire hors de evidence/ :
  1. OpenAPI 3.1 : validité (openapi-spec-validator), version 3.1.0, aucune
     syntaxe Express, operationId uniques, statut PROPOSED partout, AUCUNE route
     statuts / SMS / vidéo, parité exacte avec le contrat servi par COMP-05 ;
  2. JSON Schema 2020-12 : chaque schéma est valide pour le méta-schéma 2020-12,
     les exemples passent, TOUS les cas négatifs sont rejetés ;
  3. Décisions (revision.json) confrontées au code :
     - tables gelées = `TABLES_GELEES` du catalogue COMP-05 ;
     - événement statut retiré absent des schémas d'événements servis ;
     - entité hors ligne `comm.message` présente dans @agrikonnect/offline-core ;
     - localTempId = clientOpId (entity_id = op_id dans l'exemple) ;
     - aucun lien entre core_communication et core_offline_sync dans les migrations ;
     - source d'outbox COMP-05 déclarée, non collectée, en lecture seule ;
  4. Additivité : ADD-01 et les manifestes historiques ne sont pas modifiés
     (git, si disponible).

Usage :
  uv run --with openapi-spec-validator==0.9.0 --with jsonschema==4.26.0 \
         --with referencing==0.37.0 --with PyYAML==6.0.4 --with rfc3339-validator==0.1.4 \
         python tools/verify_add_com_02.py
Code de sortie 1 au moindre contrôle FAIL.
"""
from datetime import datetime, timezone
from pathlib import Path
import json
import re
import subprocess
import sys

import yaml
from jsonschema import Draft202012Validator, FormatChecker
from openapi_spec_validator import validate as valider_openapi

ICI = Path(__file__).resolve().parent
RACINE = ICI.parent
CONTRATS = RACINE.parent
DEPOT = CONTRATS.parent
API = RACINE / "CORE-API-CONTRACTS-ADD-COM-02" / "openapi" / "core-com-01.add-02.openapi.yaml"
SERVI = DEPOT / "apps" / "core-com-01" / "backend" / "src" / "docs" / "openapi.json"
EVENEMENTS_SERVIS = DEPOT / "apps" / "core-com-01" / "backend" / "contracts" / "events"
CATALOGUE = DEPOT / "apps" / "core-com-01" / "backend" / "src" / "domains" / "catalogue.js"
OFFLINE = DEPOT / "packages" / "offline-core" / "src" / "contracts.js"
MIG_COMM = DEPOT / "apps" / "core-com-01" / "backend" / "prisma" / "migrations"
MIG_OFFLINE = DEPOT / "core-mesh-etape-d" / "migrations" / "offline-sync"
SOURCES_OUTBOX = DEPOT / "infra" / "config" / "outbox-sources.json"
METHODES = ("get", "post", "put", "patch", "delete")
META_2020_12 = "https://json-schema.org/draft/2020-12/schema"
# Routes qui ne doivent plus exister dans COMP-05 (modules retirés, vidéo exclue).
INTERDIT = re.compile(r"status|sms|video", re.IGNORECASE)

controles = []


def controler(cid, libelle, ok, details=""):
    """Enregistre un contrôle PASS/FAIL avec un détail borné."""
    controles.append({"id": cid, "controle": libelle, "resultat": "PASS" if ok else "FAIL", "details": str(details)[:1500]})


def lire_json(p):
    return json.loads(Path(p).read_text(encoding="utf-8"))


def operations(paths):
    """Ensemble (MÉTHODE, chemin) d'un objet paths OpenAPI."""
    return {(m.upper(), c) for c, item in paths.items() for m in item if m in METHODES}


# ───────────── 1. OpenAPI 3.1 ─────────────
api = yaml.safe_load(API.read_text(encoding="utf-8"))
try:
    valider_openapi(api)
    controler("API-001", "Document OpenAPI 3.1 valide (openapi-spec-validator)", True, "OK")
except Exception as e:  # le détail de l'erreur sert le diagnostic
    controler("API-001", "Document OpenAPI 3.1 valide (openapi-spec-validator)", False, e)
controler("API-002", "Version OpenAPI 3.1.0", api.get("openapi") == "3.1.0", api.get("openapi"))
express = [c for c in api["paths"] if ":" in c]
controler("API-003", "Aucune syntaxe Express :param", not express, express)
ids = [op.get("operationId") for item in api["paths"].values() for m, op in item.items() if m in METHODES]
doublons = sorted({i for i in ids if ids.count(i) > 1})
controler("API-004", "operationId présents et uniques", all(ids) and not doublons, doublons)
non_proposed = [f"{m} {c}" for c, item in api["paths"].items() for m, op in item.items()
                if m in METHODES and op.get("x-status") != "PROPOSED"]
controler("API-005", "Statut PROPOSED (document et opérations)",
          api["info"].get("x-status") == "PROPOSED" and not non_proposed, non_proposed)
retires = [c for c in api["paths"] if INTERDIT.search(c)]
controler("API-006", "Aucune route statuts, SMS ou vidéo", not retires, retires)
servi = lire_json(SERVI)
attendu = {(m, re.sub(r":([A-Za-z_][A-Za-z0-9_]*)", r"{\1}", c)) for m, c in operations(servi["paths"])}
obtenu = operations(api["paths"])
controler("API-007", "Parité exacte avec le contrat servi par COMP-05",
          attendu == obtenu, {"manquantes": sorted(attendu - obtenu), "en_trop": sorted(obtenu - attendu),
                              "operations": len(obtenu)})
params_ko = []
for c, item in api["paths"].items():
    noms = set(re.findall(r"{([^}]+)}", c))
    for m, op in item.items():
        if m not in METHODES:
            continue
        declares = {p.get("name") for p in op.get("parameters", []) if p.get("in") == "path"}
        if noms - declares:
            params_ko.append(f"{m} {c}")
controler("API-008", "Chaque paramètre de chemin est déclaré", not params_ko, params_ko)
sans_secu = [f"{m} {c}" for c, item in api["paths"].items() for m, op in item.items()
             if m in METHODES and "security" not in op and "/health" not in c]
controler("API-009", "Sécurité déclarée sur chaque opération (hors /health)", not sans_secu, sans_secu)

# ───────────── 2. JSON Schema 2020-12 ─────────────
schemas = {p.name: lire_json(p) for p in sorted((RACINE / "schemas").glob("*.schema.json"))}
for nom, s in schemas.items():
    try:
        Draft202012Validator.check_schema(s)
        ok = s.get("$schema") == META_2020_12
        controler(f"SCH-{nom}", f"Schéma 2020-12 valide : {nom}", ok, s.get("$schema"))
    except Exception as e:
        controler(f"SCH-{nom}", f"Schéma 2020-12 valide : {nom}", False, e)


def validateur(nom):
    return Draft202012Validator(schemas[nom], format_checker=FormatChecker())


exemples = {
    "examples/sync-operation.comm-message.json": "sync-operation.v1.schema.json",
    "examples/outbound-sms-request.json": "outbound-sms-request.v1.schema.json",
    "revision.json": "revision-add-com-02.schema.json",
}
for fichier, nom in exemples.items():
    erreurs = [e.message for e in validateur(nom).iter_errors(lire_json(RACINE / fichier))]
    controler(f"EX-{Path(fichier).stem}", f"Exemple valide : {fichier}", not erreurs, erreurs)

negatifs = lire_json(RACINE / "tests" / "negative-cases.json")["cas"]
acceptes = [c["id"] for c in negatifs if validateur(c["schema"]).is_valid(c["instance"])]
controler("NEG-ALL", f"{len(negatifs)} cas négatifs, tous rejetés", not acceptes and len(negatifs) >= 15,
          {"acceptes_a_tort": acceptes, "total": len(negatifs)})
resultats_negatifs = [{"id": c["id"], "description": c["description"],
                       "resultat": "REJETÉ" if c["id"] not in acceptes else "ACCEPTÉ (FAIL)"} for c in negatifs]

# ───────────── 3. Décisions confrontées au code ─────────────
rev = lire_json(RACINE / "revision.json")
cat = CATALOGUE.read_text(encoding="utf-8")
m = re.search(r"TABLES_GELEES\s*=\s*Object\.freeze\(\[([^\]]*)\]", cat)
gelees_code = sorted(re.findall(r"'([A-Za-z]+)'", m.group(1))) if m else []
gelees_rev = sorted(t["modelePrisma"] for t in rev["tablesGelees"])
controler("DEC-01", "Tables gelées = TABLES_GELEES du catalogue COMP-05", gelees_code == gelees_rev,
          {"code": gelees_code, "revision": gelees_rev})
servis = sorted(p.name.replace(".schema.json", "") for p in EVENEMENTS_SERVIS.glob("*.schema.json"))
controler("DEC-02", "Événement statut retiré : absent des schémas servis",
          all(e not in servis for e in rev["evenementsRetires"]) and len(servis) == 6, servis)
offline = OFFLINE.read_text(encoding="utf-8")
controler("DEC-03", "Entité hors ligne comm.message déclarée dans @agrikonnect/offline-core",
          "'comm.message'" in offline and "localTempId" in offline, "contracts.js")
ex = lire_json(RACINE / "examples" / "sync-operation.comm-message.json")
controler("DEC-04", "localTempId = clientOpId : entity_id reprend op_id", ex["entity_id"] == ex["op_id"], ex["op_id"])
# Isolation : aucune instruction SQL (hors commentaires) ne cite l'autre schéma.
def sql_sans_commentaires(p):
    return "\n".join(l.split("--")[0] for l in p.read_text(encoding="utf-8").splitlines())
fuites = [str(p.relative_to(DEPOT)) for p in MIG_COMM.rglob("*.sql") if "core_offline_sync" in sql_sans_commentaires(p)]
fuites += [str(p.relative_to(DEPOT)) for p in MIG_OFFLINE.glob("*.sql") if "core_communication" in sql_sans_commentaires(p)]
controler("DEC-05", "Isolation core_communication / core_offline_sync (aucun lien SQL)", not fuites, fuites)
src = lire_json(SOURCES_OUTBOX)
actives = [s["table"] for s in src.get("sources", []) if s.get("schema") == "core_communication"]
decl = [s for s in src.get("declaredSources", []) if s.get("table") == "comm_outbox_events"]
controler("DEC-06", "Outbox COMP-05 déclarée, non collectée, SELECT seul",
          not actives and len(decl) == 1 and decl[0].get("access") == "SELECT"
          and decl[0].get("collection") == "disabled" and decl[0].get("writeAccess") == "none",
          {"collectees": actives, "declaree": decl[0] if decl else None})
ids_dec = [d["id"] for d in rev["decisions"]]
controler("DEC-07", "6 décisions D-ADD02-01 à 06, identifiants uniques",
          ids_dec == [f"D-ADD02-0{i}" for i in range(1, 7)], ids_dec)

# ───────────── 4. Additivité ─────────────
try:
    proteges = ["contracts/CORE-COM-ADD-01", "contracts/MANIFEST.sha256", "contracts/CORE-API-CONTRACTS-001",
                "contracts/CORE-EVENT-CONTRACTS-001"]
    diff = subprocess.run(["git", "-C", str(DEPOT), "status", "--porcelain", "--", *proteges],
                          capture_output=True, text=True, check=True).stdout.strip()
    controler("ADD-01", "ADD-01 et contrats scellés non modifiés (git)", diff == "", diff)
except Exception as e:  # pas de git : le contrôle est signalé, pas ignoré
    controler("ADD-01", "ADD-01 et contrats scellés non modifiés (git)", False, f"git indisponible : {e}")

# ───────────── Résultat ─────────────
nb_ok = sum(c["resultat"] == "PASS" for c in controles)
rapport = {
    "reference": "CORE-COM-ADD-02",
    "statut": "PROPOSED",
    "genereLe": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "api": {"paths": len(api["paths"]), "operations": len(obtenu)},
    "schemas": len(schemas),
    "negativeCases": len(negatifs),
    "total": len(controles), "pass": nb_ok, "fail": len(controles) - nb_ok,
    "controles": controles,
}
(RACINE / "evidence").mkdir(exist_ok=True)
(RACINE / "evidence" / "verification.json").write_text(json.dumps(rapport, ensure_ascii=False, indent=2) + "\n",
                                                        encoding="utf-8", newline="\n")
(RACINE / "evidence" / "negative-results.json").write_text(
    json.dumps({"reference": "CORE-COM-ADD-02", "cas": resultats_negatifs}, ensure_ascii=False, indent=2) + "\n",
    encoding="utf-8", newline="\n")
for c in controles:
    print(f"{c['resultat']}  {c['id']:<40} {c['controle']}")
print(f"\nCORE-COM-ADD-02 : {nb_ok}/{len(controles)} contrôles PASS, {len(negatifs)} cas négatifs")
sys.exit(0 if nb_ok == len(controles) else 1)
