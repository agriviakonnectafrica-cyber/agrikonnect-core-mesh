#!/usr/bin/env bash
# =============================================================================
# SOURCE UNIQUE des mots de passe PostgreSQL du banc CORE-MESH (porte Q20-C).
#
# À SOURCER (`. infra/scripts/secrets-banc-pg.sh`), jamais à exécuter seul.
#
# Règles :
#  - aucun mot de passe n'est écrit dans le dépôt : tout est GÉNÉRÉ (48 caractères
#    hexadécimaux, `openssl rand`) puis rangé en mode 600 ;
#  - le mot de passe du superutilisateur `postgres` vit À CÔTÉ du cluster
#    (`$BANC_PG_ETAT`, persistant) : le cluster est en `scram-sha-256` et survit à
#    un nettoyage de /tmp ; perdre ce fichier fermerait l'accès au cluster du banc ;
#  - les mots de passe des rôles applicatifs vivent sous `$TEST_ROOT/secrets/`
#    (format JSON `{ "runtime": …, "migrator": … }`, celui de `db-passwords.json`
#    déjà lu par le provisionnement OBS) : générés une fois, puis RÉUTILISÉS par
#    tous les scripts (bench-up, provisionnement, tests) ;
#  - `PGPASSFILE` est exporté : psql, pg_dump et node-postgres s'authentifient
#    sans mot de passe en ligne de commande ni dans l'environnement visible.
#    Prisma ne lit pas ce fichier : utiliser `url_superutilisateur`.
# =============================================================================

: "${TEST_ROOT:=/tmp/agrikonnect-core-mesh-test}"
: "${BANC_PG_HOTE:=127.0.0.1}"
: "${BANC_PG_PORT:=55433}"
: "${BANC_PG_ETAT:=${HOME}/.agrikonnect-banc}"
export TEST_ROOT

mkdir -p "${TEST_ROOT}/secrets" "${BANC_PG_ETAT}"
chmod 700 "${TEST_ROOT}/secrets" "${BANC_PG_ETAT}"

# Génère un secret hexadécimal (48 caractères) dans un fichier 600 s'il n'existe pas.
_secret_fichier() {
  local fichier="$1"
  if [ ! -s "${fichier}" ]; then
    ( umask 077; openssl rand -hex 24 > "${fichier}" )
  fi
  chmod 600 "${fichier}"
}

# Fichier JSON {runtime, migrator} : créé une seule fois, jamais régénéré s'il existe.
# Usage : mdp_roles_json <nom-de-fichier sous $TEST_ROOT/secrets>
mdp_roles_json() {
  local fichier="${TEST_ROOT}/secrets/$1"
  if [ ! -s "${fichier}" ]; then
    ( umask 077; python3 - "${fichier}" <<'PY'
import json, secrets, sys
json.dump({'runtime': secrets.token_hex(24), 'migrator': secrets.token_hex(24)}, open(sys.argv[1], 'w'), indent=2)
PY
    )
  fi
  chmod 600 "${fichier}"
}

# Lit une clé d'un fichier JSON de mots de passe (jamais affichée par ce script).
# Usage : lire_mdp <fichier> <cle>
lire_mdp() {
  python3 -c "import json,sys;print(json.load(open(sys.argv[1]))[sys.argv[2]])" "${TEST_ROOT}/secrets/$1" "$2"
}

# Superutilisateur : persistant, à côté du cluster.
BANC_PG_SUPERUTILISATEUR_FICHIER="${BANC_PG_ETAT}/pg-superutilisateur.pw"
_secret_fichier "${BANC_PG_SUPERUTILISATEUR_FICHIER}"
export BANC_PG_SUPERUTILISATEUR_FICHIER

# Mots de passe des rôles du banc INT-01 et de l'OBS (même source pour tout le banc).
mdp_roles_json int-01-db-passwords.json
mdp_roles_json db-passwords.json

# Fichier de mots de passe libpq (dérivé, jamais versionné) : superutilisateur
# sur l'adresse TCP et sur le socket local du banc.
PGPASSFILE="${TEST_ROOT}/secrets/pgpass"
( umask 077
  mdp="$(cat "${BANC_PG_SUPERUTILISATEUR_FICHIER}")"
  {
    printf '%s:%s:*:postgres:%s\n' "${BANC_PG_HOTE}" "${BANC_PG_PORT}" "${mdp}"
    printf '%s:%s:*:postgres:%s\n' "localhost" "${BANC_PG_PORT}" "${mdp}"
    printf '%s:%s:*:postgres:%s\n' "/tmp/bench" "${BANC_PG_PORT}" "${mdp}"
  } > "${PGPASSFILE}"
)
chmod 600 "${PGPASSFILE}"
export PGPASSFILE

# Fichier libpq DÉRIVÉ pour les preuves qui se connectent sous les rôles runtime
# (isolation SQL, sauvegarde/restauration) : superutilisateur + un rôle runtime par
# fichier de mots de passe présent. Mode 600, jamais versionné, jamais affiché ;
# l'appelant l'exporte dans PGPASSFILE et le supprime à la sortie (trap).
# Usage : pgpass_avec_runtimes <fichier-cible>
pgpass_avec_runtimes() {
  local cible="$1"
  ( umask 077
    cat "${TEST_ROOT}/secrets/pgpass"
    python3 - "${TEST_ROOT}/secrets" "${BANC_PG_HOTE}" "${BANC_PG_PORT}" <<'PY'
import json, os, sys
d, hote, port = sys.argv[1:4]
def mdp_json(f):
    p = os.path.join(d, f)
    return json.load(open(p))['runtime'] if os.path.exists(p) else None
def mdp_txt(f):
    p = os.path.join(d, f)
    return open(p).read().strip() if os.path.exists(p) else None
roles = {
    'core_communication_runtime': mdp_txt('comm-runtime.pw'),
    'core_offline_sync_runtime': mdp_txt('offsync-runtime.pw'),
    'core_obs_01_runtime': mdp_json('db-passwords.json'),
    'core_int_01_runtime': mdp_json('int-01-db-passwords.json'),
    'core_pay_01_runtime': mdp_json('pay-01-db-passwords.json'),
    'core_pay_02_runtime': mdp_json('pay-02-db-passwords.json'),
    'core_mdm_01_runtime': mdp_json('mdm-01-db-passwords.json'),
    'core_mdm_02_runtime': mdp_json('mdm-02-db-passwords.json'),
    'core_evt_01_runtime': mdp_json('evt-01-db-passwords.json'),
    'core_evt_02_runtime': mdp_json('evt-02-db-passwords.json'),
}
for role, mdp in roles.items():
    if mdp:
        print(f"{hote}:{port}:*:{role}:{mdp}")
PY
  ) > "${cible}"
  chmod 600 "${cible}"
}

# URL superutilisateur pour les outils qui ignorent PGPASSFILE (Prisma).
# Usage : url_superutilisateur <base> [suffixe de requête, ex. '?schema=x']
url_superutilisateur() {
  printf 'postgresql://postgres:%s@%s:%s/%s%s' "$(cat "${BANC_PG_SUPERUTILISATEUR_FICHIER}")" \
    "${BANC_PG_HOTE}" "${BANC_PG_PORT}" "$1" "${2:-}"
}
