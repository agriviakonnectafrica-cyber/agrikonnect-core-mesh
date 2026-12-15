#!/usr/bin/env python3
"""Provisioning du banc de test CORE-PAY-01 (Payment Connector Service).

CONTEXTE (RCA 2026-12-15, réserve R6 du PV-LOT6-001) : ce script avait été
perdu avec l'historique git du Lot 6. Sans lui, `runtime-core-pay-01.json` et
`secrets/pay-01-m2m-clients.json` n'existent pas, le service n'écoute pas sur
:13010 et la suite d'intégration passe en « skip explicite » : 40 tests verts
mais AUCUN exécuté. Il est reconstruit ici sur le modèle exact de
`provision_pay_02_test_services.py`, à partir de ce que le code et la suite de
PAY-01 attendent réellement (identifiants, scopes, chemins Vault).

Produit, pour l'environnement de test uniquement :
  - les secrets DB runtime/migrator dans Vault KV v2
    (`agrikonnect/test/core-pay-01/runtime-db`, `.../migrator-db`) ;
  - la clé fournisseur de test `agrikonnect/test/pay/testpsp#api_key`
    (valeur aléatoire ; seule la RÉFÉRENCE est en base) ;
  - la clé Transit `pay01-audit-integrity` (HMAC, non exportable) ;
  - un jeton Vault à politique minimale (`secrets/vault-token-pay-01`) ;
  - les clients Keycloak M2M `core-pay-01-api` et `core-pay-01-audit-client` ;
  - l'admission du client d'audit dans l'instance CORE-OBS-01 commune ;
  - le fichier runtime `runtime-core-pay-01.json` (port 13010).

Aucune valeur secrète n'est affichée : les secrets vont dans des fichiers 0600
sous TEST_ROOT/secrets, hors du dépôt.
"""
from __future__ import annotations

import json
import os
import secrets
import string
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

TEST_ROOT = Path(os.environ.get('TEST_ROOT', '/tmp/agrikonnect-core-mesh-test'))
VAULT = os.environ.get('VAULT_ADDR', 'http://127.0.0.1:18200')
# Jeton racine du banc : celui du Vault réellement démarré, jamais un défaut codé.
VAULT_TOKEN = os.environ.get('VAULT_TOKEN') or os.environ.get('VAULT_ROOT_TOKEN') or ''
KEYCLOAK = os.environ.get('KEYCLOAK_URL', 'http://127.0.0.1:18080')
REALM = 'agrikonnect-test'
SERVICE = 'core-pay-01'
AUDIENCE = 'core-pay-01'
TRANSIT_KEY = 'pay01-audit-integrity'
# Référence logique de la clé fournisseur : identique à la configuration TESTPSP-TN-TEST
# insérée par provision-test-postgres-pay-01.sh.
PROVIDER_SECRET_PATH = 'agrikonnect/test/pay/testpsp'
PROVIDER_SECRET_FIELD = 'api_key'


def password(n: int = 32) -> str:
    """Mot de passe aléatoire cryptographiquement sûr (lettres et chiffres)."""
    alphabet = string.ascii_letters + string.digits
    return ''.join(secrets.choice(alphabet) for _ in range(n))


def request(method, url, payload=None, token=None, form=False, vault_token=None):
    """Requête HTTP JSON (ou formulaire) ; renvoie le corps décodé ou {}."""
    data = None
    headers = {}
    if payload is not None:
        if form:
            data = urllib.parse.urlencode(payload).encode()
            headers['content-type'] = 'application/x-www-form-urlencoded'
        else:
            data = json.dumps(payload).encode()
            headers['content-type'] = 'application/json'
    if token:
        headers['authorization'] = f'Bearer {token}'
    if vault_token:
        headers['X-Vault-Token'] = vault_token
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=30) as response:
        raw = response.read().decode()
        return json.loads(raw) if raw else {}


def vault(method, path, payload=None):
    """Appel à l'API Vault avec le jeton racine du banc."""
    return request(method, f'{VAULT}/v1/{path}', payload, vault_token=VAULT_TOKEN)


def ecrire_secret(path: Path, contenu: str) -> None:
    """Écrit un fichier de secret en 0600 (jamais dans le dépôt)."""
    path.write_text(contenu)
    path.chmod(0o600)


