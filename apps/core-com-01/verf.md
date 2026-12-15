

ASUS@DESKTOP-INJVOO4 UCRT64 /e/AGRIKONNECT/Soupabase/Nouveau dossier/AKRIKONNECT -CORE MESH/message-appel-ofline, push (main)
$ 
$ TARGET="/e/AGRIKONNECT/Soupabase/Nouveau dossier/AKRIKONNECT -CORE MESH/message-appel-ofline, push"
cd "$TARGET" || exit 1

# 1. Supprimer le fichier temporaire d'inventaire
rm -f inventaire-v1-a-nettoyer.txt

# 2. Nettoyer backend/tests pour ne garder que les tests des 4 domaines + helpers
find backend/tests -maxdepth 1 -type f \
  ! -name 'calls*.mjs' \
  ! -name 'messaging*.mjs' \
  ! -name 'push*.mjs' \
  ! -name 'twilio*.mjs' \
  ! -name 'quietHours*.mjs' \
  ! -name 'notifyMany*.mjs' \
  ! -name 'phoneE164*.mjs' \
  ! -name 'harness.mjs' \
  ! -name 'ensureLocalSupabaseRoles.mjs' \
  -delete
rm -rf backend/tests/e2e

# 3. Nettoyer apps/web/tests pour ne garder que calls, messaging et setup
find apps/web/tests -maxdepth 1 -type f \
  ! -name 'calls*.ts*' \
  ! -name 'messagerie*.ts*' \
  ! -name 'setup.ts' \
  -delete

# 4. Nettoyer apps/mobile/tests pour ne garder que calls, messaging, push, offline et sonneries
find apps/mobile/tests -maxdepth 1 -type f \
  ! -name 'appels*.mts' \
  ! -name 'calls*.mts' \
  ! -name 'messagerie*.mts' \
  ! -name 'messaging*.mts' \
  ! -name 'conversation*.mts' \
  ! -name 'push*.mts' \
  ! -name 'offline*.mts' \
  ! -name 'sonneries*.mts' \
  -delete

# 5. Vérifier le chargement réel du routeur Backend (0 commit, 100 % local)
(cd backend && node -e 'import("./src/routes/index.js").then(() => console.log("BACKEND_ROUTES_LOAD_OK"))')

# 6. Exécuter les tests unitaires dédiés aux 4 modules
(cd backend && node --test tests/calls.test.mjs tests/push.test.mjs tests/pushTokenF10.test.mjs tests/quietHours.test.mjs tests/twilioErrors.test.mjs tests/twilioFallback.test.mjs tests/twilioSms.test.mjs) || true

echo "NETTOYAGE_LOCAL_TERMINE_SANS_COMMIT_OK"
node:internal/modules/package_json_reader:343
  throw new ERR_MODULE_NOT_FOUND(packageName, fileURLToPath(base), null);
        ^

Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'express' imported from E:\AGRIKONNECT\Soupabase\Nouveau dossier\AKRIKONNECT -CORE MESH\message-appel-ofline, push\backend\src\routes\index.js
    at Object.getPackageJSONURL (node:internal/modules/package_json_reader:343:9)
    at packageResolve (node:internal/modules/esm/resolve:751:25)
    at moduleResolve (node:internal/modules/esm/resolve:840:18)
    at defaultResolve (node:internal/modules/esm/resolve:973:11)
    at #cachedDefaultResolve (node:internal/modules/esm/loader:708:20)
    at #resolveAndMaybeBlockOnLoaderThread (node:internal/modules/esm/loader:728:38)
    at ModuleLoader.resolveSync (node:internal/modules/esm/loader:766:56)
    at #resolve (node:internal/modules/esm/loader:690:17)
    at ModuleLoader.getOrCreateModuleJob (node:internal/modules/esm/loader:610:35)
    at ModuleJob.syncLink (node:internal/modules/esm/module_job:277:33) {
  code: 'ERR_MODULE_NOT_FOUND'
}

Node.js v26.13.0
node:internal/modules/package_json_reader:343
  throw new ERR_MODULE_NOT_FOUND(packageName, fileURLToPath(base), null);
        ^

Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'livekit-server-sdk' imported from E:\AGRIKONNECT\Soupabase\Nouveau dossier\AKRIKONNECT -CORE MESH\message-appel-ofline, push\backend\tests\calls.test.mjs
    at Object.getPackageJSONURL (node:internal/modules/package_json_reader:343:9)
    at packageResolve (node:internal/modules/esm/resolve:751:25)
    at moduleResolve (node:internal/modules/esm/resolve:840:18)
    at defaultResolve (node:internal/modules/esm/resolve:973:11)
    at #cachedDefaultResolve (node:internal/modules/esm/loader:708:20)
    at #resolveAndMaybeBlockOnLoaderThread (node:internal/modules/esm/loader:728:38)
    at ModuleLoader.resolveSync (node:internal/modules/esm/loader:766:56)
    at #resolve (node:internal/modules/esm/loader:690:17)
    at ModuleLoader.getOrCreateModuleJob (node:internal/modules/esm/loader:610:35)
    at node:internal/modules/esm/loader:639:32 {
  code: 'ERR_MODULE_NOT_FOUND'
}

