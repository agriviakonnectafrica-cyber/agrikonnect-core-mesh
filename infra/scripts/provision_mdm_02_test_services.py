#!/usr/bin/env python3
"""Provisionnement de test CORE-MDM-02 (Vault KV v2 + Keycloak + runtime) — aucun secret dans le livrable.

Déclinaison STRICTE de `provision_mdm_01_test_services.py` :
  - Vault : credentials PostgreSQL mdm-02 (runtime/migrator) et 7 clients M2M ;
  - Keycloak : scopes core_mdm_02.read|edit|validate|resolve, clients Editor /
    Validator / Resolver / Reader / double-habilitation + client d'audit,
    audience core-mdm-02 ;
  - runtime settings distinct (jamais écrasé) incluant l'endpoint d'audit
    CORE-OBS-01 et le document de politiques de namespace.

Idempotent : rejouable sans régénérer les secrets existants lorsqu'ils sont
déjà présents dans TEST_ROOT/secrets (mode 0600).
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
AUDIENCE = 'core-mdm-02'
SERVICE = 'core-mdm-02'

CLIENTS = {
    'core-mdm-02-editor': ['core_mdm_02.read', 'core_mdm_02.edit'],
    'core-mdm-02-validator': ['core_mdm_02.read', 'core_mdm_02.validate'],
    'core-mdm-02-resolver': ['core_mdm_02.read', 'core_mdm_02.resolve'],
    'core-mdm-02-reader': ['core_mdm_02.read'],
    'core-mdm-02-audit-client': ['core_obs_01.ingest'],
    # Doubles habilitations : prouvent que le refus de SoD vient de la règle,
    # jamais du scope manquant.
    'core-mdm-02-editor-validator': ['core_mdm_02.read', 'core_mdm_02.edit', 'core_mdm_02.validate'],
    'core-mdm-02-editor-resolver': ['core_mdm_02.read', 'core_mdm_02.edit', 'core_mdm_02.resolve'],
}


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


def read_secret_file(name):
    path = TEST_ROOT / 'secrets' / name
    if path.exists():
        return path.read_text().strip()
    return None


def write_secret_file(name, value):
    path = TEST_ROOT / 'secrets' / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value)
    path.chmod(0o600)


def provision_vault():
    secrets_dir = TEST_ROOT / 'secrets'
    secrets_dir.mkdir(parents=True, exist_ok=True)
    db_file = secrets_dir / 'mdm-02-db-passwords.json'
    if db_file.exists():
        db = json.loads(db_file.read_text())
        runtime_password, migrator_password = db['runtime'], db['migrator']
    else:
        runtime_password, migrator_password = password(32), password(32)
        db_file.write_text(json.dumps({'runtime': runtime_password, 'migrator': migrator_password}, indent=2))
        db_file.chmod(0o600)
    vault('POST', f'secret/data/agrikonnect/test/{SERVICE}/runtime-db',
          {'data': {'username': 'core_mdm_02_runtime', 'password': runtime_password}})
    vault('POST', f'secret/data/agrikonnect/test/{SERVICE}/migrator-db',
          {'data': {'username': 'core_mdm_02_migrator', 'password': migrator_password}})
    m2m_file = secrets_dir / 'mdm-02-m2m-clients.json'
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
    write_secret_file('vault-token-mdm-02', token)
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
    for scope in ['core_mdm_02.read', 'core_mdm_02.edit', 'core_mdm_02.validate', 'core_mdm_02.resolve',
                  'core_obs_01.ingest']:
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
                    'included.custom.audience': AUDIENCE if client != 'core-mdm-02-audit-client' else 'core-obs-01',
                    'id.token.claim': 'false', 'access.token.claim': 'true',
                },
            }],
        }
        token = keycloak_admin()
        try:
            request('POST', f'{KEYCLOAK}/admin/realms/{REALM}/clients', payload, token)
        except urllib.error.HTTPError as error:
            if error.code != 409:
                raise
        token = keycloak_admin()
        internal = request('GET', f'{KEYCLOAK}/admin/realms/{REALM}/clients?clientId={client}', token=token)[0]['id']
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


def patch_obs_settings_for_mdm02_audit():
    """CORE-OBS-01 doit autoriser le client d'audit de CORE-MDM-02 (exigence d'intégration)."""
    path = TEST_ROOT / 'runtime-settings.json'
    settings = json.loads(path.read_text())
    clients = settings['oidc']['allowedClientIds']
    if 'core-mdm-02-audit-client' not in clients:
        clients.append('core-mdm-02-audit-client')
    path.write_text(json.dumps(settings, indent=2) + '\n')
    return clients


def write_runtime():
    params = parameters()
    settings = {
        'environment': 'test',
        'serviceName': 'CORE-MDM-02',
        'serviceVersion': '1.0.0',
        'httpPort': 13003,
        'logLevel': 'INFO',
        'dataClassification': 'CONFIDENTIEL',
        'vault': {
            'address': VAULT,
            'tokenFile': str(TEST_ROOT / 'secrets/vault-token-mdm-02'),
            'kvMount': 'secret',
            'configSecretPath': 'agrikonnect/test/core-mesh/config',
            'requestTimeoutMs': 10000,
        },
        'database': {
            'host': '127.0.0.1', 'port': 55433, 'database': 'AGRIKONNECT_DB_01',
            'schema': 'core_identifier_mapping', 'user': 'core_mdm_02_runtime',
            'passwordVaultPath': 'agrikonnect/test/core-mdm-02/runtime-db',
            'poolMin': 1, 'poolMax': 10, 'connectionTimeoutMs': 5000,
            'statementTimeoutMs': 15000, 'applicationName': 'core-mdm-02-test',
        },
        'oidc': {
            'issuer': f'{KEYCLOAK}/realms/{REALM}',
            'jwksUri': f'{KEYCLOAK}/realms/{REALM}/protocol/openid-connect/certs',
            'audience': AUDIENCE,
            'allowedClientIds': [c for c in CLIENTS if c != 'core-mdm-02-audit-client'],
            'allowedAlgorithms': ['RS256'],
            'allowedTokenTypes': ['Bearer', 'JWT', 'at+jwt'],
            'clockToleranceSeconds': 2,
            'jwksCacheMaxAgeMs': 600000,
        },
        'redis': {
            'host': '127.0.0.1', 'port': 56380,
            'stream': 'core.mdm.identifier.mapping.v1',
            'consumerGroup': 'core-mdm-02-test',
            'consumerName': 'core-mdm-02-test-1',
            'connectTimeoutMs': 3000, 'commandTimeoutMs': 3000,
        },
        'audit': {
            'transitKeyName': 'obs01-audit-integrity',
            'keyReference': 'agrikonnect/<env>/core-obs-01/audit-integrity',
            'checkerReference': 'core-obs-01-integrity-checker',
            'proofDirectory': str(TEST_ROOT / 'proofs/mdm-02/main'),
            'anchorCopyDirectories': [str(TEST_ROOT / 'proofs/mdm-02/offline-A'),
                                      str(TEST_ROOT / 'proofs/mdm-02/offline-B')],
            'batchPeriodParameter': 'core.audit.batch_period',
        },
        'auditEndpoint': os.environ.get('AUDIT_ENDPOINT', 'http://127.0.0.1:13001'),
        'auditClient': {
            'clientId': 'core-mdm-02-audit-client',
            'scope': 'core_obs_01.ingest',
            'credentialPath': 'agrikonnect/test/core-mdm-02/m2m/core-mdm-02-audit-client',
        },
        'otel': {'samplingRatio': 1},
    }
    path = TEST_ROOT / f'runtime-{SERVICE}.json'
    path.write_text(json.dumps(settings, indent=2) + '\n')
    path.chmod(0o600)
    policies_path = TEST_ROOT / 'config/namespace-policies.json'
    policies_path.parent.mkdir(parents=True, exist_ok=True)
    if not policies_path.exists():
        # Donnee d'environnement D04 : le namespace des acteurs dev autorise le
        # partage de cible (SHARED_TARGET=true). Sans elle, tout second mapping
        # vers la meme cible tombe en CONFLICT et la suite lifecycle echoue.
        policies_path.write_text(json.dumps(
            {'policies': {'AGRIKONNECT_DEV_ACTOR_UUID': 'SHARED_TARGET=true'}}, indent=2) + '\n')
    policies_path.chmod(0o600)
    return path, params['core.mdm2.conflict_target']


def provision_postgres(runtime_password, migrator_password):
    import subprocess
    env = dict(os.environ)
    env.update({
        'TEST_ROOT': str(TEST_ROOT),
        'MDM2_RUNTIME_PASSWORD': runtime_password,
        'MDM2_MIGRATOR_PASSWORD': migrator_password,
        'MIGRATIONS_DIR': str(ROOT / 'infra/sql/mdm-02'),
    })
    (TEST_ROOT / 'logs').mkdir(parents=True, exist_ok=True)
    result = subprocess.run(['bash', str(ROOT / 'infra/scripts/provision-test-postgres-mdm-02.sh')],
                            env=env, capture_output=True, text=True)
    if result.returncode != 0:
        raise SystemExit(f'PROVISIONING_PG_FAILED\n{result.stdout}\n{result.stderr}')
    return result.stdout.strip().splitlines()[-5:]


if __name__ == '__main__':
    runtime_password, migrator_password, m2m = provision_vault()
    pg = provision_postgres(runtime_password, migrator_password)
    verified = provision_keycloak(m2m)
    path, conflict_target = write_runtime()
    obs_clients = patch_obs_settings_for_mdm02_audit()
    print(json.dumps({
        'vault': 'PROVISIONED_MDM02',
        'keycloakClients': verified,
        'obsAuthorizedClients': obs_clients,
        'runtimeSettings': str(path),
        'conflictTargetBusinessDays': conflict_target,
        'postgres': pg,
    }, indent=2))
