# -*- coding: utf-8 -*-
"""Vérification automatique de l'addendum CORE-COM-ADD-01 (statut PROPOSED).

Contrôle, sans rien modifier hors de evidence/ :
  1. OpenAPI 3.1 : validité du document, 53 chemins / 63 opérations, statut
     PROPOSED partout, sécurité, paramètres de chemin, idempotence et portées
     de l'intégration, audio seul ; parité exacte avec l'atelier si fourni ;
  2. Événements : JSON Schema 2020-12, exemples valides contre l'ENVELOPPE
     CANONIQUE scellée (CORE-EVENT-CONTRACTS-001, lue seulement), cas négatifs
     tous rejetés, aucune donnée personnelle ni tenantId, clés résolubles ;
  3. DDL : la preuve PostgreSQL (evidence/ddl-proof.json) est entièrement PASS ;
  4. Scellement : contracts/MANIFEST.sha256 intact et manifestes des Lots 0 à 4
     dans l'état documenté (SCELLEMENT-LOTS.md).

Usage :
  uv run --with openapi-spec-validator==0.9.0 --with jsonschema==4.26.0 \
         --with referencing==0.37.0 --with PyYAML==6.0.4 \
         python tools/verify_add_com_01.py [--atelier <backend/src/docs/openapi.json>]
Code de sortie 1 au moindre contrôle FAIL.
"""
from datetime import datetime, timezone
from pathlib import Path
import argparse
import hashlib
import json
import re
import sys

import yaml
from jsonschema import Draft202012Validator, FormatChecker
from openapi_spec_validator import validate as valider_openapi
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

ICI = Path(__file__).resolve().parent
RACINE = ICI.parent
CONTRATS = RACINE.parent
DEPOT = CONTRATS.parent
API = RACINE / "CORE-API-CONTRACTS-ADD-COM-01" / "openapi" / "core-com-01.openapi.yaml"
EVT = RACINE / "CORE-EVENT-CONTRACTS-ADD-COM-01"
CANON = CONTRATS / "CORE-EVENT-CONTRACTS-001"
PREUVE_DDL = RACINE / "evidence" / "ddl-proof.json"

EVENEMENTS_ATTENDUS = sorted([
    "comm.conversation.opened.v1", "comm.message.sent.v1", "comm.call.started.v1", "comm.call.ended.v1",
    "comm.notification.requested.v1", "comm.status.published.v1", "comm.push.dispatched.v1",
])
# Noms de champs qui trahiraient une donnée personnelle ou un secret dans un payload d'événement.
CHAMPS_INTERDITS = {"phone", "email", "firstName", "lastName", "displayName", "name", "body", "text", "caption",
                    "title", "token", "mediaKey", "avatarUrl", "password", "secret", "tenantId", "tenant_id"}
# État documenté des manifestes scellés (SCELLEMENT-LOTS.md) : (conformes, total).
SCELLEMENT_ATTENDU = {"MANIFEST-LOT0-1.sha256": (53, 56), "MANIFEST-LOT2.sha256": (56, 56),
                      "MANIFEST-LOT3.sha256": (55, 55), "MANIFEST-LOT4.sha256": (50, 50)}

controles = []


def controler(cid, libelle, ok, details=""):
    controles.append({"id": cid, "controle": libelle, "resultat": "PASS" if ok else "FAIL", "details": str(details)[:2000]})


def charger(chemin):
    return json.loads(Path(chemin).read_text(encoding="utf-8"))


