# COMP-05-ANDROID-DEVBUILD-VERIFICATION-001

Vérification réelle de COMP-05 (CORE-COM : messages, push, appels audio) sur un build de développement Android, contre un serveur COMP-05 local branché sur le banc CORE-MESH réel.

- **Date :** 2026-12-16, Kinshasa (WAT)
- **Dépôt :** `agrikonnect-core-mesh`. Le code vérifié est celui du commit `4c6150c`, posé sur `8ff3134` (livraison STABILIZATION-001). `81ea85e` est bien un ancêtre de `8ff3134` (`git merge-base --is-ancestor` : oui).
- **Production : BLOQUÉE.** Rien n'a été déployé. Tout s'est passé sur le PC local et sur un téléphone relié en USB (`adb reverse`, sans exposition à Internet).
- **Preuves :** `verification/COMP-05-ANDROID-DEVBUILD-001/preuves/`. **Scripts :** `verification/COMP-05-ANDROID-DEVBUILD-001/scripts/`.

## 1. Verdict

| Étape | Objet | Verdict |
|---|---|---|
| 0 | Reprise des seuls modules messages, push et appels ; couplage au moteur hors ligne unique ; manifeste | **PARTIEL** (voir 2.3) |
| 1 | Serveur COMP-05 local, environnement Android, appli sur `/api/v1/comm/me`, plein écran « ← Espace » | **PASS**, avec une réserve sur le périmètre (2.3) |
| 2 | Scénario 1 : mode avion, 3 messages, file unique SQLite, clé conservée après fermeture forcée | **PASS** |
| 3 | Scénario 2 : synchro automatique, journal par empreinte, push, rejeu identique, rejeu modifié | **PASS** |
| 4a | Journal `core_offline_sync` indisponible : le message reste en file et repart seul | **PASS** |
| 4b | « ← Espace », appels audio seuls, `pointerEvents="none"` | **PASS** (appel réel non établi : LiveKit absent du banc) |
| 5 | Audit COMP-01 signé HMAC avec `sourceBloc` et `sourceVersion` | **PASS** |

## 2. Étape 0 : modules repris et exclusion de l'ancien hors-ligne

### 2.1 Modules backend messages, push et appels

COMP-05 a été importé de la source `message-appel-ofline, push/backend` au commit `1a079f0`. Empreintes SHA-256 (12 premiers caractères, fins de ligne normalisées) : source, puis import, puis état actuel.

| Fichier | État |
|---|---|
| `config/firebase.js`, `integrations/livekit.js`, `integrations/push.js` | identiques à la source |
| `modules/calls/*` (routes, service, state, webhook, callsConfig) | identiques à la source |
| `modules/messaging/blocks.service.js`, `messaging.routes.js` | identiques à la source |
| `modules/notifications/*`, `modules/push/sendPushNotification.js` | identiques à la source |
| `modules/messaging/messaging.service.js`, `modules/push/push.routes.js`, `modules/push/push.service.js` | repris tels quels, puis raccordés à CORE-MESH (journal `core_offline_sync`, audit COMP-01, événements de domaine) |

Le détail est dans `inventaire-backend-etape0.md`.

Côté mobile, sur 153 fichiers source (`src/`, `tests/`), 142 sont identiques et 11 ont été modifiés pour le raccordement CORE-MESH (`inventaire-mobile-modifies.txt`). Aucun secret ni `.env` n'a été copié. Le compte de service Firebase et `google-services.json` ont été lus sur place, au démarrage du serveur et au build. Ils ne sont présents ni dans le dépôt, ni dans ce dossier, ni dans les archives.

### 2.2 Ancien hors-ligne exclu pour les messages (commit `4c6150c`)

