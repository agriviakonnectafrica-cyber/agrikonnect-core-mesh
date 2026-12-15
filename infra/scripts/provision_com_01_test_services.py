#!/usr/bin/env python3
"""Provisioning du banc de test des liens serveur de COMP-05 (CORE-COM-01).

Sur le modèle exact de `provision_pay_01_test_services.py`. Produit, pour
l'environnement de test uniquement :
  - la clé Transit `com01-audit-integrity` (HMAC, non exportable) ;
  - le document KV v2 `agrikonnect/test/core-com-01/runtime` portant les
    secrets d'exécution de CORE-COM (`DATABASE_URL` vers le schéma
    `core_communication` de DB_02 avec le rôle runtime dédié,
    `OFFLINE_SYNC_DATABASE_URL` vers `core_offline_sync` avec SON rôle
    runtime distinct) ; les mots de passe viennent des fichiers générés par
    les étapes 3d/3e du banc et ne sont jamais affichés ;
  - un jeton Vault à politique minimale (`secrets/vault-token-com-01`) :
    lecture de SES seuls chemins + HMAC de SA seule clé ;
  - le client Keycloak M2M `core-com-01-audit-client` (scope exact
    `core_obs_01.ingest`, audience `core-obs-01`) ;
  - l'admission de ce client dans l'instance CORE-OBS-01 commune ;
  - le secret M2M dans Vault (`agrikonnect/test/core-obs-01/m2m/...`) ;
  - `runtime-core-com-01.json` : chemins et adresses, aucun secret en clair.

À lancer APRÈS les étapes 3d/3e (mots de passe) et AVANT le démarrage d'OBS.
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
PG_HOST = os.environ.get('PG_HOST', '127.0.0.1')
PG_PORT = int(os.environ.get('PG_PORT', '55433'))
REALM = 'agrikonnect-test'
SERVICE = 'core-com-01'
TRANSIT_KEY = 'com01-audit-integrity'
AUDIT_CLIENT = 'core-com-01-audit-client'
RUNTIME_KV = f'agrikonnect/test/{SERVICE}/runtime'
M2M_KV = f'agrikonnect/test/core-obs-01/m2m/{AUDIT_CLIENT}'


def password(n: int = 48) -> str:
    """Secret aléatoire cryptographiquement sûr (lettres et chiffres)."""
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


def lire_pw(nom: str) -> str:
    """Mot de passe généré par les étapes 3d/3e ; absent = erreur explicite."""
    chemin = TEST_ROOT / 'secrets' / f'{nom}.pw'
    if not chemin.exists():
        raise SystemExit(f'{chemin.name} absent : lancer d’abord le provisionnement des schémas DB_02.')
    return chemin.read_text().strip()


def url_pg(role: str, mot_de_passe: str, schema: str) -> str:
    """URL PostgreSQL (mot de passe encodé) ; `schema` est lu par Prisma."""
    return (f'postgresql://{role}:{urllib.parse.quote(mot_de_passe, safe="")}'
            f'@{PG_HOST}:{PG_PORT}/AGRIKONNECT_DB_02?schema={schema}')


def keycloak_admin() -> str:
    """Jeton administrateur du realm master (identifiants de BANC uniquement)."""
    return request('POST', f'{KEYCLOAK}/realms/master/protocol/openid-connect/token', {
        'grant_type': 'password', 'client_id': 'admin-cli',
        'username': os.environ.get('KEYCLOAK_ADMIN', 'admin'),
        'password': os.environ.get('KEYCLOAK_ADMIN_PASSWORD', 'admin-test-only'),
    }, form=True)['access_token']


def provision_transit_key() -> None:
    """Clé Transit dédiée à la signature d'audit de CORE-COM (idempotent)."""
    try:
        vault('POST', f'transit/keys/{TRANSIT_KEY}', {'type': 'hmac', 'key_size': 32, 'exportable': False})
    except urllib.error.HTTPError as error:
        if error.code not in (400, 409):
            raise


def provision_vault() -> None:
    """Secrets d'exécution (KV v2), politique minimale et jeton de CORE-COM."""
    secrets_dir = TEST_ROOT / 'secrets'
    secrets_dir.mkdir(parents=True, exist_ok=True)
    vault('POST', f'secret/data/{RUNTIME_KV}', {'data': {
        'DATABASE_URL': url_pg('core_communication_runtime', lire_pw('comm-runtime'), 'core_communication'),
        'OFFLINE_SYNC_DATABASE_URL': url_pg('core_offline_sync_runtime', lire_pw('offsync-runtime'), 'core_offline_sync'),
    }})
    policy = '\n'.join([
        f'path "secret/data/{RUNTIME_KV}" {{ capabilities = ["read"] }}',
        f'path "secret/data/{M2M_KV}" {{ capabilities = ["read"] }}',
        f'path "transit/hmac/{TRANSIT_KEY}" {{ capabilities = ["update"] }}',
        f'path "transit/keys/{TRANSIT_KEY}" {{ capabilities = ["read"] }}',
        '',
    ])
    vault('PUT', f'sys/policies/acl/{SERVICE}-test', {'policy': policy})
    jeton = vault('POST', 'auth/token/create', {
        'policies': [f'{SERVICE}-test'], 'ttl': '24h', 'renewable': True
    })['auth']['client_token']
    ecrire_secret(secrets_dir / 'vault-token-com-01', jeton)


