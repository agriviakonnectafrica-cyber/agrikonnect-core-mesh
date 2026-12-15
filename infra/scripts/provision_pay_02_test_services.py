#!/usr/bin/env python3
"""Provisioning du banc de test CORE-PAY-02.

Produit, pour l'environnement de test uniquement :
  - le secret DB runtime dans Vault KV v2 (`agrikonnect/test/core-pay-02/runtime-db`) ;
  - les secrets de SIGNATURE FOURNISSEUR dans Vault KV v2 — la clé n'est jamais
    écrite dans le workspace ni en base : seule la RÉFÉRENCE (`secret_ref`) est
    publiée dans le catalogue ;
  - le catalogue fournisseur (`config/pay-02-providers.json`) : données
    d'environnement, aucun secret, uniquement des chemins ;
  - les clients Keycloak M2M (`core-pay-02-reader`, `-operator`, `-reprocessor`,
    `-audit-client`) avec leur audience et leurs scopes ;
  - le fichier runtime (`runtime-core-pay-02.json`) consommé par le service.

Aucune valeur secrète n'est affichée : les secrets vont dans des fichiers 0600
sous TEST_ROOT/secrets, hors du dépôt.
"""
from __future__ import annotations

import json
import os
import secrets
import string
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TEST_ROOT = Path(os.environ.get('TEST_ROOT', '/tmp/agrikonnect-core-mesh-test'))
VAULT = os.environ.get('VAULT_ADDR', 'http://127.0.0.1:18200')
VAULT_TOKEN = os.environ.get('VAULT_TOKEN', 'test-root-token-not-production')
KEYCLOAK = os.environ.get('KEYCLOAK_URL', 'http://127.0.0.1:18080')
REALM = 'agrikonnect-test'
SERVICE = 'core-pay-02'
AUDIENCE = 'core-pay-02'

# Fournisseurs de TEST. Un seul est complètement instrumenté (HMAC), un second
# sert à prouver le refus d'un fournisseur non déclaré, un troisième est
# désactivé pour prouver le fail-closed.
PROVIDERS = [
    {
        'providerCode': 'acme-pay',
        'environment': 'sandbox',
        'signatureAlgorithm': 'HMAC_SHA256',
        'keyStorage': 'VAULT_KV_V2',
        'secretRef': 'agrikonnect/test/core-pay-02/providers/acme-pay-sandbox#webhook_secret',
        'notificationTypes': ['payment.authorized', 'payment.captured', 'payment.failed'],
        'enabled': True,
    },
    {
        'providerCode': 'zenith-gateway',
        'environment': 'sandbox',
        'signatureAlgorithm': 'HMAC_SHA256',
        'keyStorage': 'VAULT_KV_V2',
        'secretRef': 'agrikonnect/test/core-pay-02/providers/zenith-gateway-sandbox#webhook_secret',
        'notificationTypes': ['payment.settled'],
        'enabled': True,
    },
]


def password(n: int = 32) -> str:
    alphabet = string.ascii_letters + string.digits
    return ''.join(secrets.choice(alphabet) for _ in range(n))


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
        raw = response.read().decode()
        return json.loads(raw) if raw else {}


def vault(method, path, payload=None):
    return request(method, f'{VAULT}/v1/{path}', payload, token=VAULT_TOKEN)


def keycloak_admin():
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


def provision_vault():
    secrets_dir = TEST_ROOT / 'secrets'
    secrets_dir.mkdir(parents=True, exist_ok=True)

    db_file = secrets_dir / 'pay-02-db-passwords.json'
    if db_file.exists():
        db = json.loads(db_file.read_text())
        runtime_password, migrator_password = db['runtime'], db['migrator']
    else:
        runtime_password, migrator_password = password(), password()
        db_file.write_text(json.dumps({'runtime': runtime_password, 'migrator': migrator_password}, indent=2))
        db_file.chmod(0o600)

    vault('POST', f'secret/data/agrikonnect/test/{SERVICE}/runtime-db', {
        'data': {'username': 'core_pay_02_runtime', 'password': runtime_password}
    })
    vault('POST', f'secret/data/agrikonnect/test/{SERVICE}/migrator-db', {
        'data': {'username': 'core_pay_02_migrator', 'password': migrator_password}
    })

    # Secrets de signature fournisseur — valeur aléatoire, jamais écrite au dépôt.
    provider_secrets: dict[str, str] = {}
    for provider in PROVIDERS:
        path, _, field = provider['secretRef'].partition('#')
        key = f"{provider['providerCode']}/{provider['environment']}"
        existing = secrets_dir / 'pay-02-provider-secrets.json'
        if existing.exists():
            known = json.loads(existing.read_text())
        else:
            known = {}
        secret = known.get(key) or password(48)
        provider_secrets[key] = secret
        vault('POST', f'secret/data/{path}', {'data': {field: secret}})
    secrets_file = secrets_dir / 'pay-02-provider-secrets.json'
    secrets_file.write_text(json.dumps(provider_secrets, indent=2))
    secrets_file.chmod(0o600)

    policy = '\n'.join([
        'path "secret/data/agrikonnect/test/core-mesh/config" { capabilities = ["read"] }',
        'path "secret/data/agrikonnect/test/core-pay-02/*" { capabilities = ["read"] }',
        'path "secret/data/agrikonnect/test/core-pay-02/providers/*" { capabilities = ["read"] }',
        'path "secret/data/agrikonnect/test/core-obs-01/m2m/core-pay-02-audit-client" { capabilities = ["read"] }',
        'path "transit/hmac/pay02-audit-integrity" { capabilities = ["update"] }',
        'path "transit/keys/pay02-audit-integrity" { capabilities = ["read"] }',
        '',
    ])
    vault('PUT', f'sys/policies/acl/{SERVICE}-test', {'policy': policy})
    token = vault('POST', 'auth/token/create', {
        'policies': [f'{SERVICE}-test'], 'ttl': '24h', 'renewable': True
    })['auth']['client_token']
    (secrets_dir / 'vault-token-pay-02').write_text(token)
    (secrets_dir / 'vault-token-pay-02').chmod(0o600)
    return runtime_password, migrator_password, provider_secrets