- La table `outbox_queue` et la file FIFO de la source sont **supprimées** : schéma, modèles, `database.ts` et `OfflineSyncEngine.ts`.
- Les messages passent **uniquement** par `sync_operations`, la table du moteur partagé `@agrikonnect/offline-core`, avec la clé `localTempId = clientOpId`.
- Trois tests figent cette règle (`tests/file-unique-moteur.test.mts`) : `outbox_queue` est absente du schéma, aucune référence à l'ancienne file ne subsiste, et l'envoi passe par `fileMessages.enfiler`.
- Contrôles : offline-core 60/60, typecheck OK, tests mobiles 133/133 (`preuves/mobile-test-4c6150c.txt`).
- Vérification sur le téléphone : `outbox_queue` est absente de la base SQLite réelle à chaque relevé (S1-a, S1-b, S2-a, S4-b, S4-c).

### 2.3 Écarts restants (non corrigés, décision du fondateur)

Ces éléments viennent de la source et sont toujours dans COMP-05. Ils ne touchent pas la file des messages, mais la règle « aucun fichier, service, route, table ni file offline provenant de ce dossier » n'est donc **pas entièrement respectée**.

| Élément | Nature | Recommandation |
|---|---|---|
| `services/ecrituresHorsLigne.ts`, `fileEcritures.ts` (mobile, stockage AsyncStorage) | File d'écritures générique de la source. **Dormante** : rien ne l'alimente, mais `OfflineSyncEngine` la rejoue et `BandeauSynchro` l'affiche | La retirer (lot suivant) |
| `status_outbox` et `statutsHorsLigne.ts` (mobile) | File hors ligne **active** pour les statuts | Retirer le module statuts de COMP-05, ou le faire passer par le moteur unique |
| Modules serveur `status`, `commProfile`, `smsDelivery`, `session`, `integration` | Hors périmètre messages, push et appels | Décider lesquels gardent leur place dans COMP-05 (`session` et `commProfile` servent `/comm/me`) |
| `middleware/idempotency.js`, table `idempotency_keys`, route `POST /messaging/sync` | Idempotence HTTP (appels, création de fils) et lecture des nouveautés serveur. Ce ne sont pas des files | À garder, sauf avis contraire |

Ces écarts n'ont pas été modifiés pendant la vérification, pour ne pas invalider les preuves Android.

### 2.4 Manifeste

`MANIFEST-DOSSIER.sha256` du dossier STABILIZATION est régénéré avec ce rapport et ses preuves. **Écart d'ordre :** la mission demandait de le mettre à jour avant le build Android. Il l'a été après la vérification, parce que le dossier devait aussi recevoir les preuves. Le code vérifié (`4c6150c`) n'a pas changé entre le build et le manifeste.

## 3. Environnement

| Élément | Valeur |
|---|---|
| Banc | WSL Ubuntu (clone `~/coremesh-run`). PostgreSQL 17 :55433 avec DB_01, DB_02 et DB_OBS ; Redis :56380 ; Vault :18200 ; Keycloak :18080 ; OBS :13001 ; PAY-01 :13010 |
| Banc complet sur `4c6150c` | Vert : OBS 9, MDM-01 18, MDM-02 50, EVT-01 40, EVT-02 40, PAY-01 59, PAY-02 33, INT-01 35, SDK 6, offline-core 17, links 6 ; COMM unit 228, e2e 28, db 28 |
| Serveur COMP-05 | :4000, `SECRETS_PROVIDER=vault`, `OFFLINE_SYNC_PROVIDER=core_offline_sync`, `CORE_AUDIT_PROVIDER=core_obs_01`, `PUSH_ENABLED=true`, `CALLS_ENABLED=false` (pas de LiveKit sur le banc), `REALTIME_ENABLED=false`, identités de développement en boucle locale seulement |
| Téléphone | Redmi 13C (23108RN04Y), Android 15 (SDK 35), HyperOS 2, arm64-v8a. L'ancienne appli `com.agrikonnect.africa` 1.0.0 a été désinstallée avec l'accord du fondateur |
| Build | Expo 58 / RN 0.88.1, compileSdk 37, NDK 27.1, JDK 17 (`D:\android`). APK de dev arm64 : `D:\android\comp05-devbuild-arm64.apk`, SHA-256 `2E14D01D75D392898D2267958EF98EC975E7E7FBDBC36C451ED49DC86DF722C2` |
| Isolation DB_02 | 0 clé étrangère entre `core_communication` et `core_offline_sync`. Rôle messagerie sans droit sur `core_offline_sync`, rôle journal sans droit sur `core_communication` (`f|f`) |

