#!/usr/bin/env python3
"""Provisionnement de test CORE-MDM-01 (Vault KV v2 + Keycloak) — aucun secret dans le livrable.

Étend le provisionnement du socle (provision_test_services.py) sans le modifier :
  - Vault : credentials PostgreSQL mdm-01 (runtime/migrator) et clients M2M ;
  - Keycloak : scopes core_mdm_01.read|edit|validate|publish, clients Editor /
    Validator / Publisher / Reader + client d'audit, audience core-mdm-01 ;
  - settings runtime du service dans un fichier distinct (jamais écrasé).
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
AUDIENCE = 'core-mdm-01'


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
    req = urllib.request.Request(f'{VAULT}/v1/{path}', data=None if payload is None else json.dumps(payload).encode(),
                                 method=method, headers={'X-Vault-Token': ROOT_TOKEN, 'content-type': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as response:
        raw = response.read()
        return json.loads(raw) if raw else {}


def password(n=40):
    alphabet = string.ascii_letters + string.digits
    return ''.join(secrets.choice(alphabet) for _ in range(n))


def parameters():
    data = json.loads((ROOT / 'infra/config/81-parameters.json').read_text())
    return {entry['key']: entry['value'] for entry in data['parameters']}


def provision_vault():
    secrets_dir = TEST_ROOT / 'secrets'
    secrets_dir.mkdir(parents=True, exist_ok=True)
    runtime_password, migrator_password = password(32), password(32)
    vault('POST', 'secret/data/agrikonnect/test/core-mdm-01/runtime-db',
          {'data': {'username': 'core_mdm_01_runtime', 'password': runtime_password}})
    vault('POST', 'secret/data/agrikonnect/test/core-mdm-01/migrator-db',
          {'data': {'username': 'core_mdm_01_migrator', 'password': migrator_password}})
    m2m = {
        'core-mdm-01-editor': password(),
        'core-mdm-01-validator': password(),
        'core-mdm-01-publisher': password(),
        'core-mdm-01-reader': password(),
        'core-mdm-01-audit-client': password(),
        # Client de test à double habilitation : permet de PROUVER que le refus
        # de validation par l'auteur vient bien de la règle SoD et non du scope.
        'core-mdm-01-editor-validator': password()
    }
    vault('POST', 'secret/data/agrikonnect/test/core-mdm-01/m2m-clients', {'data': m2m})
    # Chaque client M2M possède son propre secret KV v2, lu par OAuth2M2MTokenProvider.
    for client, secret in m2m.items():
        vault('POST', f'secret/data/agrikonnect/test/core-mdm-01/m2m/{client}', {'data': {'client_secret': secret}})
    policy = '\n'.join([
        'path "secret/data/agrikonnect/test/core-mesh/config" { capabilities = ["read"] }',
        'path "secret/data/agrikonnect/test/core-mdm-01/*" { capabilities = ["read"] }',
        '',
    ])
    vault('PUT', 'sys/policies/acl/core-mdm-01-test', {'policy': policy})
    token = vault('POST', 'auth/token/create', {'policies': ['core-mdm-01-test'], 'ttl': '24h', 'renewable': True})['auth']['client_token']
    (secrets_dir / 'vault-token-mdm-01').write_text(token)
    (secrets_dir / 'vault-token-mdm-01').chmod(0o600)
    passes = {'runtime': runtime_password, 'migrator': migrator_password}
    (secrets_dir / 'mdm-01-db-passwords.json').write_text(json.dumps(passes, indent=2))
    (secrets_dir / 'mdm-01-db-passwords.json').chmod(0o600)
    (secrets_dir / 'mdm-01-m2m-clients.json').write_text(json.dumps(m2m, indent=2))
    (secrets_dir / 'mdm-01-m2m-clients.json').chmod(0o600)
    return runtime_password, migrator_password, m2m


def kc(method, path, payload=None, token=None, form=False):
    return request(method, f'{KEYCLOAK}{path}', payload, token, form)


def kc_delete(path, token):
    """Keycloak renvoie parfois 401 sur DELETE avec un token de la session admin
    expiré ; le token est réémis puis l'appel rejoué une seule fois."""
    try:
        return kc('DELETE', path, None, token)
    except urllib.error.HTTPError as error:
        if error.code != 401:
            raise
        fresh = keycloak_admin()
        kc('DELETE', path, None, fresh)
        return {}

    return kc('DELETE', path, None, token)


def keycloak_admin():
    return kc('POST', '/realms/master/protocol/openid-connect/token', {
        'grant_type': 'password', 'client_id': 'admin-cli',
        'username': os.environ.get('KEYCLOAK_ADMIN', 'admin'),
        'password': os.environ.get('KEYCLOAK_ADMIN_PASSWORD', 'admin-test-only')
    }, form=True)['access_token']


