#!/usr/bin/env python3
"""COMP-NUMEROTATION-001 : alignement de la numérotation des composants CORE-MESH.

Les contrats scellés des phases 2 à 4 utilisaient une numérotation HISTORIQUE ;
la directive « Stabilisation unifiée » impose la numérotation officielle :

    | Composant | Historique   | Officielle |
    |-----------|--------------|------------|
    | CORE-OBS  | COMP-06      | COMP-01    |
    | CORE-MDM  | COMP-04      | COMP-02    |
    | CORE-EVT  | COMP-01/02   | COMP-03    |
    | CORE-PAY  | COMP-03      | COMP-04    |
    | CORE-COM  | (absent)     | COMP-05    |
    | CORE-INT  | COMP-05      | COMP-06    |

Une substitution aveugle serait fausse (COMP-05 historique = INT, officiel =
COM). Chaque remplacement est donc CONTEXTUEL : fichier précis, ligne précise,
texte exact attendu. Le script :
  1. vérifie que chaque texte attendu existe exactement le nombre de fois prévu
     (sinon il s'arrête sans rien écrire) ;
  2. écrit les fichiers ;
  3. imprime, pour chaque fichier, l'empreinte SHA-256 avant / après (table
     de correspondance pour les manifestes de lots scellés, qui ne sont PAS
     réécrits : ils restent la preuve de ce qui a été livré à l'époque).

Usage : python3 infra/scripts/renumeroter_comp_001.py [--appliquer]
Sans --appliquer : contrôle à blanc (aucune écriture).
"""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

RACINE = Path(__file__).resolve().parents[2]

EVT = ('COMP-01 / COMP-02', 'COMP-03')
PAY = ('COMP-03', 'COMP-04')
MDM = ('COMP-04', 'COMP-02')
INT = ('COMP-05', 'COMP-06')
OBS = ('COMP-06', 'COMP-01')


def gabarit(prefixe: str, suffixe: str, paire: tuple[str, str]) -> tuple[str, str]:
    """Remplacement exact « préfixe + ancien + suffixe » → « préfixe + nouveau + suffixe »."""
    return prefixe + paire[0] + suffixe, prefixe + paire[1] + suffixe


# (fichier, [(ancien, nouveau, occurrences attendues)])
PLAN: list[tuple[str, list[tuple[str, str, int]]]] = []


def ajouter(fichier: str, *remplacements: tuple[str, str, int]) -> None:
    PLAN.append((fichier, list(remplacements)))


# --- Contrats d'API (phase 3) : en-têtes OpenAPI x-component -------------------
OA = 'contracts/CORE-API-CONTRACTS-001/openapi/'
for nom, paire in [('core-evt-01', EVT), ('core-evt-02', EVT), ('core-pay-01', PAY),
                   ('core-mdm-01', MDM), ('core-mdm-02', MDM), ('core-int-01', INT),
                   ('core-obs-01', OBS)]:
    ajouter(f'{OA}{nom}.openapi.yaml', (*gabarit('  x-component: ', '\n', paire), 1))
ajouter(f'{OA}core-pay-02.openapi.yaml',
        (*gabarit('  x-component: ', '\n', PAY), 1),
        ('PENDING_APPROVAL avec COMP-02.', 'PENDING_APPROVAL avec COMP-03 (relais d’événements).', 1))
# Copie servie par le service OBS : doit rester identique au contrat.
ajouter('services/core-obs-01/core-obs-01.openapi.yaml', (*gabarit('  x-component: ', '\n', OBS), 1))

# --- Document des contrats d'API et son générateur ----------------------------
ajouter('contracts/CORE-API-CONTRACTS-001/CORE-API-CONTRACTS-001.md',
        ('Base `AGRIKONNECT_DB_02` ; composant `COMP-01 / COMP-02`.', 'Base `AGRIKONNECT_DB_02` ; composant `COMP-03`.', 2),
        ('Base `AGRIKONNECT_DB_01` ; composant `COMP-03`.', 'Base `AGRIKONNECT_DB_01` ; composant `COMP-04`.', 2),
        ('Base `AGRIKONNECT_DB_01` ; composant `COMP-04`.', 'Base `AGRIKONNECT_DB_01` ; composant `COMP-02`.', 2),
        ('Base `AGRIKONNECT_DB_02` ; composant `COMP-05`.', 'Base `AGRIKONNECT_DB_02` ; composant `COMP-06`.', 1),
        ('Base `AGRIKONNECT_DB_01` ; composant `COMP-06`.', 'Base `AGRIKONNECT_DB_01` ; composant `COMP-01`.', 1))
