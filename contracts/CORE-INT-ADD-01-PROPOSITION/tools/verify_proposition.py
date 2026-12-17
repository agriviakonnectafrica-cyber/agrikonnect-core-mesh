"""
Vérificateur de la proposition CORE-INT-ADD-01 (NON APPLIQUÉE).

Prouve, sans rien modifier :
  V1. le fichier scellé core-int-01.openapi.yaml est intact (empreinte = contracts/MANIFEST.sha256) ;
  V2. le contrat SCELLÉ refuse une exécution SMS_OUTBOUND portant sa charge (écart Q2-C) ;
  V3. la proposition accepte l'exemple, dont la charge respecte outbound-sms-request.v1 ;
  V4. additivité : toute requête valide pour le contrat scellé reste valide ;
  V5. cas négatifs (numéro en clair, texte libre, schéma inconnu, double charge…) tous refusés.

Usage (depuis ce dossier) :
  uv run --with jsonschema==4.26.0 --with referencing==0.37.0 --with PyYAML==6.0.4 python tools/verify_proposition.py
Sortie : evidence/verification.json ; code 0 si tout passe.
"""
import copy
import hashlib
import json
import pathlib
import sys

import yaml
from jsonschema import Draft202012Validator
from referencing import Registry, Resource

ICI = pathlib.Path(__file__).resolve().parent.parent
CONTRATS = ICI.parent
SCELLE = CONTRATS / "CORE-API-CONTRACTS-001" / "openapi" / "core-int-01.openapi.yaml"
SMS = CONTRATS / "CORE-COM-ADD-02" / "schemas" / "outbound-sms-request.v1.schema.json"
PROPOSE = ICI / "proposed" / "integration-execution-create.add-01.schema.json"
EXEMPLE = ICI / "examples" / "integration-execution-create-sms.json"


def schema_scelle():
    """IntegrationExecutionCreate du contrat scellé, rendu autonome (refs → $defs)."""
    doc = yaml.safe_load(SCELLE.read_text(encoding="utf-8"))
    composants = copy.deepcopy(doc["components"]["schemas"])
    texte = json.dumps(composants).replace("#/components/schemas/", "#/$defs/")
    defs = json.loads(texte)
    racine = copy.deepcopy(defs["IntegrationExecutionCreate"])
    racine["$schema"] = "https://json-schema.org/draft/2020-12/schema"
    racine["$defs"] = defs
    return racine


def main():
    controles = []

    def controle(nom, ok, detail=""):
        controles.append({"controle": nom, "ok": bool(ok), "detail": detail})

    # V1 — empreinte du scellé.
    attendu = next(
        (l.split()[0] for l in (CONTRATS / "MANIFEST.sha256").read_text(encoding="utf-8").splitlines()
         if l.strip().endswith("CORE-API-CONTRACTS-001/openapi/core-int-01.openapi.yaml")),
        None,
    )
    reel = hashlib.sha256(SCELLE.read_bytes()).hexdigest()
    controle("V1 scellé intact", attendu == reel, f"sha256 {reel[:16]}…")

    sms = json.loads(SMS.read_text(encoding="utf-8"))
    registre = Registry().with_resource(sms["$id"], Resource.from_contents(sms))
    propose = json.loads(PROPOSE.read_text(encoding="utf-8"))
    v_propose = Draft202012Validator(propose, registry=registre)
    v_scelle = Draft202012Validator(schema_scelle())
    exemple = json.loads(EXEMPLE.read_text(encoding="utf-8"))

    # V2 — le scellé refuse la charge (preuve de l'écart).
    erreurs_scelle = [e.message for e in v_scelle.iter_errors(exemple)]
    controle("V2 scellé refuse la charge SMS", len(erreurs_scelle) > 0, "; ".join(erreurs_scelle)[:200])

    # V3 — la proposition accepte l'exemple.
    erreurs = [e.message for e in v_propose.iter_errors(exemple)]
    controle("V3 proposition accepte l'exemple", not erreurs, "; ".join(erreurs)[:200])

    # V4 — additivité : une requête scellée valide (sans charge) reste valide.
    sans_charge = {k: v for k, v in exemple.items() if k not in ("payloadSchema", "payload")}
    sans_charge["requestingService"] = "CORE-PAY-01"
    controle("V4a requête scellée valide pour le scellé", not list(v_scelle.iter_errors(sans_charge)))
    controle("V4b requête scellée valide pour la proposition", not list(v_propose.iter_errors(sans_charge)))

    # V5 — cas négatifs.
    def variante(modif):
        d = copy.deepcopy(exemple)
        modif(d)
        return d

    negatifs = {
        "numéro en clair dans la charge": variante(lambda d: d["payload"].update(phone="+243810000000")),
        "texte libre dans la charge": variante(lambda d: d["payload"].update(text="Bonjour Awa")),
        "destinataire non opaque": variante(lambda d: d["payload"].update(recipientRef="+243810000000")),
        "paramètre trop long": variante(lambda d: d["payload"]["parameters"].update(callerRef="x" * 65)),
        "schéma de charge inconnu": variante(lambda d: d.update(payloadSchema="https://pirate.example/s.json")),
        "charge sans payloadSchema": variante(lambda d: d.pop("payloadSchema")),
        "payload ET payloadRef": variante(lambda d: d.update(payloadRef="pld_ABCDEFGHIJKLMNOP")),
        "payloadSchema sans charge": variante(lambda d: d.pop("payload")),
        "service demandeur incohérent": variante(lambda d: d.update(requestingService="CORE-PAY-01")),
        "champ inconnu dans l'enveloppe": variante(lambda d: d.update(smsBody="Bonjour")),
        "payloadRef mal formée": variante(lambda d: (d.pop("payload"), d.update(payloadRef="ref-libre"))),
    }
    for nom, instance in negatifs.items():
        controle(f"V5 refusé : {nom}", list(v_propose.iter_errors(instance)))
    # La variante payloadRef valide est acceptée.
    ref_ok = variante(lambda d: (d.pop("payload"), d.update(payloadRef="pld_ABCDEFGHIJKLMNOP")))
    controle("V5 accepté : variante payloadRef", not list(v_propose.iter_errors(ref_ok)))

    sortie = ICI / "evidence"
    sortie.mkdir(exist_ok=True)
    bilan = {
        "proposition": "CORE-INT-ADD-01",
        "statut": "PROPOSED — NON APPLIQUÉE",
        "controles": controles,
        "reussis": sum(c["ok"] for c in controles),
        "total": len(controles),
    }
    (sortie / "verification.json").write_text(json.dumps(bilan, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for c in controles:
        print(("OK  " if c["ok"] else "KO  ") + c["controle"])
    print(f"{bilan['reussis']}/{bilan['total']} contrôles")
    return 0 if bilan["reussis"] == bilan["total"] else 1


if __name__ == "__main__":
    sys.exit(main())
