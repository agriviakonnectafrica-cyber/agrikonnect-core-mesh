#!/usr/bin/env python3
"""Provisionnement de test Vault/Keycloak — aucun secret n'est écrit dans le livrable."""
import base64
import json
import os
from pathlib import Path
import secrets
import string
import time
import urllib.error
import urllib.parse
import urllib.request

# Racine du dépôt CORE-MESH : variable COREMESH_ROOT si fournie, sinon déduite
# de l'emplacement de ce script (infra/scripts/ → deux niveaux au-dessus).
# Plus aucun chemin machine écrit en dur (ancien : /home/user/AGRIKONNECT/CORE-MESH).
ROOT = Path(os.environ.get('COREMESH_ROOT') or Path(__file__).resolve().parents[2])
TEST_ROOT = Path(os.environ.get('TEST_ROOT', '/tmp/agrikonnect-core-mesh-test'))
VAULT = os.environ.get('VAULT_ADDR', 'http://127.0.0.1:18200')
ROOT_TOKEN = os.environ.get('VAULT_ROOT_TOKEN', 'test-root-token-not-production')
KEYCLOAK = os.environ.get('KEYCLOAK_URL', 'http://127.0.0.1:18080')


def request(method, url, payload=None, token=None, form=False):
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
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=30) as response:
        raw = response.read()
        return json.loads(raw) if raw else {}