ajouter('contracts/tools/api_model.py',
        ('"component": "COMP-01 / COMP-02"', '"component": "COMP-03"', 2),
        ('"database": "AGRIKONNECT_DB_01", "component": "COMP-03"', '"database": "AGRIKONNECT_DB_01", "component": "COMP-04"', 2),
        ('"database": "AGRIKONNECT_DB_01", "component": "COMP-04"', '"database": "AGRIKONNECT_DB_01", "component": "COMP-02"', 2),
        ('"database": "AGRIKONNECT_DB_02", "component": "COMP-05"', '"database": "AGRIKONNECT_DB_02", "component": "COMP-06"', 1),
        ('"database": "AGRIKONNECT_DB_01", "component": "COMP-06"', '"database": "AGRIKONNECT_DB_01", "component": "COMP-01"', 1))

# --- Conception physique (phase 2) et son générateur ---------------------------
PD = 'phase2/CORE-PHYSICAL-DESIGN-001/'
for dossier, paire in [('01-core-event-registry', EVT), ('02-core-event-relay', EVT),
                       ('03-core-payment-connector', PAY), ('05-core-reference-data', MDM),
                       ('06-core-identifier-mapping', MDM), ('07-core-external-integration', INT),
                       ('08-core-audit-event', OBS)]:
    ajouter(f'{PD}{dossier}/CORE-PHYSICAL-DESIGN-001.md', (*gabarit('| Composant | ', ' |', paire), 1))
ajouter(f'{PD}04-core-payment-webhook/CORE-PHYSICAL-DESIGN-001.md',
        (*gabarit('| Composant | ', ' |', PAY), 1),
        ('PENDING_APPROVAL avec COMP-02.', 'PENDING_APPROVAL avec COMP-03 (relais d’événements).', 1),
        ('| COMP-02 | `destination_service`', '| COMP-03 | `destination_service`', 1))
ajouter('phase2/tools/model.py',
        ('"component": "COMP-01 / COMP-02"', '"component": "COMP-03"', 2),
        ('"component": "COMP-03"', '"component": "COMP-04"', 2),
        ('"component": "COMP-04"', '"component": "COMP-02"', 2),
        ('"component": "COMP-05"', '"component": "COMP-06"', 1),
        ('"component": "COMP-06"', '"component": "COMP-01"', 1),
        ('PENDING_APPROVAL avec COMP-02.', 'PENDING_APPROVAL avec COMP-03 (relais d’événements).', 1),
        ('("COMP-02", "`destination_service`', '("COMP-03", "`destination_service`', 1))

# --- Suivi du Lot 8 -------------------------------------------------------------
ajouter('CORE-LOT8-PROGRESS-001.md', ('`CORE-INT-01` (COMP-05)', '`CORE-INT-01` (COMP-06)', 1))


def appliquer_fichier(texte: str, remplacements: list[tuple[str, str, int]]) -> str:
    """Applique les remplacements DANS L'ORDRE ; chaque compte est vérifié avant.

    L'ordre compte quand un nouveau code égale un ancien d'une règle suivante
    (ex. EVT → COMP-03 puis PAY COMP-03 → COMP-04) : on passe par des jetons
    temporaires pour qu'aucune valeur déjà convertie ne soit reconvertie.
    """
    jetons = []
    for i, (ancien, nouveau, attendu) in enumerate(remplacements):
        trouve = texte.count(ancien)
        if trouve != attendu:
            raise SystemExit(f'Attendu {attendu}× « {ancien} », trouvé {trouve}× : rien n’est écrit.')
        jeton = f'\x00RENUM{i}\x00'
        texte = texte.replace(ancien, jeton)
        jetons.append((jeton, nouveau))
    for jeton, nouveau in jetons:
        texte = texte.replace(jeton, nouveau)
    return texte


def main() -> None:
    ecrire = '--appliquer' in sys.argv
    resultats = []
    nouveaux: dict[Path, str] = {}
    for relatif, remplacements in PLAN:
        chemin = RACINE / relatif
        brut = chemin.read_bytes()
        nouveau = appliquer_fichier(brut.decode('utf-8'), remplacements)
        nouveaux[chemin] = nouveau
        resultats.append({
            'fichier': relatif,
            'sha256_avant': hashlib.sha256(brut).hexdigest(),
            'sha256_apres': hashlib.sha256(nouveau.encode('utf-8')).hexdigest(),
        })
    if ecrire:
        for chemin, contenu in nouveaux.items():
            chemin.write_bytes(contenu.encode('utf-8'))
    print(json.dumps({'mode': 'APPLIQUÉ' if ecrire else 'CONTRÔLE À BLANC', 'fichiers': resultats}, indent=2, ensure_ascii=False))


if __name__ == '__main__':
    main()
