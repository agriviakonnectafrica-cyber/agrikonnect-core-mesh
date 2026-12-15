# CORE-MESH-UNIFIED-STABILIZATION-001 — Stabilisation unifiée de CORE-MESH

| Champ | Valeur |
|---|---|
| Date | 2026-12-15 |
| Dépôt | `agrikonnect-core-mesh` (git local, sans dépôt distant) |
| Commit de code livré | `81ea85e` (manifeste et archive au § 9) |
| Périmètre | COMP-01 à COMP-06, 3 Blocs, versions V1 à V10 |
| Bases | AGRIKONNECT_DB_01 et AGRIKONNECT_DB_02 uniquement (+ base d'audit d'OBS) |
| **Production** | **BLOQUÉE jusqu'à la validation écrite du fondateur** |

Format de chaque point : RCA (cause) · Impact · Mise en œuvre · Preuves.

---

## 1. Décisions du fondateur appliquées

| Réf. | Décision | Où |
|---|---|---|
| R3 | Clore + procédure (rapprochement PAY-01) | `reports/CORE-PAY-01-R3-PROCEDURE-001.md` |
| R4 | Devises CDF + USD | PAY-01 V006 |
| R5 | Encaissement + Versement | PAY-01 V006 |
| D-COM-01 | Tables de messagerie dans DB_02, schéma `core_communication`, isolé de `core_offline_sync` (rôles et privilèges distincts, zéro FK ni jointure entre schémas) | `infra/scripts/provision-test-postgres-core-communication.sh`, ERD ADD-COM-01 |

Preuve d'isolement (réelle, `packages/offline-core/test-integration/isolation-schemas.integration.test.js`) : les deux schémas existent seulement dans DB_02 ; le rôle runtime de chacun est refusé sur l'autre ; 0 FK entre schémas (`pg_constraint`) ; 0 vue ni fonction croisée ; aucun rôle membre de l'autre, aucun BYPASSRLS ni superutilisateur.

---

## 2. Point 1 — Liens serveur de COMP-05 (TypeScript / NestJS)

**RCA.** CORE-COM (Express) n'émettait son audit que dans sa table locale et lisait ses secrets dans l'environnement : aucun lien vers COMP-01 ni vers Vault.

**Mise en œuvre.** Paquet `packages/core-com-links` (TypeScript strict, NestJS) :
- `origine.ts` : `X-Source-Bloc` / `X-Source-Version` validés par la topologie du SDK (version seule → Bloc déduit ; couple incohérent → `SOURCE_INCOHERENTE`) ;
- `audit.ts` : `CommAuditEmitter`, signature HMAC-SHA256 par Vault Transit (clé non exportable `com01-audit-integrity`, identifiant `vault-transit:com01-audit-integrity:v<n>`), forme canonique JCS couvrant **sourceBloc et sourceVersion**, transport M2M `core_obs_01.ingest`, charge en liste blanche (aucun contenu, nom, téléphone), clé d'idempotence stable, non bloquant mais toujours journalisé ;
- `secrets.ts` : lecture Vault KV v2, liste blanche de noms, rapport sans valeur ;
- `module.ts` : `CoreComLinksModule.forRoot()` + fabrique sans framework.

Branchement dans CORE-COM : `src/demarrage.js` (secrets Vault AVANT la configuration, échec fermé), middleware d'origine (400 `SOURCE_INCOHERENTE`), origine inscrite dans `comm_audit_events`, relais planifié `audit.relayToObs`. La table d'audit locale sert d'outbox : **seuls les actes commités** partent vers OBS (migration additive `20261215010000_comm_audit_obs_relay`). CORE-OBS-01 accepte désormais `CORE-COM-01` (partition de chaîne propre).

**RCA trouvée en route (sécurité, tous services).** `VaultClient` (core-common) lisait `VAULT_TOKEN` AVANT le fichier de jeton du service. Sur le banc, chaque service démarré tournait donc en jeton racine et les politiques à moindre privilège n'étaient jamais exercées (le test d'intégration l'a révélé : COM-01 lisait les secrets de PAY-01). Ordre corrigé (jeton explicite > fichier > AppRole > `VAULT_TOKEN`), test `vault-jeton.spec.ts`. Les 9 suites d'intégration repassent avec les jetons réduits.

