#!/usr/bin/env python3
# =============================================================================
# Palier 3 Render : configuration de Vault et Keycloak, et fichiers de réglages
# (« Secret Files ») des services CORE-MESH.
#
# Principe : on REJOUE les fonctions validées des scripts du banc
# (infra/scripts/provision_*_test_services.py) contre le Vault et le Keycloak de
# Render, SANS leur partie PostgreSQL (déjà faite au palier 1, accès externe fermé),
# puis on adapte le résultat à Render :
#   1. mots de passe de base dans Vault réalignés sur ceux des rôles Render
#      ($ETAT/secrets, palier 1) — aucun mot de passe inconnu toléré ;
#   2. jetons Vault des services : 24 h sur le banc, non renouvelés par le code
#      (core-common/vault.client.ts) → recréés avec les MÊMES politiques et une
#      durée de 768 h (32 jours, maximum par défaut de Vault ; la base gratuite
#      expire elle aussi après 30 jours) ; les jetons de 24 h sont révoqués ;
#   3. fichiers de réglages réécrits : adresses internes (base, Key Value),
#      URL publiques (Vault, Keycloak, services), port 10000, chemins
#      /etc/secrets/… ; toute adresse locale restante fait échouer le script.
#
# Aucune valeur secrète n'est affichée : seulement des noms, des chemins et des
# comptes. Les fichiers produits (mode 600) sont dans $ETAT/fichiers-secrets/<service>/.
#
#   4. CORE-INT-01 (monté par bench-up.sh sur le banc) : jeton et politique dédiés,
#      mot de passe lu dans Vault ; fichiers annexes MDM-02, PAY-02, EVT-02.
#
# Usage (WSL) : python3 deploy/render/provisionner-services.py
#               python3 deploy/render/provisionner-services.py completer   (INT-01 et annexes seuls)
# Dépôt sur Render ensuite : PUT /v1/services/<id>/secret-files/<nom> pour chaque fichier.
# Prérequis : Vault descellé ; $ETAT/secrets/vault-init.json (jeton racine) ;
# $ETAT/secrets/keycloak-admin-amorcage.pw ; clone du dépôt dans COREMESH_ROOT.
# =============================================================================
import importlib.util, json, os, shutil, sys, urllib.error, urllib.request
from pathlib import Path

ETAT = Path(os.environ.get('ETAT', Path.home() / '.coremesh-render'))
RACINE = Path(os.environ.get('COREMESH_ROOT', Path(__file__).resolve().parents[2]))
VAULT = 'https://coremesh-vault.onrender.com'
KEYCLOAK = 'https://coremesh-keycloak.onrender.com'
PG_INTERNE, PG_PORT = 'dpg-dcimg2om7kps73ctlhbg-a', 5432
KV_INTERNE, KV_PORT = 'red-dcimg2om7kps73ctlh0g', 6379
# Ports du banc → service Render (URL publique HTTPS, seul chemin entre services gratuits).
PORTS = {13001: 'coremesh-obs-01', 13002: 'coremesh-mdm-01', 13003: 'coremesh-mdm-02', 13004: 'coremesh-evt-01',
         13005: 'coremesh-evt-02', 13010: 'coremesh-pay-01', 13020: 'coremesh-pay-02', 13030: 'coremesh-int-01'}
TTL_JETON = '768h'

PROVISION = ETAT / 'provision'                 # TEST_ROOT des scripts du banc (jetable)
SORTIE = ETAT / 'fichiers-secrets'
S_RENDER = ETAT / 'secrets'


def dire(*m):
    print('[palier3]', *m, flush=True)


# --------------------------------------------------------------------------- accès Vault (racine)
RACINE_JETON = json.load(open(S_RENDER / 'vault-init.json'))['root_token']


