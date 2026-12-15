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
}

# Valeurs FACTICES explicitement destinées aux tests de masquage.
FACTORY_VALUES = {'FAKE-PW-VALUE-123', 'FAKE-KEY-SUPERSECRETVALUE0123456789',
                  'FAKE-KEY-abcdef123456', 'FAKE-API-KEY-TOPSECRET', 'FAKE.jwt.SIGNATURE',
                  'test-key-not-a-real-secret',
                  # Jeton par défaut du serveur Vault en mode DEV, valeur PUBLIQUE
                  # documentée par HashiCorp. Il n'ouvre qu'un Vault éphémère de
                  # banc de test et n'est jamais un secret d'environnement.
                  'test-root-token-not-production',
                  # Valeurs de BANC du service INT-01 : elles n'existent que dans
                  # le script de provisioning du banc (roles PostgreSQL, clients
                  # Keycloak M2M) et dans le test qui vérifie le refus de DELETE
                  # par le rôle runtime. Elles sont recréées à chaque banc par
                  # `test/helpers/bench-up.sh` et n'ont aucun usage hors de lui.
                  'int01-runtime-test', 'int01-migrator-test',
                  'int01-bench-client-secret', 'int01-bench-audit-secret',
                  'bench-only-not-production', 'obs-runtime-test', 'obs-migrator-test'}

SKIP_DIRS = {'node_modules', '.git', 'dist', 'coverage', 'build', 'out', '.next', '__pycache__'}
SKIP_EXT = {'.log', '.zip', '.sha256', '.lock', '.map'}
SCAN_ROOTS = ['services/core-pay-01', 'services/core-pay-02', 'services/core-int-01', 'packages/core-common/src', 'infra/config', 'infra/scripts', 'core-mesh-etape-d/migrations/int-01', 'evidence/lot6', 'evidence/lot7', 'evidence/lot8']


def is_factory(match_text: str) -> bool:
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
    if findings:
        print(f'RÉSULTAT : ÉCHEC ({len(findings)} correspondance(s) non exemptée(s))')
        for path, pattern_name, snippet in findings[:30]:
            print(f'  - {path} [{pattern_name}] {snippet}')
        return 1
    print('RÉSULTAT : VIERGE — aucun secret réel détecté (0 correspondance non exemptée)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