Node.js v26.13.0
✖ tests\calls.test.mjs (115.6274ms)
node:internal/modules/package_json_reader:343
  throw new ERR_MODULE_NOT_FOUND(packageName, fileURLToPath(base), null);
        ^

Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'dotenv' imported from E:\AGRIKONNECT\Soupabase\Nouveau dossier\AKRIKONNECT -CORE MESH\message-appel-ofline, push\backend\src\config\env.js
    at Object.getPackageJSONURL (node:internal/modules/package_json_reader:343:9)
    at packageResolve (node:internal/modules/esm/resolve:751:25)
    at moduleResolve (node:internal/modules/esm/resolve:840:18)
    at defaultResolve (node:internal/modules/esm/resolve:973:11)
    at #cachedDefaultResolve (node:internal/modules/esm/loader:708:20)
    at #resolveAndMaybeBlockOnLoaderThread (node:internal/modules/esm/loader:728:38)
    at ModuleLoader.resolveSync (node:internal/modules/esm/loader:766:56)
    at #resolve (node:internal/modules/esm/loader:690:17)
    at ModuleLoader.getOrCreateModuleJob (node:internal/modules/esm/loader:610:35)
    at ModuleJob.syncLink (node:internal/modules/esm/module_job:277:33) {
  code: 'ERR_MODULE_NOT_FOUND'
}

Node.js v26.13.0
✖ tests\push.test.mjs (156.9815ms)
node:internal/modules/package_json_reader:343
  throw new ERR_MODULE_NOT_FOUND(packageName, fileURLToPath(base), null);
        ^

Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@prisma/client' imported from E:\AGRIKONNECT\Soupabase\Nouveau dossier\AKRIKONNECT -CORE MESH\message-appel-ofline, push\backend\src\config\prisma.js
    at Object.getPackageJSONURL (node:internal/modules/package_json_reader:343:9)
    at packageResolve (node:internal/modules/esm/resolve:751:25)
    at moduleResolve (node:internal/modules/esm/resolve:840:18)
    at defaultResolve (node:internal/modules/esm/resolve:973:11)
    at #cachedDefaultResolve (node:internal/modules/esm/loader:708:20)
    at #resolveAndMaybeBlockOnLoaderThread (node:internal/modules/esm/loader:728:38)
    at ModuleLoader.resolveSync (node:internal/modules/esm/loader:766:56)
    at #resolve (node:internal/modules/esm/loader:690:17)
    at ModuleLoader.getOrCreateModuleJob (node:internal/modules/esm/loader:610:35)
    at ModuleJob.syncLink (node:internal/modules/esm/module_job:277:33) {
  code: 'ERR_MODULE_NOT_FOUND'
}

