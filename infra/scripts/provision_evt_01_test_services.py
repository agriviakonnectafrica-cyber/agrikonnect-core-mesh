#!/usr/bin/env python3
"""Provisionnement de test CORE-EVT-01 (Vault KV v2 + Keycloak + runtime) — aucun secret dans le livrable.

Déclinaison STRICTE de `provision_mdm_02_test_services.py` :
  - Vault : credentials PostgreSQL evt-01 (runtime/migrator) et 6 clients M2M ;
  - Keycloak : scopes core_evt_01.read|write|publish|validate|admin, clients
    Reader / Editor / Publisher / Validator / Admin / double-habilitation,
    audience core-evt-01 ;
  - runtime settings distinct (jamais écrasé) incluant l'endpoint d'audit CORE-OBS-01.

Séparation des tâches (D06/D07) : les clients sont SÉPARÉS par nature d'acte.
Le client « editor-publisher » existe uniquement comme PREUVE NÉGATIVE : il
détient `write` ET `publish`, ce qui démontre que le refus de publication par
l'auteur vient de la règle SoD et non d'un scope manquant.

Idempotent : rejouable sans régénérer les secrets existants (TEST_ROOT/secrets, 0600).
"""
import json
import os
from pathlib import Path
import secrets
import string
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
REALM = 'agrikonnect-test'
AUDIENCE = 'core-evt-01'
SERVICE = 'core-evt-01'

CLIENTS = {
    'core-evt-01-reader': ['core_evt_01.read'],
    'core-evt-01-editor': ['core_evt_01.read', 'core_evt_01.write'],
    'core-evt-01-validator': ['core_evt_01.read', 'core_evt_01.validate'],
    'core-evt-01-publisher': ['core_evt_01.read', 'core_evt_01.publish'],
    'core-evt-01-admin': ['core_evt_01.read', 'core_evt_01.admin'],
    # Préuve négative SoD : détient write ET publish, ne peut toujours pas publier
    # sa propre version (le refus vient de la règle, pas du scope).
    'core-evt-01-editor-publisher': ['core_evt_01.read', 'core_evt_01.write', 'core_evt_01.publish'],
    'core-evt-01-audit-client': ['core_obs_01.ingest'],
}

SCOPES = ['core_evt_01.read', 'core_evt_01.write', 'core_evt_01.publish',
          'core_evt_01.validate', 'core_evt_01.admin', 'core_obs_01.ingest']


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
    req = urllib.request.Request(
        f'{VAULT}/v1/{path}',
        data=None if payload is None else json.dumps(payload).encode(),
        method=method,
        headers={'X-Vault-Token': ROOT_TOKEN, 'content-type': 'application/json'},
    )
    with urllib.request.urlopen(req, timeout=30) as response:
        raw = response.read()
        return json.loads(raw) if raw else {}


def password(n=40):
    alphabet = string.ascii_letters + string.digits
    return ''.join(secrets.choice(alphabet) for _ in range(n))


def parameters():
    data = json.loads((ROOT / 'infra/config/81-parameters.json').read_text())
    return {entry['key']: entry['value'] for entry in data['parameters']}


def write_secret_file(name, value):
    path = TEST_ROOT / 'secrets' / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value)
    path.chmod(0o600)


def provision_vault():
    secrets_dir = TEST_ROOT / 'secrets'
    secrets_dir.mkdir(parents=True, exist_ok=True)
    db_file = secrets_dir / 'evt-01-db-passwords.json'
    if db_file.exists():
        db = json.loads(db_file.read_text())
        runtime_password, migrator_password = db['runtime'], db['migrator']
    else:
        runtime_password, migrator_password = password(32), password(32)
        db_file.write_text(json.dumps({'runtime': runtime_password, 'migrator': migrator_password}, indent=2))
        db_file.chmod(0o600)
    vault('POST', f'secret/data/agrikonnect/test/{SERVICE}/runtime-db',
          {'data': {'username': 'core_evt_01_runtime', 'password': runtime_password}})
    vault('POST', f'secret/data/agrikonnect/test/{SERVICE}/migrator-db',
          {'data': {'username': 'core_evt_01_migrator', 'password': migrator_password}})
    m2m_file = secrets_dir / 'evt-01-m2m-clients.json'
    m2m = json.loads(m2m_file.read_text()) if m2m_file.exists() else {client: password() for client in CLIENTS}
    for client in CLIENTS:
        vault('POST', f'secret/data/agrikonnect/test/{SERVICE}/m2m/{client}', {'data': {'client_secret': m2m[client]}})
    m2m_file.write_text(json.dumps(m2m, indent=2))
    m2m_file.chmod(0o600)
    policy = '\n'.join([
        'path "secret/data/agrikonnect/test/core-mesh/config" { capabilities = ["read"] }',
        f'path "secret/data/agrikonnect/test/{SERVICE}/*" {{ capabilities = ["read"] }}',
        '',
    ])
    vault('PUT', f'sys/policies/acl/{SERVICE}-test', {'policy': policy})
    token = vault('POST', 'auth/token/create',
                  {'policies': [f'{SERVICE}-test'], 'ttl': '24h', 'renewable': True})['auth']['client_token']
    write_secret_file('vault-token-evt-01', token)
    return runtime_password, migrator_password, m2m