def vault(methode, chemin, corps=None, jeton=None):
    req = urllib.request.Request(f'{VAULT}/v1/{chemin}', data=None if corps is None else json.dumps(corps).encode(),
                                 method=methode, headers={'X-Vault-Token': jeton or RACINE_JETON, 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=60) as r:
        brut = r.read()
        return json.loads(brut) if brut else {}


# --------------------------------------------------------------------------- 0. préparation
def preparer():
    etat = vault('GET', 'sys/seal-status')
    if etat['sealed']:
        sys.exit('Vault est scellé : descellement par le fondateur requis avant ce script.')
    montages = vault('GET', 'sys/mounts')
    if 'secret/' not in montages:
        vault('POST', 'sys/mounts/secret', {'type': 'kv', 'options': {'version': '2'}})
    if 'transit/' not in montages:
        vault('POST', 'sys/mounts/transit', {'type': 'transit'})
    dire('Vault descellé ; montages secret/ (KV v2) et transit/ présents')
    # TEST_ROOT jetable, alimenté avec les mots de passe Render (réutilisés par les scripts).
    if PROVISION.exists():
        shutil.rmtree(PROVISION)
    (PROVISION / 'secrets').mkdir(parents=True)
    (PROVISION / 'logs').mkdir()
    for f in S_RENDER.iterdir():
        if f.suffix in ('.json', '.pw', '.txt') and f.name not in ('vault-init.json',):
            shutil.copy2(f, PROVISION / 'secrets' / f.name)
    os.chmod(PROVISION, 0o700)
    os.environ.update({
        'TEST_ROOT': str(PROVISION), 'COREMESH_ROOT': str(RACINE),
        'VAULT_ADDR': VAULT, 'VAULT_ROOT_TOKEN': RACINE_JETON, 'VAULT_TOKEN': RACINE_JETON,
        'KEYCLOAK_URL': KEYCLOAK, 'KEYCLOAK_ADMIN': 'kc-amorcage',
        'KEYCLOAK_ADMIN_PASSWORD': (S_RENDER / 'keycloak-admin-amorcage.pw').read_text().strip(),
        'AUDIT_ENDPOINT': 'http://127.0.0.1:13001',
    })


def charger(nom):
    chemin = RACINE / 'infra/scripts' / f'{nom}.py'
    spec = importlib.util.spec_from_file_location(nom, chemin)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# --------------------------------------------------------------------------- 1. scripts du banc (sans PostgreSQL)
def rejouer_scripts():
    obs = charger('provision_test_services')
    mot = obs.provision_vault(); obs.provision_keycloak(); obs.write_runtime(mot)
    dire('OK CORE-OBS-01 (Vault, Keycloak, réglages)')
    for nom, patch in (('provision_mdm_01_test_services', 'patch_obs_settings_for_mdm_audit'),
                       ('provision_mdm_02_test_services', 'patch_obs_settings_for_mdm02_audit'),
                       ('provision_evt_01_test_services', 'patch_obs_settings_for_evt01_audit'),
                       ('provision_evt_02_test_services', 'patch_obs_settings_for_evt02_audit')):
        m = charger(nom)
        _, _, m2m = m.provision_vault()
        m.provision_keycloak(m2m)
        m.write_runtime()
        getattr(m, patch)()
        dire('OK', nom.replace('provision_', '').replace('_test_services', '').upper(), '(Vault, Keycloak, réglages, client d’audit OBS)')
    for nom in ('provision_pay_01_test_services', 'provision_pay_02_test_services', 'provision_com_01_test_services'):
        charger(nom).main()
        dire('OK', nom.replace('provision_', '').replace('_test_services', '').upper())


# --------------------------------------------------------------------------- 2. mots de passe Render dans Vault
def mots_de_passe_render():
    """Rôle PostgreSQL → mot de passe Render (fichiers du palier 1)."""
    carte = {}
    for fichier, prefixe in (('db-passwords.json', 'core_obs_01'), ('int-01-db-passwords.json', 'core_int_01'),
                             ('pay-01-db-passwords.json', 'core_pay_01'), ('pay-02-db-passwords.json', 'core_pay_02'),
                             ('mdm-01-db-passwords.json', 'core_mdm_01'), ('mdm-02-db-passwords.json', 'core_mdm_02'),
                             ('evt-01-db-passwords.json', 'core_evt_01'), ('evt-02-db-passwords.json', 'core_evt_02')):
        d = json.load(open(S_RENDER / fichier))
        carte[f'{prefixe}_runtime'], carte[f'{prefixe}_migrator'] = d['runtime'], d['migrator']
    for fichier, role in (('comm-runtime.pw', 'core_communication_runtime'), ('comm-migrator.pw', 'core_communication_migrator'),
                          ('offsync-runtime.pw', 'core_offline_sync_runtime'), ('offsync-migrator.pw', 'core_offline_sync_migrator'),
                          ('comm-outbox-reader.pw', 'core_evt_02_comm_outbox_reader'),
                          ('evt-02-connector-password.txt', 'core_evt_02_outbox_connector')):
        carte[role] = (S_RENDER / fichier).read_text().strip()
    return carte


def parcourir_kv(prefixe='agrikonnect/'):
    # LIST passe par GET ?list=true (urllib et certains relais refusent la méthode LIST).
    # 404 = dossier vide ; toute autre erreur arrête le script (pas d'échec silencieux).
    try:
        cles = vault('GET', f'secret/metadata/{prefixe}?list=true')['data']['keys']
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return
        raise
    for c in cles:
        if c.endswith('/'):
            yield from parcourir_kv(prefixe + c)
        else:
            yield prefixe + c


def realigner_mots_de_passe():
    carte = mots_de_passe_render()
    alignes, inconnus = 0, []
    for chemin in parcourir_kv():
        donnees = vault('GET', f'secret/data/{chemin}')['data']['data']
        role = donnees.get('username') or donnees.get('user')
        if not role or not str(role).startswith('core_') or 'password' not in donnees:
            continue
        if role not in carte:
            inconnus.append(f'{chemin} ({role})')
            continue
        if donnees['password'] != carte[role]:
            donnees['password'] = carte[role]
            vault('POST', f'secret/data/{chemin}', {'data': donnees})
        alignes += 1
    dire(f'mots de passe de base dans Vault alignés sur Render : {alignes} ; rôles inconnus : {len(inconnus)}')
    if inconnus:
        sys.exit('ÉCHEC : rôles sans mot de passe Render : ' + ', '.join(inconnus))


# --------------------------------------------------------------------------- 3. jetons 768 h
def jetons_longs():
    nouveaux = {}
    for f in sorted((PROVISION / 'secrets').glob('vault-token*')):
        ancien = f.read_text().strip()
        info = vault('POST', 'auth/token/lookup', {'token': ancien})['data']
        politiques = [p for p in info['policies'] if p != 'default']
        neuf = vault('POST', 'auth/token/create', {'policies': politiques, 'ttl': TTL_JETON, 'renewable': True,
                                                   'display_name': f.name, 'meta': {'palier': '3-render'}})['auth']
        vault('POST', 'auth/token/revoke', {'token': ancien})
        f.write_text(neuf['client_token']); os.chmod(f, 0o600)
        nouveaux[f.name] = (politiques, neuf['lease_duration'])
    for nom, (pol, duree) in nouveaux.items():
        dire(f'jeton {nom} : politiques {pol}, durée {duree // 3600} h')
    return nouveaux


# --------------------------------------------------------------------------- 4. fichiers de réglages Render
def adapter(objet, fichiers_a_livrer):
    """Réécrit récursivement un réglage du banc pour Render ; note les fichiers à livrer."""
    if isinstance(objet, dict):
        res = {}
        for cle, val in objet.items():
            if cle in ('httpPort', 'port') and val in PORTS:
                res[cle] = 10000 if cle == 'httpPort' else val
            res[cle] = adapter(val, fichiers_a_livrer) if cle not in res else res[cle]
        if res.get('host') == '127.0.0.1' and res.get('port') == 55433:
            res['host'], res['port'] = PG_INTERNE, PG_PORT
        if res.get('host') == '127.0.0.1' and res.get('port') in (56380, 6379, 16379):
            res['host'], res['port'] = KV_INTERNE, KV_PORT
        if 'httpPort' in res:
            res['httpPort'] = 10000
        return res
    if isinstance(objet, list):
        return [adapter(v, fichiers_a_livrer) for v in objet]
    if isinstance(objet, str):
        for port, service in PORTS.items():
            objet = objet.replace(f'http://127.0.0.1:{port}', f'https://{service}.onrender.com')
        objet = objet.replace('http://127.0.0.1:18200', VAULT).replace('http://127.0.0.1:18080', KEYCLOAK)
        if objet.startswith(str(PROVISION)):
            relatif = Path(objet).relative_to(PROVISION)
            if relatif.parts[0] == 'secrets':
                fichiers_a_livrer.add(relatif.name)
                return f'/etc/secrets/{relatif.name}'
            if relatif.parts[0].startswith('proofs'):  # dossiers de preuves : éphémères sur Render
                return '/tmp/coremesh/' + '/'.join(relatif.parts)
            fichiers_a_livrer.add(relatif.name)
            return f'/etc/secrets/{relatif.name}'
        if objet.startswith(str(RACINE)):
            return str(Path(objet).relative_to(RACINE))
        return objet
    return objet


REGLAGES = {  # service Render → fichier de réglages produit par le banc
    'coremesh-obs-01': 'runtime-settings.json', 'coremesh-mdm-01': 'runtime-mdm-01.json',
    'coremesh-mdm-02': 'runtime-core-mdm-02.json', 'coremesh-evt-01': 'runtime-core-evt-01.json',
    'coremesh-evt-02': 'runtime-core-evt-02.json', 'coremesh-pay-01': 'runtime-core-pay-01.json',
    'coremesh-pay-02': 'runtime-core-pay-02.json', 'coremesh-com-01': 'runtime-core-com-01.json',
}


def produire_fichiers():
    if SORTIE.exists():
        shutil.rmtree(SORTIE)
    SORTIE.mkdir(mode=0o700)
    bilan = {}
    for service, source in REGLAGES.items():
        brut = json.load(open(PROVISION / source))
        a_livrer = set()
        reglage = adapter(brut, a_livrer)
        texte = json.dumps(reglage, indent=2, ensure_ascii=False)
        for interdit in ('127.0.0.1', 'localhost', str(PROVISION), str(Path.home())):
            if interdit in texte:
                sys.exit(f'ÉCHEC : {service} contient encore « {interdit} »')
        dossier = SORTIE / service
        dossier.mkdir(mode=0o700)
        nom = 'core-com-links-runtime.json' if service == 'coremesh-com-01' else 'core-runtime.json'
        (dossier / nom).write_text(texte + '\n')
        for f in a_livrer:
            source_f = PROVISION / 'secrets' / f if (PROVISION / 'secrets' / f).exists() else PROVISION / f
            if not source_f.exists():
                sys.exit(f'ÉCHEC : fichier {f} référencé par {service} introuvable')
            shutil.copy2(source_f, dossier / f)
        for f in dossier.iterdir():
            os.chmod(f, 0o600)
        bilan[service] = sorted(p.name for p in dossier.iterdir())
    for service, fichiers in bilan.items():
        dire(f'{service} : {", ".join(fichiers)}')
    return bilan


# --------------------------------------------------------------------------- 5. CORE-INT-01
# Sur le banc, INT-01 est monté par services/core-int-01/test/helpers/bench-up.sh avec
# le jeton RACINE de Vault et son mot de passe de base écrit dans le réglage. Sur Render :
#   - jeton dédié, politique au moindre privilège calquée sur celle d'OBS ;
#   - mot de passe lu dans Vault (database.passwordVaultPath, prévu par core-common),
#     donc absent du fichier de réglages.
POLITIQUE_INT01 = '''path "secret/data/core/config/parameters" { capabilities = ["read"] }
path "secret/data/core/int-01/*" { capabilities = ["read"] }
path "transit/hmac/int01-audit-integrity" { capabilities = ["update"] }
path "transit/verify/int01-audit-integrity" { capabilities = ["update"] }
path "transit/keys/int01-audit-integrity" { capabilities = ["read", "update"] }
path "transit/keys/int01-audit-integrity/rotate" { capabilities = ["update"] }
'''


def keycloak_admin():
    """Jeton d'administration Keycloak (compte d'amorçage, realm master)."""
    import urllib.parse
    corps = urllib.parse.urlencode({'grant_type': 'password', 'client_id': 'admin-cli', 'username': 'kc-amorcage',
                                    'password': (S_RENDER / 'keycloak-admin-amorcage.pw').read_text().strip()}).encode()
    req = urllib.request.Request(f'{KEYCLOAK}/realms/master/protocol/openid-connect/token', data=corps,
                                 headers={'Content-Type': 'application/x-www-form-urlencoded'})
    return json.load(urllib.request.urlopen(req, timeout=60))['access_token']


def kc(methode, chemin, jeton, corps=None):
    req = urllib.request.Request(f'{KEYCLOAK}{chemin}', data=None if corps is None else json.dumps(corps).encode(),
                                 method=methode, headers={'Authorization': 'Bearer ' + jeton, 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            brut = r.read()
            return r.status, (json.loads(brut) if brut.strip() else None)
    except urllib.error.HTTPError as e:
        return e.code, None


def provisionner_int01():
    import secrets as alea
    # Clé transit d'intégrité d'audit (créée si absente).
    try:
        vault('GET', 'transit/keys/int01-audit-integrity')
    except urllib.error.HTTPError:
        vault('POST', 'transit/keys/int01-audit-integrity', {})
    # Secrets INT-01 : générés une fois (192 bits), conservés hors dépôt en mode 600.
    fichier = S_RENDER / 'int01-render.json'
    if not fichier.exists():
        descripteur = os.open(fichier, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descripteur, 'w') as f:
            json.dump({cle: alea.token_hex(24) for cle in ('service', 'audit', 'erp')}, f)
    s = json.load(open(fichier))
    mdp = json.load(open(S_RENDER / 'int-01-db-passwords.json'))
    vault('POST', 'secret/data/core/int-01/connectors/erp-legacy/credentials', {'data': {'username': 'erp-svc', 'password': s['erp']}})
    vault('POST', 'secret/data/core/int-01/audit/client-credentials', {'data': {'clientId': 'core-int-01-audit', 'clientSecret': s['audit']}})
    vault('POST', 'secret/data/core/int-01/runtime-db', {'data': {'username': 'core_int_01_runtime', 'password': mdp['runtime']}})
    params = json.load(open(RACINE / 'infra/config/81-parameters.json'))
    liste = params['parameters'] if isinstance(params, dict) else params
    donnees = {p['key']: (p['value'] if p.get('value') is not None else p.get('default')) for p in liste
               if (p.get('value') if p.get('value') is not None else p.get('default')) is not None}
    vault('POST', 'secret/data/core/config/parameters', {'data': donnees})
    vault('PUT', 'sys/policies/acl/core-int-01-render', {'policy': POLITIQUE_INT01})
    jeton = vault('POST', 'auth/token/create', {'policies': ['core-int-01-render'], 'ttl': TTL_JETON, 'renewable': True,
                                                'display_name': 'vault-token-int-01', 'meta': {'palier': '3-render'}})['auth']
    cible = PROVISION / 'secrets' / 'vault-token-int-01'
    if cible.exists():  # rejeu : l'ancien jeton INT-01 est révoqué, jamais laissé orphelin
        try:
            vault('POST', 'auth/token/revoke', {'token': cible.read_text().strip()})
        except urllib.error.HTTPError:
            pass
    cible.write_text(jeton['client_token']); os.chmod(cible, 0o600)
    dire(f'INT-01 Vault : clé transit, 4 secrets, {len(donnees)} paramètres, politique core-int-01-render, jeton {jeton["lease_duration"] // 3600} h')

    # Keycloak : scopes, deux clients M2M, audiences (zéro confiance, comme le banc).
    t = keycloak_admin()
    R = '/admin/realms/agrikonnect-test'
    scopes = {x['name']: x for x in (kc('GET', f'{R}/client-scopes', t)[1] or [])}
    for nom in ('core_int_01.read', 'core_int_01.write', 'core_int_01.operate', 'core_obs_01.ingest'):
        if nom not in scopes:
            kc('POST', f'{R}/client-scopes', t, {'name': nom, 'protocol': 'openid-connect',
               'attributes': {'include.in.token.scope': 'true', 'display.on.consent.screen': 'false'}})
    scopes = {x['name']: x for x in (kc('GET', f'{R}/client-scopes', t)[1] or [])}
    ids = {}
    for cid, secret, aud in (('core-int-01-service', s['service'], 'core-int-01'), ('core-int-01-audit', s['audit'], 'core-obs-01')):
        kc('POST', f'{R}/clients', t, {'clientId': cid, 'enabled': True, 'serviceAccountsEnabled': True, 'publicClient': False,
                                       'standardFlowEnabled': False, 'directAccessGrantsEnabled': False, 'secret': secret,
                                       'attributes': {'access.token.lifespan': '300'}})
        ids[cid] = kc('GET', f'{R}/clients?clientId={cid}', t)[1][0]['id']
        rep = kc('GET', f'{R}/clients/{ids[cid]}', t)[1]
        rep['secret'] = secret  # client déjà présent : secret réaligné
        kc('PUT', f'{R}/clients/{ids[cid]}', t, rep)
        mappeurs = [m['name'] for m in (kc('GET', f'{R}/clients/{ids[cid]}/protocol-mappers/models', t)[1] or [])]
        if f'audience-{aud}' not in mappeurs:
            kc('POST', f'{R}/clients/{ids[cid]}/protocol-mappers/models', t,
               {'name': f'audience-{aud}', 'protocol': 'openid-connect', 'protocolMapper': 'oidc-audience-mapper',
                'config': {'included.custom.audience': aud, 'id.token.claim': 'false', 'access.token.claim': 'true'}})
    for nom in ('core_int_01.read', 'core_int_01.write', 'core_int_01.operate'):
        kc('PUT', f"{R}/clients/{ids['core-int-01-service']}/default-client-scopes/{scopes[nom]['id']}", t)
    kc('PUT', f"{R}/clients/{ids['core-int-01-audit']}/default-client-scopes/{scopes['core_obs_01.ingest']['id']}", t)
    dire('INT-01 Keycloak : 3 scopes, clients core-int-01-service et core-int-01-audit, audiences posées')

    # Réglage INT-01 (même contenu que le banc, adresses Render, sans mot de passe).
    int01 = {
        'environment': 'TEST_ETAPE_D', 'serviceVersion': '1.0.0', 'logLevel': 'INFO', 'dataClassification': 'CONFIDENTIEL',
        'vault': {'address': VAULT, 'tokenFile': '/etc/secrets/vault-token-int-01', 'kvMount': 'secret',
                  'configSecretPath': 'core/config/parameters', 'requestTimeoutMs': 5000},
        'redis': {'host': KV_INTERNE, 'port': KV_PORT, 'stream': 'core-mesh.integration.execution.v1'},
        'otel': {'samplingRatio': 0.0},
        'serviceName': 'core-int-01', 'httpPort': 10000,
        'database': {'host': PG_INTERNE, 'port': PG_PORT, 'database': 'AGRIKONNECT_DB_02', 'schema': 'core_external_integration',
                     'user': 'core_int_01_runtime', 'passwordVaultPath': 'core/int-01/runtime-db', 'poolMin': 1, 'poolMax': 6,
                     'connectionTimeoutMs': 5000, 'statementTimeoutMs': 15000, 'applicationName': 'core-int-01'},
        'oidc': {'issuer': f'{KEYCLOAK}/realms/agrikonnect-test',
                 'jwksUri': f'{KEYCLOAK}/realms/agrikonnect-test/protocol/openid-connect/certs',
                 'audience': 'core-int-01', 'allowedClientIds': ['core-int-01-service'], 'allowedAlgorithms': ['RS256'],
                 'allowedTokenTypes': ['Bearer'], 'clockToleranceSeconds': 30, 'jwksCacheMaxAgeMs': 300000},
        'audit': {'transitKeyName': 'int01-audit-integrity', 'keyReference': 'transit/keys/int01-audit-integrity',
                  'checkerReference': 'transit/keys/int01-audit-integrity', 'proofDirectory': '/tmp/coremesh/int-01/audit',
                  'anchorCopyDirectories': [], 'batchPeriodParameter': 'core.audit.batch_period'},
        'auditSigningKey': 'int01-audit-integrity',
        'auditEndpoint': 'https://coremesh-obs-01.onrender.com',
        'auditClient': {'clientId': 'core-int-01-audit', 'scope': 'core_obs_01.ingest',
                        'credentialPath': 'core/int-01/audit/client-credentials'},
    }
    dossier = SORTIE / 'coremesh-int-01'
    dossier.mkdir(mode=0o700, exist_ok=True)
    (dossier / 'core-runtime.json').write_text(json.dumps(int01, indent=2, ensure_ascii=False) + '\n')
    shutil.copy2(cible, dossier / 'vault-token-int-01')
    for f in dossier.iterdir():
        os.chmod(f, 0o600)
    # OBS commune : le client d'audit d'INT-01 y est déclaré (une seule OBS pour les huit services).
    obs = SORTIE / 'coremesh-obs-01' / 'core-runtime.json'
    r = json.load(open(obs))
    if 'core-int-01-audit' not in r['oidc']['allowedClientIds']:
        r['oidc']['allowedClientIds'].append('core-int-01-audit')
        obs.write_text(json.dumps(r, indent=2, ensure_ascii=False) + '\n')
    dire('INT-01 réglage écrit (sans mot de passe) ; client core-int-01-audit déclaré dans l’OBS commune')


# --------------------------------------------------------------------------- 6. fichiers annexes
ANNEXES = {  # service → (source, nom attendu par le Blueprint sous /etc/secrets)
    'coremesh-mdm-02': (PROVISION / 'config/namespace-policies.json', 'core-namespace-policies.json'),
    'coremesh-pay-02': (PROVISION / 'config/pay-02-providers.json', 'pay02-providers.json'),
    'coremesh-evt-02': (S_RENDER / 'evt-02-connector-password.txt', 'evt02-connector-password'),
}


def completer_annexes():
    for service, (source, nom) in ANNEXES.items():
        if not source.exists():
            sys.exit(f'ÉCHEC : annexe {source.name} absente pour {service}')
        texte = source.read_text()
        if '127.0.0.1' in texte or 'localhost' in texte:
            sys.exit(f'ÉCHEC : annexe {source.name} contient une adresse locale')
        cible = SORTIE / service / nom
        shutil.copy2(source, cible); os.chmod(cible, 0o600)
        dire(f'{service} : annexe {nom}')


if __name__ == '__main__':
    if sys.argv[1:] == ['completer']:  # reprise après les étapes 1 à 4 (aucun jeton recréé)
        provisionner_int01()
        completer_annexes()
    else:
        preparer()
        rejouer_scripts()
        realigner_mots_de_passe()
        jetons_longs()
        produire_fichiers()
        provisionner_int01()
        completer_annexes()
    dire('TERMINÉ')