Node.js v26.13.0
✖ tests\pushTokenF10.test.mjs (144.5576ms)
✔ heureLocale — la conversion se fait vers le fuseau du destinataire (94.1855ms)
✔ heureLocale — un fuseau inconnu est refusé, pas remplacé (1.1796ms)
✔ heureLocale — une date invalide est refusée (1.2264ms)
✔ fenêtre traversant minuit — 21:00 à 06:00 (2.0254ms)
✔ fenêtre dans la même journée — 09:00 à 17:00 (0.8187ms)
✔ fenêtre — début égal à fin ne coupe pas tout le canal (0.5508ms)
✔ fenêtre — la réponse dit quoi a été appliqué (0.3682ms)
✔ fenêtre — les deux fuseaux de la RDC ne donnent pas la même réponse (0.428ms)
✔ enMinutes — HH:MM en minutes depuis minuit (0.2613ms)
✔ codes Twilio : les 10 codes exigés sont tous gérés (1.6122ms)
✔ codes Twilio : chaque code exigé a un résumé qui nomme le problème (2.0711ms)
✔ codes Twilio : chaque code donne une cause ET une action (0.4569ms)
✔ codes Twilio : 20003 nomme les deux variables à vérifier (0.2342ms)
✔ codes Twilio : 63016 nomme la RDC et le réglage à changer (0.6608ms)
✔ codes Twilio : 21608 explique la limite du compte d’essai (0.291ms)
✔ codes Twilio : 21614 dit de ne pas réessayer (0.2201ms)
✔ codes Twilio : seuls 30003 et 30005 sont rejouables (0.2414ms)
✔ codes Twilio : un code inconnu reste nommé, pas muet (0.4531ms)
✔ codes Twilio : un code inconnu mais connu de nom reprend le motif du fournisseur (0.2956ms)
✔ codes Twilio : aucun message ne contient de Markdown (0.6849ms)
✔ codes Twilio : le message tient sur une seule ligne (0.7813ms)
✔ codes Twilio : le message commence toujours par le code (2.2394ms)
✔ codes Twilio : un code absent ou vide ne lève pas (3.645ms)
✖ Repli : TWILIO_FALLBACK_FROM est bien lu au démarrage (7.7514ms)
✖ Repli : un refus de l’alphanumérique repart depuis le numéro configuré (6.247ms)
✖ Repli : un code de destinataire ne déclenche pas le repli (3.8328ms)
✖ Repli : si le numéro de repli échoue aussi, l’échec final est celui du repli (3.3051ms)
✖ Repli : aucun secret n’apparaît dans le résultat (4.392ms)
node:internal/modules/package_json_reader:343
  throw new ERR_MODULE_NOT_FOUND(packageName, fileURLToPath(base), null);
        ^

Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'dotenv' imported from E:\AGRIKONNECT\Soupabase\Nouveau dossier\AKRIKONNECT -CORE MESH\message-appel-ofline, push\backend\src\config\env.js
    at Object.getPackageJSONURL (node:internal/modules/package_json_reader:343:9)
    at packageResolve (node:internal/modules/esm/resolve:751:25)
    at moduleResolve (node:internal/modules/esm/resolve:840:18)
    at defaultResolve (node:internal/modules/esm/resolve:973:11)
    at #cachedDefaultResolve (node:internal/modules/esm/loader:708:20)
    at #resolveAndMaybeBlockOnLoaderThread (node:internal/modules/esm/loader:728:38)
    at ModuleLoader.resolveSync (node:internal/modules/esm/loader:766:56)
    at #resolve (node:internal/modules/esm/loader:690:17)
    at ModuleLoader.getOrCreateModuleJob (node:internal/modules/esm/loader:610:35)
    at ModuleJob.syncLink (node:internal/modules/esm/module_job:277:33) {
  code: 'ERR_MODULE_NOT_FOUND'
}

Node.js v26.13.0
✖ tests\twilioSms.test.mjs (126.8515ms)
ℹ tests 32
ℹ suites 0
ℹ pass 23
ℹ fail 9
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 315.6837

✖ failing tests:

test at tests\calls.test.mjs:1:1
✖ tests\calls.test.mjs (115.6274ms)
  'test failed'

test at tests\push.test.mjs:1:1
✖ tests\push.test.mjs (156.9815ms)
  'test failed'

test at tests\pushTokenF10.test.mjs:1:1
✖ tests\pushTokenF10.test.mjs (144.5576ms)
  'test failed'

test at tests\twilioFallback.test.mjs:91:1
✖ Repli : TWILIO_FALLBACK_FROM est bien lu au démarrage (7.7514ms)
  Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'dotenv' imported from E:\AGRIKONNECT\Soupabase\Nouveau dossier\AKRIKONNECT -CORE MESH\message-appel-ofline, push\backend\src\config\env.js
      at Object.getPackageJSONURL (node:internal/modules/package_json_reader:343:9)
      at packageResolve (node:internal/modules/esm/resolve:751:25)
      at moduleResolve (node:internal/modules/esm/resolve:840:18)
      at defaultResolve (node:internal/modules/esm/resolve:973:11)
      at #cachedDefaultResolve (node:internal/modules/esm/loader:708:20)
      at #resolveAndMaybeBlockOnLoaderThread (node:internal/modules/esm/loader:728:38)
      at ModuleLoader.resolveSync (node:internal/modules/esm/loader:766:56)
      at #resolve (node:internal/modules/esm/loader:690:17)
      at ModuleLoader.getOrCreateModuleJob (node:internal/modules/esm/loader:610:35)
      at ModuleJob.syncLink (node:internal/modules/esm/module_job:277:33) {
    code: 'ERR_MODULE_NOT_FOUND'
  }

test at tests\twilioFallback.test.mjs:97:1
✖ Repli : un refus de l’alphanumérique repart depuis le numéro configuré (6.247ms)
  Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'dotenv' imported from E:\AGRIKONNECT\Soupabase\Nouveau dossier\AKRIKONNECT -CORE MESH\message-appel-ofline, push\backend\src\config\env.js
      at Object.getPackageJSONURL (node:internal/modules/package_json_reader:343:9)
      at packageResolve (node:internal/modules/esm/resolve:751:25)
      at moduleResolve (node:internal/modules/esm/resolve:840:18)
      at defaultResolve (node:internal/modules/esm/resolve:973:11)
      at #cachedDefaultResolve (node:internal/modules/esm/loader:708:20)
      at #resolveAndMaybeBlockOnLoaderThread (node:internal/modules/esm/loader:728:38)
      at ModuleLoader.resolveSync (node:internal/modules/esm/loader:766:56)
      at #resolve (node:internal/modules/esm/loader:690:17)
      at ModuleLoader.getOrCreateModuleJob (node:internal/modules/esm/loader:610:35)
      at ModuleJob.syncLink (node:internal/modules/esm/module_job:277:33) {
    code: 'ERR_MODULE_NOT_FOUND'
  }