## 4. Commandes exactes

```bash
# Build (Windows, clone D:\akb déplacé en D:\m à cause de la limite de 260 caractères des chemins)
npx expo prebuild --platform android --no-install
#   variables : EXPO_PUBLIC_API_BASE_URL=http://localhost:4000/api/v1, EXPO_PUBLIC_DEV_USER_ID=…0a,
#   EXPO_PUBLIC_PUSH=true, EXPO_PUBLIC_NATIVE_CALLS=true, EXPO_PUBLIC_REALTIME_ENABLED=false,
#   EXPO_PUBLIC_ESPACE_URL=http://localhost:8081/, GOOGLE_SERVICES_JSON=<lu sur place>, SENTRY_DISABLE_AUTO_UPLOAD=true
android\gradlew.bat assembleDebug -PreactNativeArchitectures=arm64-v8a --no-daemon
adb install comp05-devbuild-arm64.apk
npx expo start --dev-client --port 8081
adb reverse tcp:8081 tcp:8081 ; adb reverse tcp:4000 tcp:4000

# Serveur et mesures (WSL)
bash scripts/com05-serveur.sh                          # démarre COMP-05 avec les secrets Vault
bash scripts/mesures.sh "<étiquette>" 01M9YZQJWAG4SRC5CTPDAVKPWD
bash scripts/sqlite-telephone.sh "<étiquette>"         # copie de la base via run-as, sans contenu
bash scripts/audit-complet.sh                          # audit COMP-01 + isolation DB_02

# Scénario 1
adb shell cmd connectivity airplane-mode enable ; adb reverse --remove tcp:4000
adb shell am force-stop com.agrikonnect.africa ; adb shell monkey -p com.agrikonnect.africa 1
# Scénario 2
adb shell cmd connectivity airplane-mode disable ; adb reverse tcp:4000 tcp:4000
curl -X POST …/messaging/conversations/<fil>/messages -H "X-Dev-User-Id: …0a" -d '{"body":"Hors-ligne 1 verif COMP-05","localTempId":"a08e510e-…"}'   # rejeu identique
curl -X POST … -d '{"body":"Contenu modifie","localTempId":"a08e510e-…"}'                                                                       # rejeu modifié
# Étape 4a (banc local seulement)
bash scripts/journal-bascule.sh couper     # ALTER ROLE core_offline_sync_runtime NOLOGIN + coupure de ses sessions
bash scripts/journal-bascule.sh retablir   # ALTER ROLE core_offline_sync_runtime LOGIN
```

## 5. Scénarios et preuves

Fil de test Awa ↔ Jean : `01M9YZQJWAG4SRC5CTPDAVKPWD`.

### Scénario 1 : hors ligne (PASS)

- Le mode avion est actif (`airplane_mode_on=1`) et le tunnel 4000 est retiré (`adb-S1-coupure.txt`, `ecran-08-mode-avion.png`).
- 3 messages ont été saisis dans l'appli (`ecran-10-trois-messages-hors-ligne.png`).
- **SQLite S1-a :** `sync_operations` PENDING_SYNC=3, entité `comm.message`, `clientOpId = localTempId` vérifié pour chacune (`a08e510e…`, `c239d1da…`, `e5064b08…`). `outbox_queue` est absente.
- **Fermeture forcée puis réouverture :** le processus est tué (pid vide), puis relancé avec un nouveau pid. **SQLite S1-b** est identique : 3 PENDING_SYNC, mêmes identifiants (`sqlite-S1a.txt`, `sqlite-S1b.txt`, `adb-S1-fermeture-forcee.txt`).

### Scénario 2 : retour du réseau (PASS)