def vault(method, path, payload=None):
    req = urllib.request.Request(f'{VAULT}/v1/{path}', data=None if payload is None else json.dumps(payload).encode(), method=method,
                                 headers={'X-Vault-Token': ROOT_TOKEN, 'content-type': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as response:
        raw = response.read()
        return json.loads(raw) if raw else {}


def password(n=32):
    alphabet = string.ascii_letters + string.digits
    return ''.join(secrets.choice(alphabet) for _ in range(n))


def provision_vault():
    try:
        vault('POST', 'sys/mounts/transit', {'type': 'transit'})
    except urllib.error.HTTPError as error:
        # 400 : chemin déjà monté ; 409 : montage concurrent/antérieur. Idempotence exigée.
        if error.code not in (400, 409):
            raise
    try:
        vault('POST', 'transit/keys/obs01-audit-integrity', {'type': 'hmac', 'key_size': 32, 'exportable': False})
    except urllib.error.HTTPError:
        pass
    parameters = json.loads((ROOT / 'infra/config/81-parameters.json').read_text())
    values = {entry['key']: entry['value'] for entry in parameters['parameters']}
    assert len(values) == 81
    # Addenda additive du Lot 5 : cadence de collecte du relais d'outbox.
    # Hors catalogue par décision tracée (reports/CORE-LOT5-PROGRESS-001.md §4.2),
    # lue par ExternalConfigService.getExternal et jamais validée comme clé catalogue.
    values['core.relay.collect_interval'] = 'PT10S'
    vault('POST', 'secret/data/agrikonnect/test/core-mesh/config', {'data': values})
    usages = json.loads((ROOT / 'infra/config/33-key-usages.json').read_text())
    assert usages['count'] == 33
    for usage in usages['usages']:
        if usage['key_id'] in {'obs01-audit-integrity', 'keycloak-realm-signing', 'pay02-webhook-signing'}:
            continue
        vault('POST', f"secret/data/{usage['reference']}", {'data': {
            'test_secret': password(40), 'classification': usage.get('classification', 'Secret'),
            'rotation_mode': usage['rotation_mode']
        }})
    # Porte Q20-C : source UNIQUE. Si `secrets-banc-pg.sh` (ou un passage précédent)
    # a déjà généré `db-passwords.json`, on le RÉUTILISE : régénérer ici désynchronisait
    # les rôles OBS de bench-up.sh (masqué tant que PostgreSQL était en `trust`).
    existant = TEST_ROOT / 'secrets' / 'db-passwords.json'
    if existant.exists():
        connus = json.loads(existant.read_text())
        db_password, migrator_password = connus['runtime'], connus['migrator']
    else:
        db_password = password()
        migrator_password = password()
    vault('POST', 'secret/data/agrikonnect/test/core-obs-01/runtime-db', {'data': {'username': 'core_obs_01_runtime', 'password': db_password}})
    vault('POST', 'secret/data/agrikonnect/test/core-obs-01/migrator-db', {'data': {'username': 'core_obs_01_migrator', 'password': migrator_password}})
    m2m = {
        'core-obs-01-ingest': password(40),
        'core-obs-01-reader': password(40),
        'core-obs-01-integrity': password(40),
        'core-obs-01-other-audience': password(40)
    }
    vault('POST', 'secret/data/agrikonnect/test/core-obs-01/m2m-clients', {'data': m2m})
    policy = '''
path "secret/data/agrikonnect/test/core-mesh/config" { capabilities = ["read"] }
path "secret/data/agrikonnect/test/core-obs-01/*" { capabilities = ["read"] }
path "secret/data/agrikonnect/test/key-usages/*" { capabilities = ["read"] }
path "transit/hmac/obs01-audit-integrity" { capabilities = ["update"] }
path "transit/verify/obs01-audit-integrity" { capabilities = ["update"] }
path "transit/keys/obs01-audit-integrity" { capabilities = ["read", "update"] }
path "transit/keys/obs01-audit-integrity/rotate" { capabilities = ["update"] }
'''
    vault('PUT', 'sys/policies/acl/core-obs-01-test', {'policy': policy})
    token = vault('POST', 'auth/token/create', {'policies': ['core-obs-01-test'], 'ttl': '24h', 'renewable': True})['auth']['client_token']
    secrets_dir = TEST_ROOT / 'secrets'
    secrets_dir.mkdir(parents=True, exist_ok=True)
    (secrets_dir / 'vault-token').write_text(token)
    (secrets_dir / 'vault-token').chmod(0o600)
    (secrets_dir / 'db-passwords.json').write_text(json.dumps({'runtime': db_password, 'migrator': migrator_password}, indent=2))
    (secrets_dir / 'db-passwords.json').chmod(0o600)
    (secrets_dir / 'm2m-clients.json').write_text(json.dumps(m2m, indent=2))
    (secrets_dir / 'm2m-clients.json').chmod(0o600)
    return db_password


def keycloak_request(method, path, payload=None, token=None, form=False):
    return request(method, f'{KEYCLOAK}{path}', payload, token, form)


def provision_keycloak():
    deadline = time.time() + 180
    while True:
        try:
            request('GET', f'{KEYCLOAK}/realms/master')
            break
        except Exception:
            if time.time() > deadline:
                raise
            time.sleep(2)
    token = keycloak_request('POST', '/realms/master/protocol/openid-connect/token', {
        'grant_type': 'password', 'client_id': 'admin-cli',
        'username': os.environ.get('KEYCLOAK_ADMIN', 'admin'),
        'password': os.environ.get('KEYCLOAK_ADMIN_PASSWORD', 'admin-test-only')
    }, form=True)['access_token']
    realm = 'agrikonnect-test'
    try:
        keycloak_request('POST', '/admin/realms', {'realm': realm, 'enabled': True, 'sslRequired': 'none'}, token)
    except urllib.error.HTTPError as error:
        if error.code != 409:
            raise
    m2m = json.loads((TEST_ROOT / 'secrets/m2m-clients.json').read_text())
    scope_ids = {}
    for scope in ['core_obs_01.read', 'core_obs_01.ingest', 'core_obs_01.integrity']:
        try:
            keycloak_request('POST', f'/admin/realms/{realm}/client-scopes', {
                'name': scope, 'protocol': 'openid-connect',
                'attributes': {'include.in.token.scope': 'true', 'display.on.consent.screen': 'false'}
            }, token)
        except urllib.error.HTTPError as error:
            # 409 : scope déjà présent (rejeu du provisioning). Idempotence exigée.
            if error.code != 409:
                raise
        scope_ids[scope] = scope
    # Les identifiants Keycloak des scopes sont résolus par nom pour rester idempotents.
    existing_scopes = {item['name']: item['id'] for item in keycloak_request('GET', f'/admin/realms/{realm}/client-scopes', token=token)}
    scope_ids.update(existing_scopes)
    client_scopes = {
        'core-obs-01-ingest': ['core_obs_01.ingest'],
        'core-obs-01-reader': ['core_obs_01.read'],
        'core-obs-01-integrity': ['core_obs_01.read', 'core_obs_01.integrity'],
        'core-obs-01-other-audience': []
    }
    for client, scopes in client_scopes.items():
        payload = {
            'clientId': client,
            'enabled': True,
            'protocol': 'openid-connect',
            'publicClient': False,
            'secret': m2m[client],
            'serviceAccountsEnabled': True,
            'standardFlowEnabled': False,
            'directAccessGrantsEnabled': False,
            'fullScopeAllowed': False,
            'attributes': {'access.token.lifespan': '300'},
            'protocolMappers': [{
                'name': 'audience-core-obs-01',
                'protocol': 'openid-connect',
                'protocolMapper': 'oidc-audience-mapper',
                'config': {
                    'included.custom.audience': 'core-obs-01' if client != 'core-obs-01-other-audience' else 'other-api',
                    'id.token.claim': 'false',
                    'access.token.claim': 'true'
                }
            }]
        }
        try:
            keycloak_request('POST', f'/admin/realms/{realm}/clients', payload, token)
        except urllib.error.HTTPError as error:
            if error.code != 409:
                raise
        clients = keycloak_request('GET', f'/admin/realms/{realm}/clients?clientId={client}', token=token)
        client_id = clients[0]['id']
        # Rejeu sur un client existant : on resynchronise le secret et les mappers
        # afin que `m2m-clients.json` (source de vérité du banc) reste cohérent.
        # Sans cela, un second passage laissait des secrets périmés → 401 M2M.
        existing = keycloak_request('GET', f'/admin/realms/{realm}/clients/{client_id}', token=token)
        merged = {**existing, **payload}
        keycloak_request('PUT', f'/admin/realms/{realm}/clients/{client_id}', merged, token)
        # Nettoyer les scopes par défaut préexistants non souhaités puis ajouter les scopes exacts.
        for item in keycloak_request('GET', f'/admin/realms/{realm}/clients/{client_id}/default-client-scopes', token=token):
            keycloak_request('DELETE', f"/admin/realms/{realm}/clients/{client_id}/default-client-scopes/{item['id']}", token=token)
        for scope in scopes:
            keycloak_request('PUT', f"/admin/realms/{realm}/clients/{client_id}/default-client-scopes/{scope_ids[scope]}", token=token)
    # Vérification immédiate d'un jeton M2M réel.
    for client in client_scopes:
        data = keycloak_request('POST', f'/realms/{realm}/protocol/openid-connect/token', {
            'grant_type': 'client_credentials', 'client_id': client, 'client_secret': m2m[client]
        }, form=True)
        assert data.get('access_token')
    return realm


def write_runtime(db_password):
    settings = {
        'environment': 'test',
        'serviceName': 'CORE-OBS-01',
        'serviceVersion': '1.0.0',
        'httpPort': 13001,
        'logLevel': 'INFO',
        'dataClassification': 'SECRET',
        'vault': {
            'address': VAULT,
            'tokenFile': str(TEST_ROOT / 'secrets/vault-token'),
            'kvMount': 'secret',
            'configSecretPath': 'agrikonnect/test/core-mesh/config',
            'requestTimeoutMs': 10000
        },
        'database': {
            # Le schema core_audit_event vit dans sa propre base AGRIKONNECT_DB_OBS
            # (separation des bases par service, cf. migrations obs-01). Pointer vers
            # AGRIKONNECT_DB_01 laissait le runtime sans table -> INTERNAL_ERROR muet.
            'host': '127.0.0.1', 'port': 55433, 'database': 'AGRIKONNECT_DB_OBS',
            'schema': 'core_audit_event', 'user': 'core_obs_01_runtime',
            'passwordVaultPath': 'agrikonnect/test/core-obs-01/runtime-db',
            'poolMin': 1, 'poolMax': 10, 'connectionTimeoutMs': 5000,
            'statementTimeoutMs': 15000, 'applicationName': 'core-obs-01-test'
        },
        'oidc': {
            'issuer': f'{KEYCLOAK}/realms/agrikonnect-test',
            'jwksUri': f'{KEYCLOAK}/realms/agrikonnect-test/protocol/openid-connect/certs',
            'audience': 'core-obs-01',
            'allowedClientIds': ['core-obs-01-ingest', 'core-obs-01-reader', 'core-obs-01-integrity'],
            'allowedAlgorithms': ['RS256'],
            'allowedTokenTypes': ['Bearer', 'JWT', 'at+jwt'],
            'clockToleranceSeconds': 2,
            'jwksCacheMaxAgeMs': 600000
        },
        'redis': {
            'host': '127.0.0.1', 'port': 56380,
            'stream': 'core.audit.recorded.v1',
            'consumerGroup': 'core-obs-01-test',
            'consumerName': 'core-obs-01-test-1',
            'connectTimeoutMs': 3000, 'commandTimeoutMs': 3000
        },
        'audit': {
            'transitKeyName': 'obs01-audit-integrity',
            'keyReference': 'agrikonnect/<env>/core-obs-01/audit-integrity',
            'checkerReference': 'core-obs-01-integrity-checker',
            'proofDirectory': str(TEST_ROOT / 'proofs/main'),
            'anchorCopyDirectories': [str(TEST_ROOT / 'proofs/offline-A'), str(TEST_ROOT / 'proofs/offline-B')],
            'batchPeriodParameter': 'core.audit.batch_period'
        },
        'otel': {'samplingRatio': 1}
    }
    path = TEST_ROOT / 'runtime-settings.json'
    path.write_text(json.dumps(settings, indent=2) + '\n')
    return path


if __name__ == '__main__':
    (TEST_ROOT / 'secrets').mkdir(parents=True, exist_ok=True)
    db_password = provision_vault()
    realm = provision_keycloak()
    path = write_runtime(db_password)
    print(json.dumps({'vault': 'PROVISIONED_81_PARAMETERS_33_KEY_USAGES', 'keycloakRealm': realm, 'runtimeSettings': str(path)}, indent=2))