def keycloak_admin():
    return request('POST', f'{KEYCLOAK}/realms/master/protocol/openid-connect/token', {
        'grant_type': 'password', 'client_id': 'admin-cli',
        'username': os.environ.get('KEYCLOAK_ADMIN', 'admin'),
        'password': os.environ.get('KEYCLOAK_ADMIN_PASSWORD', 'admin-test-only'),
    }, form=True)['access_token']


def kc_delete(path, token):
    try:
        return request('DELETE', f'{KEYCLOAK}{path}', None, token)
    except urllib.error.HTTPError as error:
        if error.code != 401:
            raise
        return request('DELETE', f'{KEYCLOAK}{path}', None, keycloak_admin())


def provision_keycloak(m2m):
    token = keycloak_admin()
    for scope in SCOPES:
        try:
            request('POST', f'{KEYCLOAK}/admin/realms/{REALM}/client-scopes', {
                'name': scope, 'protocol': 'openid-connect',
                'attributes': {'include.in.token.scope': 'true', 'display.on.consent.screen': 'false'},
            }, token)
        except urllib.error.HTTPError as error:
            if error.code != 409:
                raise
    scope_ids = {item['name']: item['id']
                 for item in request('GET', f'{KEYCLOAK}/admin/realms/{REALM}/client-scopes', token=keycloak_admin())}
    verified = {}
    for client, scope_names in CLIENTS.items():
        payload = {
            'clientId': client, 'enabled': True, 'protocol': 'openid-connect', 'publicClient': False,
            'secret': m2m[client], 'serviceAccountsEnabled': True, 'standardFlowEnabled': False,
            'directAccessGrantsEnabled': False, 'fullScopeAllowed': False,
            'attributes': {'access.token.lifespan': '300'},
            'protocolMappers': [{
                'name': f'audience-{AUDIENCE}', 'protocol': 'openid-connect',
                'protocolMapper': 'oidc-audience-mapper',
                'config': {
                    'included.custom.audience': AUDIENCE if client != 'core-evt-01-audit-client' else 'core-obs-01',
                    'id.token.claim': 'false', 'access.token.claim': 'true',
                },
            }],
        }
        try:
            request('POST', f'{KEYCLOAK}/admin/realms/{REALM}/clients', payload, keycloak_admin())
        except urllib.error.HTTPError as error:
            if error.code != 409:
                raise
        internal = request('GET', f'{KEYCLOAK}/admin/realms/{REALM}/clients?clientId={client}',
                           token=keycloak_admin())[0]['id']
        existing = request('GET', f'{KEYCLOAK}/admin/realms/{REALM}/clients/{internal}', token=keycloak_admin())
        existing.update({key: value for key, value in payload.items() if key != 'protocolMappers'})
        existing['protocolMappers'] = payload['protocolMappers']
        request('PUT', f'{KEYCLOAK}/admin/realms/{REALM}/clients/{internal}', existing, keycloak_admin())
        for item in request('GET', f'{KEYCLOAK}/admin/realms/{REALM}/clients/{internal}/default-client-scopes',
                            token=keycloak_admin()):
            kc_delete(f'/admin/realms/{REALM}/clients/{internal}/default-client-scopes/{item["id"]}', keycloak_admin())
        for name in scope_names:
            request('PUT', f'{KEYCLOAK}/admin/realms/{REALM}/clients/{internal}/default-client-scopes/{scope_ids[name]}',
                    None, keycloak_admin())
        data = request('POST', f'{KEYCLOAK}/realms/{REALM}/protocol/openid-connect/token', {
            'grant_type': 'client_credentials', 'client_id': client, 'client_secret': m2m[client],
        }, form=True)
        assert data.get('access_token'), client
        verified[client] = True
    return verified


def patch_obs_settings_for_evt01_audit():
    """CORE-OBS-01 doit autoriser le client d'audit de CORE-EVT-01."""
    path = TEST_ROOT / 'runtime-settings.json'
    settings = json.loads(path.read_text())
    clients = settings['oidc']['allowedClientIds']
    if 'core-evt-01-audit-client' not in clients:
        clients.append('core-evt-01-audit-client')
    path.write_text(json.dumps(settings, indent=2) + '\n')
    return clients