test at tests\twilioFallback.test.mjs:122:1
✖ Repli : un code de destinataire ne déclenche pas le repli (3.8328ms)
  Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'dotenv' imported from E:\AGRIKONNECT\Soupabase\Nouveau dossier\AKRIKONNECT -CORE MESH\message-appel-ofline, push\backend\src\config\env.js
      at Object.getPackageJSONURL (node:internal/modules/package_json_reader:343:9)
      at packageResolve (node:internal/modules/esm/resolve:751:25)
      at moduleResolve (node:internal/modules/esm/resolve:840:18)
      at defaultResolve (node:internal/modules/esm/resolve:973:11)
      at #cachedDefaultResolve (node:internal/modules/esm/loader:708:20)
      at #resolveAndMaybeBlockOnLoaderThread (node:internal/modules/esm/loader:728:38)
      at ModuleLoader.resolveSync (node:internal/modules/esm/loader:766:56)
      at #resolve (node:internal/modules/esm/loader:690:17)
      at ModuleLoader.getOrCreateModuleJob (node:internal/modules/esm/loader:610:35)
      at ModuleJob.syncLink (node:internal/modules/esm/module_job:277:33) {
    code: 'ERR_MODULE_NOT_FOUND'
  }

test at tests\twilioFallback.test.mjs:138:1
✖ Repli : si le numéro de repli échoue aussi, l’échec final est celui du repli (3.3051ms)
  Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'dotenv' imported from E:\AGRIKONNECT\Soupabase\Nouveau dossier\AKRIKONNECT -CORE MESH\message-appel-ofline, push\backend\src\config\env.js
      at Object.getPackageJSONURL (node:internal/modules/package_json_reader:343:9)
      at packageResolve (node:internal/modules/esm/resolve:751:25)
      at moduleResolve (node:internal/modules/esm/resolve:840:18)
      at defaultResolve (node:internal/modules/esm/resolve:973:11)
      at #cachedDefaultResolve (node:internal/modules/esm/loader:708:20)
      at #resolveAndMaybeBlockOnLoaderThread (node:internal/modules/esm/loader:728:38)
      at ModuleLoader.resolveSync (node:internal/modules/esm/loader:766:56)
      at #resolve (node:internal/modules/esm/loader:690:17)
      at ModuleLoader.getOrCreateModuleJob (node:internal/modules/esm/loader:610:35)
      at ModuleJob.syncLink (node:internal/modules/esm/module_job:277:33) {
    code: 'ERR_MODULE_NOT_FOUND'
  }

test at tests\twilioFallback.test.mjs:160:1
✖ Repli : aucun secret n’apparaît dans le résultat (4.392ms)
  Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'dotenv' imported from E:\AGRIKONNECT\Soupabase\Nouveau dossier\AKRIKONNECT -CORE MESH\message-appel-ofline, push\backend\src\config\env.js
      at Object.getPackageJSONURL (node:internal/modules/package_json_reader:343:9)
      at packageResolve (node:internal/modules/esm/resolve:751:25)
      at moduleResolve (node:internal/modules/esm/resolve:840:18)
      at defaultResolve (node:internal/modules/esm/resolve:973:11)
      at #cachedDefaultResolve (node:internal/modules/esm/loader:708:20)
      at #resolveAndMaybeBlockOnLoaderThread (node:internal/modules/esm/loader:728:38)
      at ModuleLoader.resolveSync (node:internal/modules/esm/loader:766:56)
      at #resolve (node:internal/modules/esm/loader:690:17)
      at ModuleLoader.getOrCreateModuleJob (node:internal/modules/esm/loader:610:35)
      at ModuleJob.syncLink (node:internal/modules/esm/module_job:277:33) {
    code: 'ERR_MODULE_NOT_FOUND'
  }

test at tests\twilioSms.test.mjs:1:1
✖ tests\twilioSms.test.mjs (126.8515ms)
  'test failed'
NETTOYAGE_LOCAL_TERMINE_SANS_COMMIT_OK

ASUS@DESKTOP-INJVOO4 UCRT64 /e/AGRIKONNECT/Soupabase/Nouveau dossier/AKRIKONNECT -CORE MESH/message-appel-ofline, push (main)
$ 