def provision_keycloak():
    secrets_dir = TEST_ROOT / 'secrets'
    m2m_file = secrets_dir / 'pay-02-m2m-clients.json'
    m2m: dict[str, str] = json.loads(m2m_file.read_text()) if m2m_file.exists() else {}

    token = keycloak_admin()
    clients = {
        'core-pay-02-reader': ['core_pay_02.read'],
        'core-pay-02-operator': ['core_pay_02.read', 'core_pay_02.operate'],
        'core-pay-02-reprocessor': ['core_pay_02.read', 'core_pay_02.reprocess'],
        'core-pay-02-audit-client': ['core_obs_01.ingest'],
    }

    # Scopes clients (idempotent : 409 = déjà présent). Le scope d'ingestion OBS
    # est créé ici aussi : le client d'audit en a besoin pour écrire ses traces.
    for scope in ['core_pay_02.read', 'core_pay_02.operate', 'core_pay_02.reprocess', 'core_obs_01.ingest']:
        try:
            request('POST', f'{KEYCLOAK}/admin/realms/{REALM}/client-scopes', {
                'name': scope, 'protocol': 'openid-connect',
                'attributes': {'include.in.token.scope': 'true', 'display.on.consent.screen': 'false'}
            }, token=token)
        except urllib.error.HTTPError as error:
            if error.code != 409:
                raise
    existing_scopes = {
        item['name']: item['id']
        for item in request('GET', f'{KEYCLOAK}/admin/realms/{REALM}/client-scopes', token=token)
    }

    for client, scopes in clients.items():
        secret = m2m.get(client) or password(48)
        m2m[client] = secret
        audience = 'core-obs-01' if client == 'core-pay-02-audit-client' else AUDIENCE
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
        found = request('GET', f'{KEYCLOAK}/admin/realms/{REALM}/clients?clientId={client}', token=token)
        internal_id = found[0]['id']
        # Rejeu : resynchroniser le secret et les mappers (leçon R1 §5, défaut 4).
        existing = request('GET', f'{KEYCLOAK}/admin/realms/{REALM}/clients/{internal_id}', token=token)
        request('PUT', f'{KEYCLOAK}/admin/realms/{REALM}/clients/{internal_id}', {**existing, **payload}, token=token)
        # Scopes par défaut exacts.
        for item in request('GET', f'{KEYCLOAK}/admin/realms/{REALM}/clients/{internal_id}/default-client-scopes', token=token):
            request('DELETE', f"{KEYCLOAK}/admin/realms/{REALM}/clients/{internal_id}/default-client-scopes/{item['id']}", token=token)
        for scope in scopes:
            request('PUT', f"{KEYCLOAK}/admin/realms/{REALM}/clients/{internal_id}/default-client-scopes/{existing_scopes[scope]}", token=token)

    # Vérification immédiate : chaque client obtient un jeton réel.
    verified = []
    for client in clients:
        data = request('POST', f'{KEYCLOAK}/realms/{REALM}/protocol/openid-connect/token', {
            'grant_type': 'client_credentials', 'client_id': client, 'client_secret': m2m[client]
        }, form=True)
        assert data.get('access_token'), f'Jeton refusé pour {client}'
        verified.append(client)

    m2m_file.write_text(json.dumps(m2m, indent=2))
    m2m_file.chmod(0o600)

    # CORE-OBS-01 doit ACCEPTER le client d'audit de CORE-PAY-02 : son audience
    # est `core-obs-01`, et sa liste d'admission est explicite (aucun client
    # implicite). On ajoute donc le client au runtime d'OBS, comme le font les
    # scripts des autres services.
    obs_runtime = TEST_ROOT / 'runtime-settings.json'
    if obs_runtime.exists():
        settings = json.loads(obs_runtime.read_text())
        allowed = settings['oidc']['allowedClientIds']
        if 'core-pay-02-audit-client' not in allowed:
            allowed.append('core-pay-02-audit-client')
        obs_runtime.write_text(json.dumps(settings, indent=2) + '\n')
        obs_runtime.chmod(0o600)

    # Secret M2M d'audit exposé à CORE-PAY-02 dans Vault (jamais au dépôt).
    vault('POST', 'secret/data/agrikonnect/test/core-obs-01/m2m/core-pay-02-audit-client', {
        'data': {'client_secret': m2m['core-pay-02-audit-client']}
    })
    return verified