- En moins de 10 s, les 3 opérations passent à SYNCED et il ne reste aucun message non envoyé (`sqlite-S2a.txt`, `ecran-14-fil-synchronise.png`).
- **Serveur :** messages 1 → 4. Reçus `core_offline_sync.sync_operation_receipt` 12 → 15, les 3 `client_op_id` étant APPLIED avec seulement `payload_sha256` (`sql-S2a.txt`).
- Le journal n'a pas de colonne de contenu. Une recherche du texte des messages dans toutes ses lignes donne **0** (`sql-S2b.txt`).
- **Push :** le message de Jean vers Awa est reçu sur le téléphone, canal `agrikonnect-messages`, notification « Nouveau message » (`ecran-13-push-recu-recadre.png`, `adb-S2-notification-push.txt`, `curl-S2-push-jean.txt`). Côté serveur, `comm.push.dispatched.v1` = 1. Chaque message crée 2 notifications pour le destinataire, une IN_APP et une PUSH, chacune avec sa clé de dédoublonnage. Ce n'est pas un doublon.
- **Rejeu identique** de `a08e510e…` : HTTP 201, le message d'origine est renvoyé (même id, `createdAt` 08:39:50.365Z d'origine). Il n'y a qu'un seul message avec cet id et qu'un seul reçu.
- **Rejeu à contenu différent :** HTTP 409 `CONFLICT`, « Identifiant de message déjà utilisé ». Le moteur répond REJECTED sur l'empreinte différente, le reçu d'origine reste APPLIED et rien n'est révélé (`curl-S2-rejeux.txt`).

### Étape 4a : journal indisponible (PASS)

- Seul le rôle `core_offline_sync_runtime` est coupé : `rolcanlogin=f`, sessions coupées. La messagerie garde son propre rôle (`S4-journal-coupure.txt`).
- Un envoi depuis le téléphone reçoit HTTP **503** `OFFLINE_SYNC_UNAVAILABLE`, réessayé automatiquement (`serveur-S4-coupure.txt`). Le journal serveur ne contient ni URL ni identifiant de connexion. La pile d'erreur n'est jointe à la réponse qu'en développement (`errorHandler.js`, `env.isDev`).
- Le téléphone garde l'opération en `SYNC_FAILED` (3 tentatives, même clé) et l'écran affiche « Non envoyé : Renvoyer » (`sqlite-S4b.txt`, `ecran-15-envoi-journal-coupe.png`). Côté serveur, rien n'est créé : messages 5 = 5, reçus 16 = 16 (`sql-S4b.txt`).
- Le journal est rétabli à 09:43:28. **Renvoi automatique** vers 09:44, sans geste sur le téléphone : HTTP 201, SYNCED après 4 tentatives, messages 5 → 6, reçu APPLIED, aucun doublon (`sqlite-S4c.txt`, `sql-S4c.txt`, `ecran-16-renvoi-auto.png`).

### Étape 4b : interface (PASS)

- **« ← Espace » :** présent dans l'en-tête de la Messagerie (`ecran-06.png`, `ecran-18-liste-espace.png`). Au toucher, il ouvre l'URL d'Espace configurée (`localhost:8081`, page vide car l'Espace web n'est pas sur le banc ; `ecran-19-apres-espace.png`).
- **Appels audio seuls :** le fil n'a qu'un seul bouton, « Appel audio ». Aucun élément vidéo ou caméra (`ui-fil-elements.txt`, `ecran-07-fil.png`).
- Au toucher, le bouton affiche proprement « Appel audio indisponible » (CALLS_ENABLED=false, LiveKit absent ; `ecran-17-appel-audio.png`).
- Le jeton LiveKit du serveur n'autorise que `TrackSource.MICROPHONE` (`integrations/livekit.js:39`). Le mobile appelle seulement `setMicrophoneEnabled`, et CallKeep a `supportsVideo:false`.
- **`pointerEvents="none"` :** toutes les couches décoratives superposées l'ont : orbes et liseré de `HeroBackground`, voile de `PressableScale`, anneaux de `CallOverlay`, `MapPreview`, centres vides. Le dégradé de fond est rendu sous le contenu.
- Au toucher, la ligne de discussion, « ← Espace », « Appel audio » et « Envoyer » répondent.