def keycloak_admin() -> str:
    """Jeton administrateur du realm master (identifiants de BANC uniquement)."""
    return request(
        'POST',
        f'{KEYCLOAK}/realms/master/protocol/openid-connect/token',
        {
            'grant_type': 'password',
            'client_id': 'admin-cli',
            'username': os.environ.get('KEYCLOAK_ADMIN', 'admin'),
            'password': os.environ.get('KEYCLOAK_ADMIN_PASSWORD', 'admin-test-only'),
        },
        form=True,
    )['access_token']


def provision_transit_key() -> None:
    """Clé Transit dédiée à la signature d'audit de PAY-01 (idempotent)."""
    try:
        vault('POST', f'transit/keys/{TRANSIT_KEY}', {'type': 'hmac', 'key_size': 32, 'exportable': False})
    except urllib.error.HTTPError as error:
        if error.code not in (400, 409):
            raise


def provision_vault() -> tuple[str, str]:
    """Secrets DB, clé fournisseur, politique et jeton Vault de PAY-01."""
    secrets_dir = TEST_ROOT / 'secrets'
    secrets_dir.mkdir(parents=True, exist_ok=True)

    # Mots de passe DB : réutilisés au rejeu pour rester cohérents avec les rôles PG.
    db_file = secrets_dir / 'pay-01-db-passwords.json'
    if db_file.exists():
        db = json.loads(db_file.read_text())
    else:
        db = {'runtime': password(), 'migrator': password()}
        ecrire_secret(db_file, json.dumps(db, indent=2))
    vault('POST', f'secret/data/agrikonnect/test/{SERVICE}/runtime-db',
          {'data': {'username': 'core_pay_01_runtime', 'password': db['runtime']}})
    vault('POST', f'secret/data/agrikonnect/test/{SERVICE}/migrator-db',
          {'data': {'username': 'core_pay_01_migrator', 'password': db['migrator']}})

    # Clé fournisseur de test : aléatoire, conservée au rejeu, jamais affichée.
    fournisseur_file = secrets_dir / 'pay-01-provider-secret.json'
    connu = json.loads(fournisseur_file.read_text()) if fournisseur_file.exists() else {}
    cle = connu.get('testpsp') or password(48)
    ecrire_secret(fournisseur_file, json.dumps({'testpsp': cle}, indent=2))
    vault('POST', f'secret/data/{PROVIDER_SECRET_PATH}', {'data': {PROVIDER_SECRET_FIELD: cle}})

    # Politique minimale : lecture de ses seuls chemins + HMAC Transit de sa clé.
    policy = '\n'.join([
        'path "secret/data/agrikonnect/test/core-mesh/config" { capabilities = ["read"] }',
        f'path "secret/data/agrikonnect/test/{SERVICE}/*" {{ capabilities = ["read"] }}',
        f'path "secret/data/{PROVIDER_SECRET_PATH}" {{ capabilities = ["read"] }}',
        'path "secret/data/agrikonnect/test/key-usages/*" { capabilities = ["read"] }',
        'path "secret/data/agrikonnect/test/core-obs-01/m2m/core-pay-01-audit-client" { capabilities = ["read"] }',
        f'path "transit/hmac/{TRANSIT_KEY}" {{ capabilities = ["update"] }}',
        f'path "transit/keys/{TRANSIT_KEY}" {{ capabilities = ["read"] }}',
        '',
    ])
    vault('PUT', f'sys/policies/acl/{SERVICE}-test', {'policy': policy})
    jeton = vault('POST', 'auth/token/create', {
        'policies': [f'{SERVICE}-test'], 'ttl': '24h', 'renewable': True
    })['auth']['client_token']
    ecrire_secret(secrets_dir / 'vault-token-pay-01', jeton)
    return db['runtime'], db['migrator']


