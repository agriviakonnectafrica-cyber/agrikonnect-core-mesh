# -*- coding: utf-8 -*-
"""Générateur déterministe de l'OpenAPI 3.1 de CORE-COM-ADD-02.

Source unique : le contrat que COMP-05 sert réellement
(`apps/core-com-01/backend/src/docs/openapi.json`, OpenAPI 3.0.3, tenu aligné
sur les routes montées par `npm run check:contracts`). Ce script le traduit en
OpenAPI 3.1, SANS inventer de route :
  - chemins Express `:id` → paramètres OpenAPI `{id}` ;
  - `nullable: true` (3.0) → type union avec "null" (3.1 / JSON Schema 2020-12) ;
  - operationId stable (méthode + chemin) quand la source n'en donne pas ;
  - marquage `x-core-contract: CORE-COM-ADD-02` et statut PROPOSED.

Rejouer deux fois produit un fichier identique octet pour octet.
Usage : python tools/generate_add_com_02.py
"""
from pathlib import Path
import copy
import json
import re

import yaml

ICI = Path(__file__).resolve().parent
RACINE = ICI.parent
DEPOT = RACINE.parent.parent
SOURCE = DEPOT / "apps" / "core-com-01" / "backend" / "src" / "docs" / "openapi.json"
SORTIE = RACINE / "CORE-API-CONTRACTS-ADD-COM-02" / "openapi" / "core-com-01.add-02.openapi.yaml"
METHODES = ("get", "post", "put", "patch", "delete")


def chemin_openapi(chemin: str) -> str:
    """`/calls/:id/accept` → `/calls/{id}/accept`."""
    return re.sub(r":([A-Za-z_][A-Za-z0-9_]*)", r"{\1}", chemin)


def operation_id(methode: str, chemin: str) -> str:
    """Identifiant stable et lisible : `post_messaging_conversations_id_messages`."""
    morceaux = [m.strip("{}") for m in chemin.replace("/api/v1/", "").split("/") if m]
    return re.sub(r"[^A-Za-z0-9_]", "_", "_".join([methode] + morceaux))


def vers_31(noeud):
    """Convertit récursivement les mots-clés 3.0 incompatibles avec JSON Schema 2020-12."""
    if isinstance(noeud, list):
        return [vers_31(x) for x in noeud]
    if not isinstance(noeud, dict):
        return noeud
    sortie = {k: vers_31(v) for k, v in noeud.items()}
    if sortie.pop("nullable", False) is True:
        t = sortie.get("type")
        if isinstance(t, str):
            sortie["type"] = [t, "null"]
        elif isinstance(t, list) and "null" not in t:
            sortie["type"] = t + ["null"]
    # `example` (3.0) devient `examples` (tableau) dans les schémas 3.1.
    if "example" in sortie and ("type" in sortie or "$ref" in sortie or "properties" in sortie):
        sortie["examples"] = [sortie.pop("example")]
    return sortie


def generer() -> dict:
    source = json.loads(SOURCE.read_text(encoding="utf-8"))
    doc = {
        "openapi": "3.1.0",
        "info": {
            "title": "CORE-COM-01 (COMP-05) — révision additive CORE-COM-ADD-02",
            "version": "2.0.0-add02",
            "description": (
                "Contrat de COMP-05 après la révision CORE-COM-ADD-02 : messagerie, appels audio seuls "
                "(aucune vidéo) et push. Modules statuts et SMS retirés (tables gelées, SMS sortants "
                "transférés à COMP-06 / CORE-INT-01). Généré depuis le contrat servi par l'application ; "
                "révise CORE-COM-ADD-01 sans le modifier."
            ),
            "x-status": "PROPOSED",
            "x-core-contract": "CORE-COM-ADD-02",
            "x-revises": "CORE-COM-ADD-01",
        },
        "servers": [{"url": "/", "description": "Préfixe /api/v1 inclus dans chaque chemin"}],
        "security": [{"bearerAuth": []}],
        "tags": source.get("tags", []),
        "paths": {},
        "components": vers_31(copy.deepcopy(source.get("components", {}))),
    }
    for chemin in sorted(source["paths"]):
        cible = chemin_openapi(chemin)
        item = {}
        for methode in METHODES:
            op = source["paths"][chemin].get(methode)
            if op is None:
                continue
            op = vers_31(copy.deepcopy(op))
            # Écart du contrat servi (constaté le 2026-12-16) : certaines opérations
            # ne déclarent pas le paramètre présent dans leur chemin. La route Express
            # le porte bien ; on le déclare ici, marqué, sans rien changer d'autre.
            declares = {p.get("name") for p in op.get("parameters", []) if p.get("in") == "path"}
            for nom in re.findall(r"{([^}]+)}", cible):
                if nom not in declares:
                    op.setdefault("parameters", []).insert(0, {
                        "name": nom, "in": "path", "required": True, "schema": {"type": "string"},
                        "x-completed-by": "CORE-COM-ADD-02",
                    })
            op["summary"] = f"{methode.upper()} {cible}"
            op.setdefault("operationId", operation_id(methode, cible))
            op["x-status"] = "PROPOSED"
            op["x-core-contract"] = "CORE-COM-ADD-02"
            item[methode] = op
        doc["paths"][cible] = item
    return doc


def main() -> None:
    doc = generer()
    SORTIE.parent.mkdir(parents=True, exist_ok=True)
    texte = yaml.safe_dump(doc, allow_unicode=True, sort_keys=False, width=120)
    SORTIE.write_text(texte, encoding="utf-8", newline="\n")
    n_ops = sum(len(v) for v in doc["paths"].values())
    print(f"OpenAPI 3.1 écrit : {len(doc['paths'])} chemins, {n_ops} opérations → {SORTIE.relative_to(RACINE)}")


if __name__ == "__main__":
    main()
