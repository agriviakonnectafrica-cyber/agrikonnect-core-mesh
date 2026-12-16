#!/usr/bin/env bash
# Copie la base SQLite de l'appli (build de dev débogable, via run-as) et
# l'interroge : tables présentes, file du moteur unique (sync_operations),
# messages locaux non envoyés. Le contenu des messages n'est PAS affiché :
# seulement identifiants, états et tentatives.
# Usage : sqlite-telephone.sh <étiquette>
set -uo pipefail
A=/d/android/sdk/platform-tools/adb.exe
Q=/d/android/sdk/platform-tools/sqlite3.exe
PKG=com.agrikonnect.africa
D=$(mktemp -d)
NOM=$($A shell run-as $PKG ls files/SQLite 2>/dev/null | tr -d '\r' | grep -E '\.db$' | head -1)
for f in "$NOM" "$NOM-wal" "$NOM-shm"; do
  $A exec-out run-as $PKG cat "files/SQLite/$f" > "$D/$f" 2>/dev/null || rm -f "$D/$f"
done
echo "===== $1 — base $NOM — $(date '+%Y-%m-%d %H:%M:%S')"
echo "tables : $($Q "$D/$NOM" "SELECT group_concat(name, ', ') FROM sqlite_master WHERE type='table'")"
echo "table outbox_queue présente : $($Q "$D/$NOM" "SELECT count(*) FROM sqlite_master WHERE name='outbox_queue'")"
echo "sync_operations par état : $($Q "$D/$NOM" "SELECT group_concat(state||'='||n, ', ') FROM (SELECT state, count(*) n FROM sync_operations GROUP BY state)")"
echo "opérations (op_id | état | entité | tentatives | clientOpId=localTempId) :"
$Q -separator ' | ' "$D/$NOM" "SELECT s.op_id, s.state, json_extract(s.json,'\$.entity'), json_extract(s.json,'\$.attempts'), CASE WHEN m.local_temp_id = s.op_id THEN 'oui' ELSE 'NON' END FROM sync_operations s LEFT JOIN messages m ON m.local_temp_id = s.op_id ORDER BY s.created_at" | sed 's/^/  /'
echo "messages locaux non SENT (local_temp_id | sync_status | server_id) :"
$Q -separator ' | ' "$D/$NOM" "SELECT local_temp_id, sync_status, coalesce(server_id,'-') FROM messages WHERE sync_status <> 'SENT' ORDER BY created_at" | sed 's/^/  /'
rm -rf "$D"