def write_catalog():
    config_dir = TEST_ROOT / 'config'
    config_dir.mkdir(parents=True, exist_ok=True)
    path = config_dir / 'pay-02-providers.json'
    path.write_text(json.dumps({'providers': PROVIDERS}, indent=2) + '\n')
    path.chmod(0o600)
    return path


def write_runtime():
    settings = {
        'environment': 'test',
        'serviceName': 'CORE-PAY-02',
        'serviceVersion': '1.0.0',
        'httpPort': 13020,
        'logLevel': 'INFO',
        'dataClassification': 'SECRET',
        'vault': {
            'address': VAULT,
            'tokenFile': str(TEST_ROOT / 'secrets/vault-token-pay-02'),
            'kvMount': 'secret',
            'configSecretPath': 'agrikonnect/test/core-mesh/config',
            'requestTimeoutMs': 10000
        },
        'database': {
            'host': '127.0.0.1', 'port': 55433, 'database': 'AGRIKONNECT_DB_01',
            'schema': 'core_payment_webhook', 'user': 'core_pay_02_runtime',
            'passwordVaultPath': 'agrikonnect/test/core-pay-02/runtime-db',
            'poolMin': 1, 'poolMax': 10, 'connectionTimeoutMs': 5000,
            'statementTimeoutMs': 15000, 'applicationName': 'core-pay-02-test'
        },
        'oidc': {
            'issuer': f'{KEYCLOAK}/realms/{REALM}',
            'jwksUri': f'{KEYCLOAK}/realms/{REALM}/protocol/openid-connect/certs',
            'audience': AUDIENCE,
            'allowedClientIds': [
                'core-pay-02-reader', 'core-pay-02-operator', 'core-pay-02-reprocessor'
            ],
            'allowedAlgorithms': ['RS256'],
            'allowedTokenTypes': ['Bearer'],
            'clockToleranceSeconds': 30,
            'jwksCacheMaxAgeMs': 300000
        },
        'redis': {
            'host': '127.0.0.1', 'port': 56380, 'db': 0,
            'streamPrefix': 'core-mesh',
            'credentialPath': 'agrikonnect/test/key-usages/redis-credential-CORE-PAY-02'
        },
        # Bloc `audit` OBLIGATOIRE du socle core-common (AuditSettings) : il decrit
        # l'ancrage local des preuves d'integrite, pas un secret.
        'audit': {
            'transitKeyName': 'pay02-audit-integrity',
            'keyReference': 'agrikonnect/<env>/core-pay-02/audit-integrity',
            'checkerReference': 'core-pay-02-integrity-checker',
            'proofDirectory': str(TEST_ROOT / 'proofs-pay-02/main'),
            'anchorCopyDirectories': [
                str(TEST_ROOT / 'proofs-pay-02/offline-A'),
                str(TEST_ROOT / 'proofs-pay-02/offline-B'),
            ],
            'batchPeriodParameter': 'core.audit.batch_period',
        },
        'auditEndpoint': 'http://127.0.0.1:13001',
        'auditSigningKey': 'pay02-audit-integrity',
        'auditClient': {
            'clientId': 'core-pay-02-audit-client',
            'scope': 'core_obs_01.ingest',
            'credentialPath': 'agrikonnect/test/core-obs-01/m2m/core-pay-02-audit-client',
        },
        'otel': {'samplingRatio': 1},
    }
    path = TEST_ROOT / 'runtime-core-pay-02.json'
    path.write_text(json.dumps(settings, indent=2) + '\n')
    path.chmod(0o600)
    return path


def provision_transit_key():
    """Clé Transit dédiée à l'audit CORE-PAY-02 (HMAC, non exportable)."""
    try:
        vault('POST', 'transit/keys/pay02-audit-integrity', {
            'type': 'hmac', 'key_size': 32, 'exportable': False
        })
    except urllib.error.HTTPError as error:
        if error.code not in (400, 409):
            raise


def main():
    (TEST_ROOT / 'logs').mkdir(parents=True, exist_ok=True)
    provision_transit_key()
    runtime_password, migrator_password, _ = provision_vault()
    verified = provision_keycloak()
    catalog = write_catalog()
    runtime = write_runtime()
    print(json.dumps({
        'vault': 'PROVISIONED',
        'keycloakClients': verified,
        'providerCatalog': str(catalog),
        'runtimeSettings': str(runtime),
        'providers': [f"{p['providerCode']}/{p['environment']}" for p in PROVIDERS],
    }, indent=2))


if __name__ == '__main__':
    main()