def parcourir(obj):
    if isinstance(obj, dict):
        yield obj
        for v in obj.values():
            yield from parcourir(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from parcourir(v)


def verifier_manifeste(manifeste, base):
    """Recalcule les empreintes d'un manifeste sha256sum ; renvoie (conformes, total, écarts)."""
    ok, total, ecarts = 0, 0, []
    for ligne in Path(manifeste).read_text(encoding="utf-8").splitlines():
        # Lignes vides et commentaires d'en-tête (« # … ») : pas des entrées.
        if not ligne.strip() or ligne.lstrip().startswith("#"):
            continue
        empreinte, chemin = ligne.split(maxsplit=1)
        chemin = chemin.lstrip("*").strip()
        total += 1
        fichier = base / chemin
        if fichier.is_file() and hashlib.sha256(fichier.read_bytes()).hexdigest() == empreinte:
            ok += 1
        else:
            ecarts.append(chemin)
    return ok, total, ecarts


# ---------------------------------------------------------------------------
# 1. OpenAPI
# ---------------------------------------------------------------------------
def verifier_openapi(chemin_atelier):
    doc = yaml.safe_load(API.read_text(encoding="utf-8"))
    try:
        valider_openapi(doc)
        controler("API-001", "Document OpenAPI 3.1 valide (openapi-spec-validator)", True, "OK")
    except Exception as exc:  # noqa: BLE001 — on consigne l'erreur exacte
        controler("API-001", "Document OpenAPI 3.1 valide (openapi-spec-validator)", False, f"{type(exc).__name__}: {exc}")
    controler("API-002", "Version OpenAPI 3.1.0", doc.get("openapi") == "3.1.0", doc.get("openapi"))

    methodes = {"get", "post", "put", "patch", "delete"}
    ops = [(p, m, o) for p, item in doc["paths"].items() for m, o in item.items() if m in methodes]
    controler("API-003", "53 chemins", len(doc["paths"]) == 53, len(doc["paths"]))
    controler("API-004", "63 opérations", len(ops) == 63, len(ops))
    ids = [o["operationId"] for _, _, o in ops]
    controler("API-005", "operationId uniques", len(ids) == len(set(ids)), [i for i in ids if ids.count(i) > 1])
    controler("API-006", "Statut PROPOSED partout (document et opérations)",
              doc["info"].get("x-status") == "PROPOSED" and all(o.get("x-status") == "PROPOSED" for _, _, o in ops), "")
    controler("API-007", "Aucune syntaxe Express :param dans les chemins", not any(":" in p for p in doc["paths"]), "")

    sans_securite = [f"{m.upper()} {p}" for p, m, o in ops if not o.get("security") and p != "/api/v1/health"]
    controler("API-008", "Toute opération (hors santé) exige une sécurité", not sans_securite, sans_securite)

    params_manquants = []
    for p, m, o in ops:
        attendus = set(re.findall(r"{([^}]+)}", p))
        declares = {x["name"] for x in o.get("parameters", []) if isinstance(x, dict) and x.get("in") == "path"}
        if attendus != declares:
            params_manquants.append(f"{m.upper()} {p}: {sorted(attendus)} != {sorted(declares)}")
    controler("API-009", "Paramètres de chemin déclarés exactement", not params_manquants, params_manquants)

    integration = [(p, m, o) for p, m, o in ops if p.startswith("/api/v1/integration/")]
    controler("API-010", "4 opérations d'intégration inter-blocs", len(integration) == 4, [p for p, _, _ in integration])
    defauts = []
    for p, m, o in integration:
        portee = "comm.integration." + p.rsplit("/", 1)[1]
        if o["security"] != [{"oauth2": [portee]}]:
            defauts.append(f"{p}: sécurité {o['security']}")
        if {"$ref": "#/components/parameters/IdempotencyKeyRequired"} not in o["parameters"]:
            defauts.append(f"{p}: Idempotency-Key non obligatoire")
    controler("API-011", "Intégration : portée Keycloak dédiée et Idempotency-Key obligatoire", not defauts, defauts)

    utilisateur_avec_service = [f"{m.upper()} {p}" for p, m, o in ops
                                if not p.startswith("/api/v1/integration/") and any("oauth2" in s for s in o.get("security", []))]
    controler("API-012", "Un jeton de service n'ouvre aucune route utilisateur", not utilisateur_avec_service, utilisateur_avec_service)

    schemas = doc["components"]["schemas"]
    jeton = schemas["CallToken"]["properties"]
    controler("API-013", "Jeton d'appel : audioOnly = true imposé", jeton.get("audioOnly") == {"const": True}, jeton.get("audioOnly"))
    controler("API-014", "Session d'appel : media = AUDIO imposé", schemas["CallSession"]["properties"].get("media") == {"const": "AUDIO"}, "")
    controler("API-015", "Jeton Push en écriture seule", schemas["RegisterPushDevice"]["properties"]["token"].get("writeOnly") is True, "")
    controler("API-016", "Pièces jointes : aucun type VIDEO", "VIDEO" not in json.dumps(schemas["AttachmentUploadRequest"]), "")
    sms = schemas["IntegrationSmsRequest"]
    controler("API-017", "SMS d'intégration : numéro explicite réservé à purpose=OTP",
              any(b.get("properties", {}).get("purpose") == {"const": "OTP"} and "phone" in b.get("required", []) for b in sms.get("anyOf", [])), "")
    controler("API-018", "Temps réel /realtime décrit (rooms user:/org:, sendGuard)",
              doc.get("x-realtime", {}).get("rooms") == ["user:<userId>", "org:<organizationId>"] and "sendGuard" in doc.get("x-realtime", {}), "")

    # Les corps d'intégration acceptent EXACTEMENT ce qu'envoie l'adaptateur V1.
    exemples_v1 = {
        "IntegrationNotificationRequest": {"userIds": ["7f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b"], "organizationIds": [], "type": "CONTACT_MESSAGE_NEW",
                                           "title": "Nouveau message", "body": None, "channels": ["IN_APP", "PUSH"], "link": None,
                                           "payload": None, "push": None, "dedupeKey": "contact:42"},
        "IntegrationSmsRequest": {"userId": None, "phone": "+243810000000", "text": "Votre code : 123456", "purpose": "OTP", "organizationIds": []},
        "IntegrationDirectoryRequest": {"full": False, "organizations": [{"id": "org-1", "name": "Coop", "type": "COOPERATIVE", "countryCode": "CD", "province": None, "status": "ACTIVE"}],
                                        "users": [{"id": "7f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b", "firstName": "A", "lastName": "B", "locale": "fr",
                                                   "countryCode": "CD", "status": "ACTIVE", "phone": None, "memberships": [{"organizationId": "org-1", "roles": ["MEMBER"]}]}]},
        "IntegrationConversationRequest": {"subjectType": "V1.COOPERATIVE", "subjectId": "coop-1", "participantOrgIds": ["org-1", "org-2"], "initiatorUserId": None},
    }
    refus_v1 = {
        "IntegrationSmsRequest": {"userId": None, "phone": "+243810000000", "text": "Alerte", "purpose": "ALERT"},
        "IntegrationConversationRequest": {"subjectType": "cooperative", "subjectId": "coop-1", "participantOrgIds": ["org-1"]},
    }
    # Les composants OpenAPI deviennent une ressource JSON Schema adressable (urn:com-api).
    registre = Registry().with_resource("urn:com-api", Resource.from_contents({"components": {"schemas": schemas}},
                                                                               default_specification=DRAFT202012))
    def valideur(nom):
        return Draft202012Validator({"$ref": f"urn:com-api#/components/schemas/{nom}"}, registry=registre, format_checker=FormatChecker())
    for nom, corps in exemples_v1.items():
        erreurs = [e.message for e in valideur(nom).iter_errors(corps)]
        controler(f"API-V1-OK-{nom}", f"{nom} : le corps envoyé par l'adaptateur V1 est accepté", not erreurs, erreurs)
    for nom, corps in refus_v1.items():
        erreurs = [e.message for e in valideur(nom).iter_errors(corps)]
        controler(f"API-V1-KO-{nom}", f"{nom} : corps hors règle refusé", bool(erreurs), erreurs[:2])

    # Parité avec l'atelier (source) : mêmes chemins, mêmes méthodes.
    if chemin_atelier:
        atelier = charger(chemin_atelier)
        norm = lambda p: re.sub(r":([A-Za-z]+)", r"{\1}", p)  # noqa: E731
        source = {(norm(p), m) for p, item in atelier["paths"].items() for m in item if m in methodes}
        cible = {(p, m) for p, m, _ in ops}
        controler("API-PARITY-001", "Parité exacte avec l'atelier (chemins x méthodes)", source == cible,
                  f"manquants={sorted(source - cible)} ; en trop={sorted(cible - source)}")
        controler("API-PARITY-002", "Atelier : 53 chemins / 63 opérations", len(atelier["paths"]) == 53 and len(source) == 63,
                  f"{len(atelier['paths'])} / {len(source)}")
    return {"paths": len(doc["paths"]), "operations": len(ops)}


# ---------------------------------------------------------------------------
# 2. Événements
# ---------------------------------------------------------------------------
def verifier_evenements():
    catalogue = charger(EVT / "event-catalog.json")
    schema_catalogue = charger(EVT / "schemas" / "event-catalog-add-com-01.schema.json")
    payloads = charger(EVT / "schemas" / "payloads-com.schema.json")
    enveloppe = charger(CANON / "schemas" / "envelope.schema.json")

    registre = Registry()
    meta_ko = []
    schemas_evt = sorted((EVT / "schemas" / "events").glob("*.schema.json"))
    for chemin in [CANON / "schemas" / "envelope.schema.json", EVT / "schemas" / "payloads-com.schema.json", *schemas_evt]:
        s = charger(chemin)
        try:
            Draft202012Validator.check_schema(s)
            registre = registre.with_resource(s["$id"], Resource.from_contents(s))
        except Exception as exc:  # noqa: BLE001
            meta_ko.append(f"{chemin.name}: {exc}")
    controler("EVT-META-001", "Schémas JSON Schema 2020-12 valides (enveloppe canonique incluse)", not meta_ko, meta_ko)

    types = sorted(e["eventType"] for e in catalogue["events"])
    controler("EVT-STR-001", "Les 7 événements comm.*.v1 exactement", types == EVENEMENTS_ATTENDUS, types)
    controler("EVT-STR-002", "7 schémas et 7 exemples", len(schemas_evt) == 7 and len(list((EVT / "examples").glob("*.json"))) == 7, "")
    erreurs_cat = [e.message for e in Draft202012Validator(schema_catalogue).iter_errors(catalogue)]
    controler("EVT-CAT-001", "Catalogue valide selon son schéma dérivé du canonique", not erreurs_cat, erreurs_cat[:5])
    controler("EVT-CAT-002", "Catalogue en statut PROPOSED, compatibilité BACKWARD",
              catalogue["status"] == "PROPOSED" and all(e["status"] == "PROPOSED" and e["compatibility"] == "BACKWARD" for e in catalogue["events"]), "")
    controler("EVT-CAT-003", "Producteur unique CORE-COM-01", {e["producer"] for e in catalogue["events"]} == {"CORE-COM-01"}, "")

    interdits = sorted({k for d in parcourir(payloads["$defs"]) for k in d.get("properties", {}) if k in CHAMPS_INTERDITS})
    controler("EVT-PII-001", "Aucun champ de donnée personnelle ou secret dans les payloads", not interdits, interdits)
    fermes = [n for n, d in payloads["$defs"].items() if d.get("additionalProperties") is not False]
    controler("EVT-PII-002", "Payloads fermés (additionalProperties: false)", not fermes, fermes)
    controler("EVT-ENV-001", "Enveloppe canonique sans tenantId", enveloppe.get("x-tenant-id") is False and "tenantId" not in enveloppe["properties"], "")

    for e in catalogue["events"]:
        t = e["eventType"]
        schema = charger(EVT / e["schema"])
        exemple = charger(EVT / e["example"])
        v = Draft202012Validator(schema, registry=registre, format_checker=FormatChecker())
        erreurs = [x.message for x in v.iter_errors(exemple)]
        controler(f"EVT-EX-{t}", f"{t} : exemple valide (enveloppe canonique + payload)", not erreurs, erreurs[:3])
        definition = payloads["$defs"][e["payloadDefinition"]]
        champs = set(definition["properties"])
        partition = e["partitionKey"].split(".", 1)[1]
        idem = e["idempotencyKey"].split(" + ")
        controler(f"EVT-KEY-{t}", f"{t} : clés de partition et d'idempotence résolubles",
                  partition in champs and idem[0] in champs and re.match(r"^[A-Z]+$", idem[1]) is not None, e["partitionKey"] + " / " + e["idempotencyKey"])
        controler(f"EVT-KEY-EX-{t}", f"{t} : clés de l'exemple conformes aux formules",
                  exemple["partitionKey"] == str(exemple["payload"][partition]) and exemple["idempotencyKey"] == f"{exemple['payload'][idem[0]]}:{idem[1]}", "")
        controler(f"EVT-STREAM-{t}", f"{t} : nom de stream conforme", re.match(r"^core-mesh\.comm\.[a-z_]+\.v1$", e["stream"]) is not None, e["stream"])

    negatifs = charger(EVT / "tests" / "negative-cases.json")["cases"]
    non_rejetes = []
    resultats = []
    for cas in negatifs:
        schema = charger(EVT / cas["targetSchema"])
        erreurs = list(Draft202012Validator(schema, registry=registre, format_checker=FormatChecker()).iter_errors(cas["document"]))
        resultats.append({"id": cas["id"], "event": cas["event"], "description": cas["description"], "rejete": bool(erreurs)})
        if not erreurs:
            non_rejetes.append(cas["id"])
    controler("EVT-NEG-001", f"{len(negatifs)} cas négatifs tous rejetés", len(negatifs) >= 30 and not non_rejetes, non_rejetes)
    (RACINE / "evidence").mkdir(exist_ok=True)
    (RACINE / "evidence" / "negative-results.json").write_text(json.dumps(resultats, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    return {"events": len(types), "negativeCases": len(negatifs)}


# ---------------------------------------------------------------------------
# 3. DDL et 4. scellement
# ---------------------------------------------------------------------------
def verifier_ddl_et_scellement():
    if PREUVE_DDL.is_file():
        preuve = charger(PREUVE_DDL)
        controler("DDL-PROOF-001", "Preuve PostgreSQL du DDL entièrement PASS", preuve["fail"] == 0 and preuve["pass"] == preuve["total"],
                  f"{preuve['pass']}/{preuve['total']} — {preuve['moteur']}")
    else:
        controler("DDL-PROOF-001", "Preuve PostgreSQL du DDL présente", False, "lancer tools/prove-ddl.mjs")

    ok, total, ecarts = verifier_manifeste(CONTRATS / "MANIFEST.sha256", CONTRATS)
    controler("SEAL-CONTRACTS", "contracts/MANIFEST.sha256 intact (aucun contrat scellé modifié)", ok == total, f"{ok}/{total} ; écarts={ecarts}")
    # Dépôt historique : manifestes sous core-mesh/evidence/lots ; dépôt unifié
    # (2026-12-15) : sous evidence/lots à la racine. Les deux dispositions sont lues.
    base_lots = DEPOT / "core-mesh" if (DEPOT / "core-mesh" / "evidence" / "lots").is_dir() else DEPOT
    for nom, (attendu, total_attendu) in SCELLEMENT_ATTENDU.items():
        ok, total, ecarts = verifier_manifeste(base_lots / "evidence" / "lots" / nom, base_lots)
        controler(f"SEAL-{nom}", f"{nom} : état scellé documenté inchangé ({attendu}/{total_attendu})",
                  (ok, total) == (attendu, total_attendu), f"{ok}/{total} ; écarts={ecarts}")


def main():
    parseur = argparse.ArgumentParser()
    parseur.add_argument("--atelier", help="openapi.json de l'atelier source, pour le contrôle de parité")
    args = parseur.parse_args()
    bilan_api = verifier_openapi(args.atelier)
    bilan_evt = verifier_evenements()
    verifier_ddl_et_scellement()
    echecs = [c for c in controles if c["resultat"] == "FAIL"]
    sortie = {
        "reference": "CORE-COM-ADD-01", "statut": "PROPOSED",
        "genereLe": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "api": bilan_api, "evenements": bilan_evt,
        "total": len(controles), "pass": len(controles) - len(echecs), "fail": len(echecs), "controles": controles,
    }
    (RACINE / "evidence" / "verification.json").write_text(json.dumps(sortie, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"CORE-COM-ADD-01 : {sortie['pass']}/{sortie['total']} contrôles PASS")
    for e in echecs:
        print(f"  FAIL {e['id']} — {e['controle']} — {e['details'][:300]}")
    sys.exit(1 if echecs else 0)


if __name__ == "__main__":
    main()
