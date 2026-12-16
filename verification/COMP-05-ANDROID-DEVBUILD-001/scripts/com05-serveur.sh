#!/usr/bin/env bash
# Démarre l'instance LOCALE COMP-05 (CORE-COM) pour la vérification Android.
# - code : clone du banc ~/coremesh-run, aligné sur le dernier commit du dépôt D: ;
# - secrets : Vault de test (SECRETS_PROVIDER=vault, liens COMP-05 provisionnés
#   par le banc) ; rien n'est écrit sur disque ni affiché ;
# - journal hors ligne : core_offline_sync dans AGRIKONNECT_DB_02 ;
# - audit : HMAC signé vers COMP-01 (OBS) avec sourceBloc / sourceVersion ;
# - push : compte de service Firebase LU SUR PLACE dans le dossier source
#   (jamais copié) ;
# - identités : modèle de développement versionné (personnes fictives).
set -euo pipefail
T=/tmp/agrikonnect-core-mesh-test
cd ~/coremesh-run && git pull -q && echo "commit $(git log --oneline -1 | cut -c1-70)"
npm run build -w @agrikonnect/core-com-links >/tmp/com05-links-build.log 2>&1 || { echo "build liens KO"; tail -5 /tmp/com05-links-build.log; exit 1; }
cd apps/core-com-01/backend
[ -d node_modules ] || npm ci --no-audit --no-fund >/tmp/com05-npm.log 2>&1
npx prisma generate >/tmp/com05-prisma.log 2>&1

export NODE_ENV=development PORT=4000 LOG_LEVEL=info
export SECRETS_PROVIDER=vault CORE_AUDIT_PROVIDER=core_obs_01 CORE_COM_LINKS_RUNTIME=$T/runtime-core-com-01.json
export OFFLINE_SYNC_PROVIDER=core_offline_sync
export DEV_OPEN_ACCESS=true DEV_OPEN_ACCESS_SCOPE=loopback IDENTITY_PROVIDER=local_dev
export DEV_USER_ID=00000000-0000-4000-8000-00000000000a DEV_IDENTITIES_FILE=dev/identites.example.json
export PUSH_ENABLED=true
export FIREBASE_SERVICE_ACCOUNT_PATH="/mnt/d/AGRIKONNECT/Soupabase/Nouveau dossier/AKRIKONNECT -CORE MESH/message-appel-ofline, push/backend/agrikonnect-604ec-firebase-adminsdk-fbsvc-5609cb5de9.json"
export CALLS_ENABLED=false JOBS_ENABLED=true REALTIME_ENABLED=false
# Stockage média non utilisé par les scénarios texte : valeurs factices, non secrètes.
export SUPABASE_URL=http://127.0.0.1:9 SUPABASE_ANON_KEY=banc-local-sans-supabase
export CORS_ORIGIN=http://localhost:8081 PUBLIC_WEB_URL=http://localhost:8081
exec node src/demarrage.js
