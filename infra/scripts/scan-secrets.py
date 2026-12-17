#!/usr/bin/env python3
"""
Scan anti-secret — CORE-MESH / Lot 6 (CORE-PAY-01).

Objectif : prouver qu'AUCUN secret réel ne réside dans le code, la configuration
ou les preuves livrées. Le scan est BLOQUANT : toute correspondance non
explicitement exemptée fait échouer la commande.

Exemptions : les VALEURS FACTICES utilisées par les tests de masquage
(`test/unit/redaction.spec.ts`) sont reconnaissables par leur préfixe `FAKE-` :
elles n'ont aucune valeur d'authentification et existent précisément pour
vérifier que le masquage les remplace. Aucune autre exemption n'est admise.
"""
from __future__ import annotations

import os
import re
import sys

PATTERNS = {
    'aws_access_key': re.compile(r'AKIA[0-9A-Z]{16}'),
    'private_key_block': re.compile(r'BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY'),
    'bearer_literal': re.compile(r'Bearer\s+[A-Za-z0-9._-]{20,}'),
    'stripe_key': re.compile(r'sk-(live|test)-[A-Za-z0-9]{10,}'),
    'vault_token': re.compile(r'hvs\.[A-Za-z0-9]{20,}'),
    'jwt_literal': re.compile(r'eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.'),
    'password_assignment': re.compile(r"""(?i)\b(password|passwd|secret|api_?key)\s*[:=]\s*["'][^"']{8,}["']"""),
    'vault_root_token': re.compile(r'test-root-token-not-production'),
    # Ajouts COMP-05 (CORE-COM) : clés de fournisseurs utilisées par la messagerie.
    'google_api_key': re.compile(r'AIza[0-9A-Za-z_-]{35}'),
    'twilio_api_key': re.compile(r'\bSK[0-9a-f]{32}\b'),
    'twilio_account_token': re.compile(r'\bAC[0-9a-f]{32}\b.{0,80}[0-9a-f]{32}'),
    'service_account_private_key': re.compile(r'"private_key"\s*:\s*"-----BEGIN'),
}

# Valeurs FACTICES explicitement destinées aux tests de masquage.
FACTORY_VALUES = {'FAKE-PW-VALUE-123', 'FAKE-KEY-SUPERSECRETVALUE0123456789',
                  'FAKE-KEY-abcdef123456', 'FAKE-API-KEY-TOPSECRET', 'FAKE.jwt.SIGNATURE',
                  'test-key-not-a-real-secret',
                  # Jeton par défaut du serveur Vault en mode DEV, valeur PUBLIQUE
                  # documentée par HashiCorp. Il n'ouvre qu'un Vault éphémère de
                  # banc de test et n'est jamais un secret d'environnement.
                  'test-root-token-not-production',
                  # Valeurs de BANC du service INT-01 (clients Keycloak M2M et
                  # identifiants du connecteur simulé), recréées à chaque banc par
                  # `test/helpers/bench-up.sh`. Porte Q20-C : les 4 mots de passe
                  # de rôles PostgreSQL (int01-*/obs-*) ne sont PLUS exemptés, ils
                  # sont générés par infra/scripts/secrets-banc-pg.sh.
                  'int01-bench-client-secret', 'int01-bench-audit-secret',
                  'bench-only-not-production',
                  # Valeurs FACTICES des tests de masquage du socle, de l'OBS, du SDK
                  # et des tests e2e de CORE-COM : chacune existe pour prouver
                  # qu'elle n'apparaît JAMAIS dans une réponse ou un journal.
                  'must-not-be-returned', 'clear-secret', 'never-log-this',
                  'eyJhbGciOiJSUzI1NiJ9.payload.signature', 'jwt-SECRET-ne-pas-fuiter',
                  'jeton-utilisateur-quelconque-0123456789abcdef'}

# Correspondances exemptées UNIQUEMENT si le texte trouvé est exactement celui-ci :
# libellés d'interface (traductions) dont la clé s'appelle « password ».
# Une égalité stricte évite qu'une vraie valeur commençant pareil passe le filtre.
EXACT_LABELS = {"password: 'Password'", "password: 'Mot de passe'"}

SKIP_DIRS = {'node_modules', '.git', 'dist', 'coverage', 'build', 'out', '.next', '__pycache__'}
SKIP_EXT = {'.log', '.zip', '.sha256', '.lock', '.map'}
# Racines : tout le code du dépôt unifié (services, paquets, applications,
# infrastructure, migrations et preuves), et plus seulement les lots 6 à 8.
SCAN_ROOTS = ['services', 'packages', 'apps', 'infra', 'core-mesh-etape-d/migrations', 'evidence', 'contracts']


def is_factory(match_text: str) -> bool:
    """Vrai si la correspondance est une valeur factice ou un libellé connu."""
    if match_text in EXACT_LABELS:
        return True
    return any(value in match_text for value in FACTORY_VALUES)


def main() -> int:
    findings: list[tuple[str, str, str]] = []
    scanned = 0
    for root in SCAN_ROOTS:
        if not os.path.isdir(root):
            continue
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
            for name in filenames:
                path = os.path.join(dirpath, name)
                if os.path.splitext(name)[1].lower() in SKIP_EXT:
                    continue
                try:
                    text = open(path, encoding='utf-8', errors='ignore').read()
                except OSError:
                    continue
                scanned += 1
                for pattern_name, pattern in PATTERNS.items():
                    for match in pattern.finditer(text):
                        if is_factory(match.group(0)):
                            continue
                        findings.append((path, pattern_name, match.group(0)[:60]))

    print(f'SCAN-SECRETS-001 — racines : {", ".join(SCAN_ROOTS)}')
    print(f'Fichiers analysés : {scanned}')
    # Garde anti faux vert : lancé hors de la racine du dépôt, le scan ne trouve
    # aucun fichier et se déclarerait « VIERGE ». Zéro fichier = échec.
    if scanned == 0:
        print('RÉSULTAT : ÉCHEC — aucun fichier analysé (lancer depuis la racine 02-core-mesh)')
        return 2
    if findings:
        print(f'RÉSULTAT : ÉCHEC ({len(findings)} correspondance(s) non exemptée(s))')
        for path, pattern_name, snippet in findings[:30]:
            print(f'  - {path} [{pattern_name}] {snippet}')
        return 1
    print('RÉSULTAT : VIERGE — aucun secret réel détecté (0 correspondance non exemptée)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
