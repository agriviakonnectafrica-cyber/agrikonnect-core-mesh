#!/usr/bin/env bash
# Banc local UNIQUEMENT : rend le journal core_offline_sync indisponible pour
# le rôle runtime (connexion refusée + sessions coupées), ou le rétablit.
# Usage : journal-bascule.sh couper|retablir
set -euo pipefail
P="psql -h 127.0.0.1 -p 55433 -U postgres -d AGRIKONNECT_DB_02 -At -F | -v ON_ERROR_STOP=1"
case "$1" in
  couper)
    $P -c "ALTER ROLE core_offline_sync_runtime NOLOGIN"
    $P -c "SELECT count(pg_terminate_backend(pid)) AS sessions_coupees FROM pg_stat_activity WHERE usename='core_offline_sync_runtime'" ;;
  retablir)
    $P -c "ALTER ROLE core_offline_sync_runtime LOGIN" ;;
esac
echo "$(date '+%H:%M:%S') rôle core_offline_sync_runtime peut se connecter : $($P -c "SELECT rolcanlogin FROM pg_roles WHERE rolname='core_offline_sync_runtime'")"
echo "sessions du rôle : $($P -c "SELECT count(*) FROM pg_stat_activity WHERE usename='core_offline_sync_runtime'")"