def provision_keycloak(m2m):
    token = keycloak_admin()
    scopes = ['core_mdm_01.read', 'core_mdm_01.edit', 'core_mdm_01.validate', 'core_mdm_01.publish',
              'core_obs_01.ingest']
    for scope in scopes:
        try:
            kc('POST', f'/admin/realms/{REALM}/client-scopes', {
                'name': scope, 'protocol': 'openid-connect',
                'attributes': {'include.in.token.scope': 'true', 'display.on.consent.screen': 'false'}
            }, token)
        except urllib.error.HTTPError as error:
            if error.code != 409:
                raise
    scope_ids = {item['name']: item['id'] for item in kc('GET', f'/admin/realms/{REALM}/client-scopes', token=token)}
    client_scopes = {
        'core-mdm-01-editor': ['core_mdm_01.read', 'core_mdm_01.edit'],
        'core-mdm-01-validator': ['core_mdm_01.read', 'core_mdm_01.validate'],
        'core-mdm-01-publisher': ['core_mdm_01.read', 'core_mdm_01.publish'],
        'core-mdm-01-reader': ['core_mdm_01.read'],
        'core-mdm-01-audit-client': ['core_obs_01.ingest'],
        'core-mdm-01-editor-validator': ['core_mdm_01.read', 'core_mdm_01.edit', 'core_mdm_01.validate']
    }
    for client, client_scope_names in client_scopes.items():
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
                'name': f'audience-{AUDIENCE}',
                'protocol': 'openid-connect',
                'protocolMapper': 'oidc-audience-mapper',
                'config': {
                    'included.custom.audience': AUDIENCE if client != 'core-mdm-01-audit-client' else 'core-obs-01',
                    'id.token.claim': 'false',
                    'access.token.claim': 'true'
                }
            }]
        }
        try:
            kc('POST', f'/admin/realms/{REALM}/clients', payload, token)
        except urllib.error.HTTPError as error:
            if error.code != 409:
                raise
        clients = kc('GET', f'/admin/realms/{REALM}/clients?clientId={client}', token=token)
        internal = clients[0]['id']
        # Réexécution idempotente : le secret KV fait foi, le client est réaligné.
        existing_client = kc('GET', f'/admin/realms/{REALM}/clients/{internal}', token=token)
        existing_client.update({k: v for k, v in payload.items() if k != 'protocolMappers'})
        kc('PUT', f'/admin/realms/{REALM}/clients/{internal}', existing_client, token)
        for item in kc('GET', f'/admin/realms/{REALM}/clients/{internal}/default-client-scopes', token=token):
            kc_delete(f'/admin/realms/{REALM}/clients/{internal}/default-client-scopes/{item["id"]}', token)
        for name in client_scope_names:
            kc('PUT', f'/admin/realms/{REALM}/clients/{internal}/default-client-scopes/{scope_ids[name]}', token=token)
    verified = {}
    for client in client_scopes:
        data = kc('POST', f'/realms/{REALM}/protocol/openid-connect/token', {
            'grant_type': 'client_credentials', 'client_id': client, 'client_secret': m2m[client]
        }, form=True)
        assert data.get('access_token'), client
        verified[client] = True
    return verified


def patch_obs_settings_for_mdm_audit():
    """CORE-OBS-01 doit autoriser le client d'audit de CORE-MDM-01.

    C'est une exigence d'INTÉGRATION (le consommateur d'audit déclare ses
    émetteurs), pas une modification du code de CORE-OBS-01 : la liste des
    clients autorisés de son runtime de test est étendue, sans toucher aux
    autres paramètres ni aux secrets.
    """
    path = TEST_ROOT / 'runtime-settings.json'
    settings = json.loads(path.read_text())
    clients = settings['oidc']['allowedClientIds']
    if 'core-mdm-01-audit-client' not in clients:
        clients.append('core-mdm-01-audit-client')
    path.write_text(json.dumps(settings, indent=2) + '\n')
    return clients


