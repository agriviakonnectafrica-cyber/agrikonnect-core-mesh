#!/usr/bin/env bash
# Démarre Keycloak 26.0.7 de test s'il ne répond pas sur :18080.
# La JVM est volontairement bridée : l'environnement de test plafonne à 2 Go
# et doit cohabiter avec PostgreSQL, Vault, Redis, CORE-OBS-01 et CORE-EVT-01.
set -u

PORT="${KC_PORT:-18080}"
REALM_URL="http://127.0.0.1:${PORT}/realms/master"
# Installation de Keycloak (outil du banc, hors dépôt) : réglable par KC_HOME.
KC_HOME="${KC_HOME:-/home/user/AGRIKONNECT/.runtime/keycloak-26.0.7}"
LOG="/tmp/keycloak-run.log"

if curl -s -o /dev/null --max-time 3 "${REALM_URL}"; then
  echo "Keycloak déjà disponible sur :${PORT}"
  exit 0
fi

echo "Démarrage de Keycloak sur :${PORT}…"
# Boucle locale seulement : Keycloak de banc, jamais exposé sur le réseau.
cd "${KC_HOME}" || exit 1
KC_BOOTSTRAP_ADMIN_USERNAME=admin \
KC_BOOTSTRAP_ADMIN_PASSWORD=admin-test-only \
# Mémoire surchargeable par KC_JAVA_OPTS : les défauts visaient un hôte de 2 Go ;
# sur un hôte ≥ 4 Go, Metaspace 128 Mo s'épuise sur une série complète (RCA 2026-12-15).
JAVA_OPTS="${KC_JAVA_OPTS:--Xms24m -Xmx144m -XX:MaxMetaspaceSize=128m -XX:+UseSerialGC -XX:MaxDirectMemorySize=16m -XX:ReservedCodeCacheSize=32m}" \
setsid nohup ./bin/kc.sh start-dev --http-port="${PORT}" --hostname-strict=false --http-host=127.0.0.1 \
  > "${LOG}" 2>&1 < /dev/null &
disown

for _ in $(seq 1 40); do
  sleep 3
  if curl -s -o /dev/null --max-time 3 "${REALM_URL}"; then
    echo "Keycloak prêt sur :${PORT}"
    exit 0
  fi
done

echo "Keycloak n'a pas démarré ; voir ${LOG}" >&2
exit 1