def provision_keycloak() -> str:
    """Client M2M d'audit : scope exact, audience OBS, jeton vérifié."""
    secrets_dir = TEST_ROOT / 'secrets'
    m2m_file = secrets_dir / 'com-01-m2m-clients.json'
    m2m: dict[str, str] = json.loads(m2m_file.read_text()) if m2m_file.exists() else {}
    token = keycloak_admin()
    try:
        request('POST', f'{KEYCLOAK}/admin/realms/{REALM}/client-scopes', {
            'name': 'core_obs_01.ingest', 'protocol': 'openid-connect',
            'attributes': {'include.in.token.scope': 'true', 'display.on.consent.screen': 'false'}
        }, token=token)
    except urllib.error.HTTPError as error:
        if error.code != 409:
            raise
    scopes = {i['name']: i['id'] for i in request('GET', f'{KEYCLOAK}/admin/realms/{REALM}/client-scopes', token=token)}

    secret = m2m.get(AUDIT_CLIENT) or password()
    m2m[AUDIT_CLIENT] = secret
    payload = {
        'clientId': AUDIT_CLIENT, 'enabled': True, 'protocol': 'openid-connect', 'publicClient': False,
        'secret': secret, 'serviceAccountsEnabled': True, 'standardFlowEnabled': False,
        'directAccessGrantsEnabled': False, 'fullScopeAllowed': False,
        'attributes': {'access.token.lifespan': '300'},
        'protocolMappers': [{
            'name': 'audience-core-obs-01', 'protocol': 'openid-connect', 'protocolMapper': 'oidc-audience-mapper',
            'config': {'included.custom.audience': 'core-obs-01', 'id.token.claim': 'false', 'access.token.claim': 'true'}
        }]
    }
    try:
        request('POST', f'{KEYCLOAK}/admin/realms/{REALM}/clients', payload, token=token)
    except urllib.error.HTTPError as error:
        if error.code != 409:
            raise
    interne = request('GET', f'{KEYCLOAK}/admin/realms/{REALM}/clients?clientId={AUDIT_CLIENT}', token=token)[0]['id']
    # Rejeu : resynchroniser secret et mappers, puis scopes par défaut EXACTS.
    existant = request('GET', f'{KEYCLOAK}/admin/realms/{REALM}/clients/{interne}', token=token)
    request('PUT', f'{KEYCLOAK}/admin/realms/{REALM}/clients/{interne}', {**existant, **payload}, token=token)
    for item in request('GET', f'{KEYCLOAK}/admin/realms/{REALM}/clients/{interne}/default-client-scopes', token=token):
        request('DELETE', f"{KEYCLOAK}/admin/realms/{REALM}/clients/{interne}/default-client-scopes/{item['id']}", token=token)
    request('PUT', f"{KEYCLOAK}/admin/realms/{REALM}/clients/{interne}/default-client-scopes/{scopes['core_obs_01.ingest']}", token=token)

    # Vérification immédiate : le client obtient un jeton réel.
    data = request('POST', f'{KEYCLOAK}/realms/{REALM}/protocol/openid-connect/token', {
        'grant_type': 'client_credentials', 'client_id': AUDIT_CLIENT, 'client_secret': secret
    }, form=True)
    assert data.get('access_token'), f'Jeton refusé pour {AUDIT_CLIENT}'
    ecrire_secret(m2m_file, json.dumps(m2m, indent=2))

    # Admission du client d'audit dans l'instance CORE-OBS-01 commune.
    obs_runtime = TEST_ROOT / 'runtime-settings.json'
    if obs_runtime.exists():
        reglages = json.loads(obs_runtime.read_text())
        admis = reglages['oidc']['allowedClientIds']
        if AUDIT_CLIENT not in admis:
            admis.append(AUDIT_CLIENT)
        ecrire_secret(obs_runtime, json.dumps(reglages, indent=2) + '\n')

    # Secret M2M exposé à CORE-COM via Vault uniquement.
    vault('POST', f'secret/data/{M2M_KV}', {'data': {'client_secret': secret}})
    return AUDIT_CLIENT


def write_runtime() -> Path:
    """Réglages des liens COMP-05 : chemins Vault et adresses, aucun secret."""
    reglages = {
        'environment': 'test',
        'vault': {
            'address': VAULT,
            'tokenFile': str(TEST_ROOT / 'secrets/vault-token-com-01'),
            'kvMount': 'secret',
            'requestTimeoutMs': 10000,
        },
        'secretsPath': RUNTIME_KV,
        'audit': {
            'obsEndpoint': 'http://127.0.0.1:13001',
            'tokenEndpoint': f'{KEYCLOAK}/realms/{REALM}/protocol/openid-connect/token',
            'clientId': AUDIT_CLIENT,
            'scope': 'core_obs_01.ingest',
            'credentialPath': M2M_KV,
            'transitKey': TRANSIT_KEY,
            'serviceName': SERVICE,
            'environment': 'test',
        },
        # Origine par défaut de l'instance de banc : V1 (seul consommateur réel).
        'origine': {'sourceBloc': 'BLOC1', 'sourceVersion': 'V1'},
    }
    chemin = TEST_ROOT / 'runtime-core-com-01.json'
    ecrire_secret(chemin, json.dumps(reglages, indent=2) + '\n')
    return chemin


def main() -> None:
    if not VAULT_TOKEN:
        raise SystemExit('VAULT_TOKEN (ou VAULT_ROOT_TOKEN) obligatoire : jeton racine du Vault de banc.')
    provision_transit_key()
    provision_vault()
    client = provision_keycloak()
    runtime = write_runtime()
    print(json.dumps({'vault': 'PROVISIONED', 'keycloakClients': [client],
                      'runtimeSettings': str(runtime), 'secretsPath': RUNTIME_KV}, indent=2))


if __name__ == '__main__':
    main()