## 6. Audit COMP-01 (PASS)

`AGRIKONNECT_DB_OBS.core_audit_event.audit_record`, source `CORE-COM-01` : 8 enregistrements, tous signés en HMAC-SHA256 avec la clé Vault Transit `vault-transit:com01-audit-integrity:v1`, et chaînés (séquences 1 à 8). Le relais `comm_audit_obs_relay` a livré 4 sur 4.

| Action | sourceBloc / sourceVersion | Origine |
|---|---|---|
| `message.created` ×3 | BLOC1/V1, BLOC2/V4, BLOC3/V10 | tests du banc |
| `conversation.create` ×3 | BLOC2/V4 ×2, BLOC1/V1 | banc et création du fil de test |
| `push.device.register` ×2 | BLOC1/V1 | **appli Android réelle** (enregistrement FCM) |

L'envoi d'un message depuis l'appli produit un événement de domaine `comm.message.sent.v1`, écrit dans l'outbox propre `comm_outbox_events` (5 lignes), et non un enregistrement d'audit. Ces événements ne sont **pas relayés** (`relayed_at` vide). C'est voulu : le relais vers CORE-EVT-02 attend la validation du fondateur (gouvernance Lot 5).

## 7. SQL avant et après (DB_02)

| Relevé | messages (fil) | reçus journal | APPLIED | notif. Jean | notif. Awa | audit OBS |
|---|---|---|---|---|---|---|
| T0 (avant les scénarios) | 1 | 12 | 7 | 0 | 0 | 5 |
| S2-a (après synchro) | 4 | 15 | 10 | 6 | 0 | 7 |
| S2-b (push Jean et rejeux) | 5 | 16 | 11 | 6 | 2 | 7 |
| S4-b (journal coupé) | 5 | 16 | 11 | 6 | 2 | 7 |
| S4-c (après renvoi) | 6 | 17 | 12 | 8 | 2 | 8 |

Les fichiers complets sont `sql-T0.txt`, `sql-S1-avant.txt`, `sql-S2a.txt`, `sql-S2b.txt`, `sql-S4a.txt`, `sql-S4b.txt`, `sql-S4c.txt` et `sql-audit-comp01-et-isolation.txt`. Le journal serveur complet est `serveur-com05.log` (noms de variables seulement, aucune valeur secrète).

## 8. Constats

1. **CallKeep ouvre l'écran système « Paramètres d'appel »** au premier lancement et à la réouverture (`ecran-02-accueil.png`, `ecran-11-reouverture.png`). C'est la demande d'activation du compte d'appel. À traiter avant une version publique, par exemple en ne la déclenchant qu'au premier appel.
2. **Avertissement `expo-notifications` : son « default » introuvable** (`constat-son-default.png`). Il faut déclarer le son ou utiliser le son système. En dev, ce bandeau LogBox recouvre aussi le bas du bouton Envoyer (il n'existe pas en production).
3. **Permission CAMERA déclarée** dans l'APK (`app.json` pour les photos de statuts et pièces jointes, plus le manifeste LiveKit). Elle n'est pas accordée et n'est utilisée par aucun appel.
4. **Bouton d'outils Expo** superposé au bouton d'archive ou d'appel en haut à droite (dev seulement).
5. **Build Windows :** la limite de 260 caractères des chemins a obligé à déplacer le projet en `D:\m`, et la mémoire a demandé de fermer d'autres applications (`-Xmx2560m`, 2 workers). Il faut prévoir un build EAS ou Linux pour la suite.
6. Le message d'appel indisponible affiche des codes techniques (`CALLS_ENABLED_FALSE`, `LIVEKIT_NOT_CONFIGURED`). Mieux vaut un texte simple pour l'utilisateur final.
7. Écarts de l'étape 0 : voir 2.3.

## 9. Ce qui reste à décider

- Retirer la file d'écritures dormante et décider du sort du module statuts et des modules hors périmètre (2.3).
- Prévoir un essai d'appel audio réel avec un serveur LiveKit de test.
- La production reste **bloquée** jusqu'à la validation écrite du fondateur.