**Preuves.** Unitaires core-com-links 17 ; intégration réelle core-com-links 6 (actes reçus et chaînés par OBS pour BLOC1/V1, BLOC2/V4, BLOC3/V10 ; signature vérifiée par Vault ; falsifier l'origine casse la signature ; jeton de COM-01 refusé sur la clé et les secrets de PAY-01 ; chaque rôle DB reste dans son schéma) ; DB réelle CORE-COM 5 (origine HTTP → audit → relais → OBS ; 400 sur couple incohérent ; rejeu sans second acte ; transaction annulée jamais relayée).

---

## 3. Point 2 — Application mobile sur le moteur hors ligne unique

**RCA.** Le mobile avait sa propre file (outbox FIFO + envoi Socket.IO/REST maison), distincte du moteur canonique `agrikonnect-offline-first-20261212-155445` (= `packages/offline-core`).

**Mise en œuvre.**
- offline-core : entité `comm.message` (ajout seul, même nom que le registre serveur `core_offline_sync`), aire `communication`, déclarations TypeScript.
- Mobile : `src/services/fileMessagesCoeur.ts` = magasin + transport du `SyncEngine` partagé. **`localTempId = clientOpId`** : l'identifiant local est créé par `newOpId()` et sert d'`opId`. Table SQLite additive `sync_operations`. Refus définitif (403/404/409/4xx) archivé sans réessai ; panne (réseau, 401, 408, 429, 5xx) réessayée. Pré-dépôt des médias conservé ; reprise des messages mis en file par l'ancienne version, avec le même identifiant. La file FIFO maison et l'envoi Socket.IO sont retirés (un seul chemin, journalisé côté serveur).

| Vérifié par tests automatisés | En attente du build Android de développement |
|---|---|
| Contrat `comm.message` (offline-core, 60/60) | SQLite natif réel (`sync_operations` créée, persistance après redémarrage) |
| Coupure réseau → échec temporaire → un seul envoi au retour | NetInfo / AppState déclenchant la synchro sur un vrai téléphone |
| Réponse perdue après application serveur → renvoi sans doublon | Envoi réel en mode avion puis reconnexion contre le backend du banc |
| Refus 409 archivé, jamais renvoyé ; reprise d'un envoi interrompu ; ordre FIFO | Pré-dépôt d'un média réel (photo, note vocale) puis envoi |
| Typecheck strict mobile (0 erreur), 130/130 tests mobiles | Migration d'un téléphone ayant des messages en file de l'ancienne version |
| **Bundle Android Hermes construit par Metro** (`expo export --platform android`, 12 Mo) contenant le moteur partagé | Build EAS du dépôt unifié (le paquet lié est hors du dossier mobile) |
| Côté serveur : reçus `core_offline_sync` APPLIED / DUPLICATE / REJECTED (5 tests DB réels) | |

Limite connue : l'application Web de CORE-COM n'a pas de file d'envoi hors ligne des messages ; elle n'utilise pas offline-core.

---

## 4. Point 3 — Numérotation unique COMP-01..06

Document complet : `COMP-NUMEROTATION-001.md` (correspondance, 21 + 26 fichiers, empreintes avant / après).

| Composant | Ancien | Officiel |
|---|---|---|
| CORE-OBS | COMP-06 | COMP-01 |
| CORE-MDM | COMP-04 | COMP-02 |
| CORE-EVT | COMP-01/02 | COMP-03 |
| CORE-PAY | COMP-03 | COMP-04 |
| CORE-COM | (dans INT-01) | COMP-05 = `CORE-COM-01` |
| CORE-INT | COMP-05 | COMP-06 |

Appliqué au code, aux schémas d'événements, aux OpenAPI, au SDK (déjà conforme) et à la documentation. Migrations SQL scellées et manifestes de lots historiques **non réécrits** (règle additive) ; écarts documentés.

---

## 5. Matrice COMP-01..06 × 3 Blocs × V1..V10

Légende : **R** raccordé dans le code de la version · **B** prouvé au banc réel pour cette origine · **C** contrat prêt (SDK, origine validée, tests unitaires des 10 versions) sans backend raccordé · **—** non ouvert par décision.

| Bloc | Version | COMP-01 OBS | COMP-02 MDM | COMP-03 EVT | COMP-04 PAY | COMP-05 COM | COMP-06 INT |
|---|---|---|---|---|---|---|---|
| BLOC1 | V1 | B (via audit COM) | C | — (Lot 5 non ouvert en V1) | C | **R** (`coreMeshComm.js`, interrupteur `COREMESH_COMM_ENABLED`) + B | C (lecture seule `/api/v1/integration`) |
| BLOC1 | V2 | C | C | C | C | C | C |
| BLOC1 | V6 | C | C | C | C | C | C |
| BLOC1 | V7 | C | C | C | C | C | C |
| BLOC1 | V8 | C | C | C | C | C | C |
| BLOC2 | V3 | C | C | C | C | C | C |
| BLOC2 | V4 | **B** | C | C | C | **B** | C |
| BLOC2 | V5 | C | C | C | C | C | C |
| BLOC3 | V9 | C | C | C | C | C | C |
| BLOC3 | V10 | **B** | C | C | C | **B** | C |

Constat honnête : seule la V1 consomme réellement CORE-MESH. Les backends `agrikonnect-bloc1-api` et `agrikonnect-bloc2-api` n'existent pas sous forme unifiée, et le dossier `bloc3` est vide. Les services COMP-01..06 sont prêts et prouvés au banc ; chaque raccordement V2..V10 attend son backend de Bloc.

---

## 6. Point 4 — Banc réel et scan anti-secret

Exécution du 2026-12-15, 19:10 à 19:13 (heure de Kinshasa), commit `81ea85e`, sur le banc WSL Ubuntu. L'infrastructure est réelle : PostgreSQL 17 (DB_01, DB_02, DB_OBS), Redis, Vault, Keycloak, OBS et PAY-01 en processus. Les bases sont recréées à neuf et chaque service est reprovisionné avant les tests.

**Portes de qualité** (racine du dépôt) :

| Porte | Résultat |
|---|---|
| `npm ci` | exit 0 |
| `build` | exit 0 |
| `lint` (tsc strict) | exit 0 |
| `lint:tests` | exit 0 |
| `test:unit` | exit 0 : 11 suites, 679 tests, 0 échec |

**Intégration réelle** :

| Composant | Résultat |
|---|---|
| core-obs-01 (COMP-01) | 9 / 9 |
| core-mdm-01 (COMP-02) | 18 / 18 |
| core-mdm-02 (COMP-02) | 50 / 50 |
| core-evt-01 (COMP-03) | 40 / 40 |
| core-evt-02 (COMP-03) | 40 / 40 |
| core-pay-01 (COMP-04) | 59 / 59 |
| core-pay-02 (COMP-04) | 33 / 33 |
| core-int-01 (COMP-06) | 35 / 35 |
| coremesh-sdk | 6 / 6 |
| offline-core | 17 / 17 |
| **core-com-links (COMP-05)** | **6 / 6** : audit signé reçu par OBS pour BLOC1/V1, BLOC2/V4 et BLOC3/V10, signature vérifiée par Vault, origine falsifiée rejetée, cloisonnement des jetons et des schémas prouvé |

**CORE-COM (COMP-05)** :

| Suite | Résultat |
|---|---|
| `check`, `check:contracts` | exit 0 |
| unitaires | 228 / 228 |
| e2e | 28 / 28 |
| base réelle (schéma public) | 28 / 28 |
| base réelle (schéma `core_communication` dans DB_02) | 28 / 28 |
| relais d'audit vers OBS (`relais-audit-obs.db`) | inclus dans les 28, passe |

**Mobile** (même commit) : offline-core 60 / 60, typecheck 0 erreur, tests mobiles 130 / 130, `expo export --platform android` exit 0.

**Scan anti-secret** (`infra/scripts/scan-secrets.py`, 1 133 fichiers) : **VIERGE**, 0 correspondance non exemptée. Il a été relancé avant chaque commit de cette stabilisation et sur le contenu de l'archive (§ 9).

---

## 7. Constats ouverts (à arbitrer, rien n'est bloquant pour le banc)

1. **PAY-01** : la transition d'état et l'écriture outbox sont dans deux transactions distinctes (fenêtre d'incohérence si le processus tombe entre les deux).
2. **INT-01** : secrets littéraux de banc dans ses scripts de test (valeurs de test, hors production).
3. **Scellement Lots 0-4** : manifestes divergents de l'état actuel (fichiers modifiés par les lots 5-8 et par la RCA Vault). Écarts listés dans `contracts/CORE-COM-ADD-01/evidence/verification.json` (64/68).
4. **Mobile** : les points de la colonne droite du § 3 exigent un build Android de développement.
5. **Web CORE-COM** : pas de file hors ligne des messages.

---

## 8. Garde-fous respectés

- V1 : aucune modification (`coreMeshComm.js`, interrupteur, routage `VITE_/EXPO_PUBLIC_COREMESH_*`, outbox `domain_events`, `/api/v1/integration` lecture seule). Lot 5 / CORE-EVT-02 non ouvert en V1.
- Migrations : additives uniquement ; aucune migration scellée V001-V004 modifiée.
- Zéro mock d'infrastructure dans les tests d'intégration (PostgreSQL 17, Vault, Keycloak, Redis, OBS réels).
- Aucun secret dans le dépôt ni dans les archives (§ 6).
- **Production : BLOQUÉE.**

---

## 9. Manifestes SHA-256

Périmètre : les 113 fichiers ajoutés ou modifiés entre `72539b1` (décision DB_02) et `81ea85e` (dernier commit de code), soit les commits `37f4d2f`, `eb7dc13`, `2ef8129` et `81ea85e` (+3 189 / −415 lignes). Aucun fichier supprimé. Les empreintes sont calculées sur l'arbre du commit, puis vérifiées contre la copie de travail (`sha256sum -c` conforme).

| Manifeste ou artefact | SHA-256 |
|---|---|
| `MANIFEST-STABILIZATION-001.sha256` (113 fichiers) | `fc4f6146505432cabeefeea1cda897be89f689ff651e709920d928140f4fdd58` |
| `evidence/delivery/agrikonnect-core-mesh-stabilization-001-20261215-1925.zip` (archive delta, 113 fichiers, 584 Ko) | `c529e7344a3612210d2c25b5270ff178177ca2687bba82f55fa1e94b956b71d9` |
| `COMP-NUMEROTATION-001.md` | `20f1b7869945c273bb3f686e1f93a820997a360e9688a878def0153406cfbee1` |
| `contracts/MANIFEST.sha256` (162 fichiers, recalculé) | `365c70f3c42a920d994d6be5ae978baa5fcf898e7158456aaa3cf5df806da08b` |
| `contracts/CORE-COM-ADD-01/MANIFEST.sha256` (34 fichiers, recalculé) | `3ca2ef2ca53eeb4c10499ea3b31245c4314ec29d67858f9b656ca02fe93c5c6f` |

L'archive vient de `git archive` sur le commit `81ea85e`. Elle ne contient ni `.env`, ni clé, ni fichier de mot de passe de banc, ni le compte de service Firebase. Son contenu a été extrait puis scanné : **VIERGE**. Le présent document n'est pas dans le manifeste, puisqu'il le cite.

Vérifier : `sha256sum -c MANIFEST-STABILIZATION-001.sha256` à la racine du dépôt, et `sha256sum -c agrikonnect-core-mesh-stabilization-001-20261215-1925.zip.sha256` dans `evidence/delivery/`.