def provision_keycloak() -> list[str]:
    """Clients M2M de PAY-01 (API et audit), scopes exacts, jetons vérifiés."""
    secrets_dir = TEST_ROOT / 'secrets'
    m2m_file = secrets_dir / 'pay-01-m2m-clients.json'
    m2m: dict[str, str] = json.loads(m2m_file.read_text()) if m2m_file.exists() else {}

    token = keycloak_admin()
    # Scopes attendus par payment.controller.ts (@RequireScopes) et par OBS.
    clients = {
        'core-pay-01-api': ['core_pay_01.read', 'core_pay_01.operate'],
        'core-pay-01-audit-client': ['core_obs_01.ingest'],
    }
    for scope in ['core_pay_01.read', 'core_pay_01.operate', 'core_obs_01.ingest']:
        try:
            request('POST', f'{KEYCLOAK}/admin/realms/{REALM}/client-scopes', {
                'name': scope, 'protocol': 'openid-connect',
                'attributes': {'include.in.token.scope': 'true', 'display.on.consent.screen': 'false'}
            }, token=token)
        except urllib.error.HTTPError as error:
            if error.code != 409:
                raise
    scopes_existants = {
        item['name']: item['id']
        for item in request('GET', f'{KEYCLOAK}/admin/realms/{REALM}/client-scopes', token=token)
    }

    for client, scopes in clients.items():
        secret = m2m.get(client) or password(48)
        m2m[client] = secret
        # Le client d'audit vise OBS ; le client d'API vise PAY-01.
        audience = 'core-obs-01' if client.endswith('-audit-client') else AUDIENCE
        payload = {
            'clientId': client,
            'enabled': True,
            'protocol': 'openid-connect',
            'publicClient': False,
            'secret': secret,
            'serviceAccountsEnabled': True,
            'standardFlowEnabled': False,
            'directAccessGrantsEnabled': False,
            'fullScopeAllowed': False,
            'attributes': {'access.token.lifespan': '300'},
            'protocolMappers': [{
                'name': f'audience-{audience}',
                'protocol': 'openid-connect',
                'protocolMapper': 'oidc-audience-mapper',
                'config': {
                    'included.custom.audience': audience,
                    'id.token.claim': 'false',
                    'access.token.claim': 'true'
                }
            }]
        }
        try:
            request('POST', f'{KEYCLOAK}/admin/realms/{REALM}/clients', payload, token=token)
        except urllib.error.HTTPError as error:
            if error.code != 409:
                raise
        trouve = request('GET', f'{KEYCLOAK}/admin/realms/{REALM}/clients?clientId={client}', token=token)
        interne = trouve[0]['id']
        # Rejeu : resynchroniser secret et mappers (leçon R1 §5, défaut 4).
        existant = request('GET', f'{KEYCLOAK}/admin/realms/{REALM}/clients/{interne}', token=token)
        request('PUT', f'{KEYCLOAK}/admin/realms/{REALM}/clients/{interne}', {**existant, **payload}, token=token)
        # Scopes par défaut EXACTS : on retire tout, puis on pose les seuls attendus.
        for item in request('GET', f'{KEYCLOAK}/admin/realms/{REALM}/clients/{interne}/default-client-scopes', token=token):
            request('DELETE', f"{KEYCLOAK}/admin/realms/{REALM}/clients/{interne}/default-client-scopes/{item['id']}", token=token)
        for scope in scopes:
            request('PUT', f"{KEYCLOAK}/admin/realms/{REALM}/clients/{interne}/default-client-scopes/{scopes_existants[scope]}", token=token)

    # Vérification immédiate : chaque client obtient un jeton réel.
    verifies = []
    for client in clients:
        data = request('POST', f'{KEYCLOAK}/realms/{REALM}/protocol/openid-connect/token', {
            'grant_type': 'client_credentials', 'client_id': client, 'client_secret': m2m[client]
        }, form=True)
        assert data.get('access_token'), f'Jeton refusé pour {client}'
        verifies.append(client)
    ecrire_secret(m2m_file, json.dumps(m2m, indent=2))

    # Admission du client d'audit dans l'instance CORE-OBS-01 commune.
    obs_runtime = TEST_ROOT / 'runtime-settings.json'
    if obs_runtime.exists():
        reglages = json.loads(obs_runtime.read_text())
        admis = reglages['oidc']['allowedClientIds']
        if 'core-pay-01-audit-client' not in admis:
            admis.append('core-pay-01-audit-client')
        ecrire_secret(obs_runtime, json.dumps(reglages, indent=2) + '\n')

    # Secret M2M d'audit exposé à PAY-01 via Vault (jamais au dépôt).
    vault('POST', 'secret/data/agrikonnect/test/core-obs-01/m2m/core-pay-01-audit-client',
          {'data': {'client_secret': m2m['core-pay-01-audit-client']}})
    return verifies