def write_runtime():
    settings = {
        'environment': 'test',
        'serviceName': 'CORE-EVT-01',
        'serviceVersion': '1.0.0',
        'httpPort': 13004,
        'logLevel': 'INFO',
        'dataClassification': 'INTERNE',
        'vault': {
            'address': VAULT,
            'tokenFile': str(TEST_ROOT / 'secrets/vault-token-evt-01'),
            'kvMount': 'secret',
            'configSecretPath': 'agrikonnect/test/core-mesh/config',
            'requestTimeoutMs': 10000,
        },
        'database': {
            'host': '127.0.0.1', 'port': 55433, 'database': 'AGRIKONNECT_DB_02',
            'schema': 'core_event_registry', 'user': 'core_evt_01_runtime',
            'passwordVaultPath': 'agrikonnect/test/core-evt-01/runtime-db',
            'poolMin': 1, 'poolMax': 10, 'connectionTimeoutMs': 5000,
            'statementTimeoutMs': 15000, 'applicationName': 'core-evt-01-test',
        },
        'oidc': {
            'issuer': f'{KEYCLOAK}/realms/{REALM}',
            'jwksUri': f'{KEYCLOAK}/realms/{REALM}/protocol/openid-connect/certs',
            'audience': AUDIENCE,
            'allowedClientIds': [c for c in CLIENTS if c != 'core-evt-01-audit-client'],
            'allowedAlgorithms': ['RS256'],
            'allowedTokenTypes': ['Bearer', 'JWT', 'at+jwt'],
            'clockToleranceSeconds': 2,
            'jwksCacheMaxAgeMs': 600000,
        },
        'redis': {
            'host': '127.0.0.1', 'port': 56380,
            'stream': 'core-mesh.event.registry.v1',
            'consumerGroup': 'core-evt-01-test',
            'consumerName': 'core-evt-01-test-1',
            'connectTimeoutMs': 3000, 'commandTimeoutMs': 3000,
        },
        'audit': {
            'transitKeyName': 'obs01-audit-integrity',
            'keyReference': 'agrikonnect/<env>/core-obs-01/audit-integrity',
            'checkerReference': 'core-obs-01-integrity-checker',
            'proofDirectory': str(TEST_ROOT / 'proofs/evt-01/main'),
            'anchorCopyDirectories': [str(TEST_ROOT / 'proofs/evt-01/offline-A'),
                                      str(TEST_ROOT / 'proofs/evt-01/offline-B')],
            'batchPeriodParameter': 'core.audit.batch_period',
        },
        'auditEndpoint': os.environ.get('AUDIT_ENDPOINT', 'http://127.0.0.1:13001'),
        'auditClient': {
            'clientId': 'core-evt-01-audit-client',
            'scope': 'core_obs_01.ingest',
            'credentialPath': 'agrikonnect/test/core-evt-01/m2m/core-evt-01-audit-client',
        },
        'otel': {'samplingRatio': 1},
    }
    path = TEST_ROOT / f'runtime-{SERVICE}.json'
    path.write_text(json.dumps(settings, indent=2) + '\n')
    path.chmod(0o600)
    return path


def provision_postgres(runtime_password, migrator_password):
    import subprocess
    env = dict(os.environ)
    env.update({
        'TEST_ROOT': str(TEST_ROOT),
        'EVT1_RUNTIME_PASSWORD': runtime_password,
        'EVT1_MIGRATOR_PASSWORD': migrator_password,
        'MIGRATIONS_DIR': str(ROOT / 'infra/sql/evt-01'),
    })
    (TEST_ROOT / 'logs').mkdir(parents=True, exist_ok=True)
    result = subprocess.run(['bash', str(ROOT / 'infra/scripts/provision-test-postgres-evt-01.sh')],
                            env=env, capture_output=True, text=True)
    if result.returncode != 0:
        raise SystemExit(f'PROVISIONING_PG_FAILED\n{result.stdout}\n{result.stderr}')
    return result.stdout.strip().splitlines()[-5:]


if __name__ == '__main__':
    runtime_password, migrator_password, m2m = provision_vault()
    pg = provision_postgres(runtime_password, migrator_password)
    verified = provision_keycloak(m2m)
    path = write_runtime()
    obs_clients = patch_obs_settings_for_evt01_audit()
    params = parameters()
    print(json.dumps({
        'vault': 'PROVISIONED_EVT01',
        'keycloakClients': verified,
        'obsAuthorizedClients': obs_clients,
        'runtimeSettings': str(path),
        'externalConfig': {
            'paginationDefault': params['core.pagination.default_limit'],
            'paginationMax': params['core.pagination.max_limit'],
            'inlinePayloadMaxBytes': params['core.event.inline_payload_max_bytes'],
            'objectPayloadMaxBytes': params['core.event.object_payload_max_bytes'],
        },
        'postgres': pg,
    }, indent=2))