def write_runtime():
    params = parameters()
    settings = {
        'environment': 'test',
        'serviceName': 'CORE-MDM-01',
        'serviceVersion': '1.0.0',
        'httpPort': 13002,
        'logLevel': 'INFO',
        'dataClassification': 'INTERNE',
        'vault': {
            'address': VAULT,
            'tokenFile': str(TEST_ROOT / 'secrets/vault-token-mdm-01'),
            'kvMount': 'secret',
            'configSecretPath': 'agrikonnect/test/core-mesh/config',
            'requestTimeoutMs': 10000
        },
        'database': {
            'host': '127.0.0.1', 'port': 55433, 'database': 'AGRIKONNECT_DB_01',
            'schema': 'core_reference_data', 'user': 'core_mdm_01_runtime',
            'passwordVaultPath': 'agrikonnect/test/core-mdm-01/runtime-db',
            'poolMin': 1, 'poolMax': 10, 'connectionTimeoutMs': 5000,
            'statementTimeoutMs': 15000, 'applicationName': 'core-mdm-01-test'
        },
        'oidc': {
            'issuer': f'{KEYCLOAK}/realms/{REALM}',
            'jwksUri': f'{KEYCLOAK}/realms/{REALM}/protocol/openid-connect/certs',
            'audience': AUDIENCE,
            'allowedClientIds': ['core-mdm-01-editor', 'core-mdm-01-validator', 'core-mdm-01-publisher',
                                'core-mdm-01-reader', 'core-mdm-01-editor-validator'],
            'allowedAlgorithms': ['RS256'],
            'allowedTokenTypes': ['Bearer', 'JWT', 'at+jwt'],
            'clockToleranceSeconds': 2,
            'jwksCacheMaxAgeMs': 600000
        },
        'redis': {
            'host': '127.0.0.1', 'port': 56380,
            'stream': 'core.mdm.reference.version.v1',
            'consumerGroup': 'core-mdm-01-test',
            'consumerName': 'core-mdm-01-test-1',
            'connectTimeoutMs': 3000, 'commandTimeoutMs': 3000
        },
        'audit': {
            'transitKeyName': 'obs01-audit-integrity',
            'keyReference': 'agrikonnect/<env>/core-obs-01/audit-integrity',
            'checkerReference': 'core-obs-01-integrity-checker',
            'proofDirectory': str(TEST_ROOT / 'proofs-m-01/main'),
            'anchorCopyDirectories': [str(TEST_ROOT / 'proofs-mdm-01/offline-A'), str(TEST_ROOT / 'proofs-mdm-01/offline-B')],
            'batchPeriodParameter': 'core.audit.batch_period'
        },
        'auditEndpoint': os.environ.get('AUDIT_ENDPOINT', 'http://127.0.0.1:13001'),
        'auditClient': {
            'clientId': 'core-mdm-01-audit-client',
            'scope': 'core_obs_01.ingest',
            'credentialPath': 'agrikonnect/test/core-mdm-01/m2m/core-mdm-01-audit-client'
        },
        'otel': {'samplingRatio': 1}
    }
    path = TEST_ROOT / 'runtime-mdm-01.json'
    path.write_text(json.dumps(settings, indent=2) + '\n')
    return path, params.get('core.mdm.hierarchy_max_depth')


def provision_postgres(runtime_password):
    """Rôles, schéma et migrations : le script PG fait foi, appelé ici pour que
    le cycle complet (Vault → Keycloak → PostgreSQL → runtime) soit idempotent
    depuis UNE seule commande."""
    import subprocess
    env = dict(os.environ)
    env.update({
        'TEST_ROOT': str(TEST_ROOT),
        'MDM_RUNTIME_PASSWORD': runtime_password,
        'MDM_MIGRATOR_PASSWORD': json.loads((TEST_ROOT / 'secrets/mdm-01-db-passwords.json').read_text())['migrator'],
        'MDM_HIERARCHY_MAX_DEPTH': str(parameters().get('core.mdm.hierarchy_max_depth')),
        'MIGRATIONS_DIR': str(ROOT / 'infra/sql/mdm-01')
    })
    (TEST_ROOT / 'logs').mkdir(parents=True, exist_ok=True)
    result = subprocess.run(['bash', str(ROOT / 'infra/scripts/provision-test-postgres-mdm-01.sh')],
                            env=env, capture_output=True, text=True)
    if result.returncode != 0:
        raise SystemExit(f'PROVISIONING_PG_FAILED\n{result.stdout}\n{result.stderr}')
    return result.stdout.strip().splitlines()[-5:]


if __name__ == '__main__':
    runtime_password, migrator_password, m2m = provision_vault()
    pg = provision_postgres(runtime_password)
    verified = provision_keycloak(m2m)
    path, depth = write_runtime()
    obs_clients = patch_obs_settings_for_mdm_audit()
    print(json.dumps({
        'vault': 'PROVISIONED_MDM01',
        'keycloakClients': verified,
        'obsAuthorizedClients': obs_clients,
        'runtimeSettings': str(path),
        'hierarchyMaxDepth': depth,
        'postgres': pg
    }, indent=2))