def write_runtime() -> Path:
    """Fichier runtime de PAY-01 : chemins Vault uniquement, aucun secret en clair."""
    reglages = {
        'environment': 'test',
        'serviceName': 'CORE-PAY-01',
        'serviceVersion': '1.0.0',
        'httpPort': 13010,
        'logLevel': 'INFO',
        'dataClassification': 'SECRET',
        'vault': {
            'address': VAULT,
            'tokenFile': str(TEST_ROOT / 'secrets/vault-token-pay-01'),
            'kvMount': 'secret',
            'configSecretPath': 'agrikonnect/test/core-mesh/config',
            'requestTimeoutMs': 10000
        },
        'database': {
            'host': '127.0.0.1', 'port': 55433, 'database': 'AGRIKONNECT_DB_01',
            'schema': 'core_payment_connector', 'user': 'core_pay_01_runtime',
            'passwordVaultPath': f'agrikonnect/test/{SERVICE}/runtime-db',
            'poolMin': 1, 'poolMax': 10, 'connectionTimeoutMs': 5000,
            'statementTimeoutMs': 15000, 'applicationName': 'core-pay-01-test'
        },
        'oidc': {
            'issuer': f'{KEYCLOAK}/realms/{REALM}',
            'jwksUri': f'{KEYCLOAK}/realms/{REALM}/protocol/openid-connect/certs',
            'audience': AUDIENCE,
            'allowedClientIds': ['core-pay-01-api'],
            'allowedAlgorithms': ['RS256'],
            'allowedTokenTypes': ['Bearer'],
            'clockToleranceSeconds': 30,
            'jwksCacheMaxAgeMs': 300000
        },
        'redis': {
            'host': '127.0.0.1', 'port': 56380, 'db': 0,
            'streamPrefix': 'core-mesh',
            'credentialPath': 'agrikonnect/test/key-usages/redis-credential-CORE-PAY-01'
        },
        # Bloc `audit` obligatoire du socle core-common : ancrage local des preuves.
        'audit': {
            'transitKeyName': TRANSIT_KEY,
            'keyReference': 'agrikonnect/<env>/core-pay-01/audit-integrity',
            'checkerReference': 'core-pay-01-integrity-checker',
            'proofDirectory': str(TEST_ROOT / 'proofs-pay-01/main'),
            'anchorCopyDirectories': [
                str(TEST_ROOT / 'proofs-pay-01/offline-A'),
                str(TEST_ROOT / 'proofs-pay-01/offline-B'),
            ],
            'batchPeriodParameter': 'core.audit.batch_period',
        },
        'auditEndpoint': 'http://127.0.0.1:13001',
        'auditSigningKey': TRANSIT_KEY,
        'auditClient': {
            'clientId': 'core-pay-01-audit-client',
            'scope': 'core_obs_01.ingest',
            'credentialPath': 'agrikonnect/test/core-obs-01/m2m/core-pay-01-audit-client',
        },
        'otel': {'samplingRatio': 1},
    }
    chemin = TEST_ROOT / 'runtime-core-pay-01.json'
    ecrire_secret(chemin, json.dumps(reglages, indent=2) + '\n')
    return chemin


def main() -> None:
    if not VAULT_TOKEN:
        raise SystemExit('VAULT_TOKEN (ou VAULT_ROOT_TOKEN) obligatoire : jeton racine du Vault de banc.')
    (TEST_ROOT / 'logs').mkdir(parents=True, exist_ok=True)
    provision_transit_key()
    provision_vault()
    verifies = provision_keycloak()
    runtime = write_runtime()
    print(json.dumps({
        'vault': 'PROVISIONED',
        'keycloakClients': verifies,
        'runtimeSettings': str(runtime),
        'providerSecretRef': f'{PROVIDER_SECRET_PATH}#{PROVIDER_SECRET_FIELD}',
    }, indent=2))


if __name__ == '__main__':
    main()
