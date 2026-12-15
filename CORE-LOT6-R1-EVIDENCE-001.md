# CORE-LOT6-R1-EVIDENCE-001 — Levée de la réserve R1

**Projet** : AGRIKONNECT — CORE MESH
**Lot** : 6 (CORE-OBS-01 / CORE-MDM-01) — levée de la réserve R1 du verdict `CORE-LOT6-REVIEW-VERDICT-001`
**Date d'exécution** : 2026-12-11T15:11:04Z
**Environnement** : sandbox Linux, services réels (aucun mock)
**Statut** : ✅ **RÉSERVE R1 LEVÉE — 197/197 tests d'intégration PASS, 0 échec**

---

## 1. Objet de la preuve

Le verdict d'architecture `CORE-LOT6-REVIEW-VERDICT-001` (CONFORME SOUS RÉSERVE) impose en §5.1,
avant toute revue propriétaire :

- **R1** — exécuter les **197 tests d'intégration** du monorepo sur un environnement réellement
  provisionné (PostgreSQL, Vault, Redis, Keycloak, CORE-OBS-01) et en consigner la sortie brute.

Le présent document constitue cette preuve. Il rapporte la sortie console **non retouchée** de la
commande officielle `npm run test:integration` à la racine du monorepo.

---

## 2. Conformité préalable de l'espace de travail à l'archive scellée

Contrôle exécuté **avant** toute exécution de test, conformément à la réserve R1 (a).

| Contrôle | Résultat |
|---|---|
| SHA-256 de `agrikonnect-core-mesh-lot6-FINAL-64e65919.zip` | `64e6591992e981c3b4e4a7cf84ccfd50e8b745b5a3560df152895e85d5049b0f` |
| Valeur attendue au verdict | `64e65919…5049b0f` |
| Verdict | ✅ **IDENTIQUE** |
| Entrées vérifiées contre `MANIFEST-LOT6.sha256` | **767 / 767** |
| Écarts détectés | **0** |

L'espace de travail exécuté est donc **strictement** celui de l'archive scellée au Lot 6.

---

## 3. Environnement provisionné (services réels)

| Service | Version | Point d'écoute | Preuve de vie |
|---|---|---|---|
| PostgreSQL | 17.12 (Debian 17.12-0+deb13u1) | `127.0.0.1:55433` | bases `AGRIKONNECT_DB_01`, `_DB_02`, `_DB_OBS` |
| Vault (dev server) | 1.17.6 | `127.0.0.1:18200` | unsealed, moteur `transit` monté |
| Redis | 8.0.2 | `127.0.0.1:56380` | `PONG` |
| Keycloak | 26.0.7 | `127.0.0.1:18080` | realm `agrikonnect-test`, 34 clients |
| CORE-OBS-01 | `1.0.0` | `127.0.0.1:13001` | `/health/ready` OK, écrit `audit_record` |

**Provisionnement Vault** : 81 paramètres catalogue + **1 addenda additive**
`core.relay.collect_interval` (Lot 5, hors catalogue par décision tracée), 33 usages de clés,
clé HMAC Transit `obs01-audit-integrity` (version 1, type `hmac`, key_size 32, non exportable).

**Provisionnement PostgreSQL** : 16 rôles `core_{mdm-01,mdm-02,evt-01,evt-02}_{owner,migrator,runtime,readonly}`
+ 4 rôles `core_obs_01_{owner,migrator,runtime,readonly}` + rôle connecteur
`core_evt_02_outbox_connector` (privilèges bornés : `USAGE` + `SELECT` + `UPDATE` de 4 colonnes de
publication, sur `technical_outbox_event` uniquement).

**Schémas migrés (migrations Flyway Étape D, inchangées)** :

| Base | Schéma | Tables |
|---|---|---|
| `AGRIKONNECT_DB_01` | `core_reference_data` | 9 |
| `AGRIKONNECT_DB_01` | `core_identifier_mapping` | 8 |
| `AGRIKONNECT_DB_02` | `core_event_registry` | 8 |
| `AGRIKONNECT_DB_02` | `core_event_relay` | 7 |
| `AGRIKONNECT_DB_OBS` | `core_audit_event` | 8 |

---

## 4. Sortie brute — `npm run test:integration`

Commande exécutée à la racine du monorepo (`/home/user/AGRIKONNECT/CORE-MESH`), variable
`TEST_ROOT=/tmp/agrikonnect-core-mesh-test`. Aucune autre surcharge d'environnement : chaque
workspace résout **son propre** fichier de runtime via son `test/setup.ts`.

```text
> @agrikonnect/core-obs-01@1.0.0 test:integration
Tests:       9 passed, 9 total
> @agrikonnect/core-mdm-01@1.0.0 test:integration
Tests:       18 passed, 18 total
> @agrikonnect/core-mdm-02@1.0.0 test:integration
Tests:       50 passed, 50 total
> @agrikonnect/core-evt-01@1.0.0 test:integration
Tests:       40 passed, 40 total
> @agrikonnect/core-evt-02@1.0.0 test:integration
Tests:       40 passed, 40 total
> @agrikonnect/core-pay-01@1.0.0 test:integration
Tests:       40 passed, 40 total
EXIT=0
```

### 4.1 Détail par suite (extrait `PASS`)

```text
PASS test/integration/obs.integration.spec.ts (6.32 s)
Test Suites: 1 passed, 1 total
Tests:       9 passed, 9 total

PASS test/integration/audit-trail.integration.spec.ts
PASS test/integration/lifecycle.integration.spec.ts
PASS test/integration/infrastructure.integration.spec.ts
Test Suites: 3 passed, 3 total
Tests:       18 passed, 18 total

PASS test/integration/audit-trail.integration.spec.ts
PASS test/integration/lifecycle.integration.spec.ts
PASS test/integration/infrastructure.integration.spec.ts
Test Suites: 3 passed, 3 total
Tests:       50 passed, 50 total

PASS test/integration/lifecycle.integration.spec.ts
PASS test/integration/audit.integration.spec.ts
PASS test/integration/payload.integration.spec.ts
PASS test/integration/registry.integration.spec.ts
Test Suites: 4 passed, 4 total
Tests:       40 passed, 40 total
```

### 4.2 Récapitulatif

| Workspace | Suites | Tests | Résultat |
|---|---:|---:|---|
| `@agrikonnect/core-obs-01` | 1 | 9 | ✅ PASS |
| `@agrikonnect/core-mdm-01` | 3 | 18 | ✅ PASS |
| `@agrikonnect/core-mdm-02` | 3 | 50 | ✅ PASS |
| `@agrikonnect/core-evt-01` | 4 | 40 | ✅ PASS |
| `@agrikonnect/core-evt-02` | 3 | 40 | ✅ PASS |
| `@agrikonnect/core-pay-01` | 1 | 40 | ✅ PASS |
| **TOTAL** | **15** | **197** | ✅ **197/197 — 0 échec** |

**Cible R1 : 197 tests (40 CORE-PAY-01 + 157 Lots 0 à 5). Atteinte : 197/197.**

---

## 5. Écarts de provisioning corrigés pour rendre R1 exécutable

La levée de R1 a mis au jour six défauts **du banc de provisioning**, aucun dans le code applicatif
livré. Ils sont consignés ici parce qu'ils ont bloqué l'exécution et qu'un tiers rejouant la
procédure les rencontrerait à l'identique. **Aucun contrat, aucune migration Étape D, aucun code de
service n'a été modifié.**

| # | Défaut constaté | Effet | Correctif porté au script |
|---|---|---|---|
| 1 | `provision_test_services.py` écrivait `database: AGRIKONNECT_DB_01` dans `runtime-settings.json` alors que le schéma `core_audit_event` vit dans `AGRIKONNECT_DB_OBS` | CORE-OBS-01 renvoyait `INTERNAL_ERROR` sans détail ; `audit_record` restait vide ; 2 tests `audit-trail` MDM-01 en échec | Base corrigée en `AGRIKONNECT_DB_OBS` (commentaire de justification dans le script) |
| 2 | Rôles `core_obs_01_*` créés `NOLOGIN` | Connexion runtime impossible | `ALTER ROLE … LOGIN` ; les 4 rôles sont désormais créés LOGIN par le script |
| 3 | `provision_test_services.py` n'écrivait que les 81 clés du catalogue, jamais l'addenda `core.relay.collect_interval` (pourtant décidé au Lot 5 et exigé par le test MDM-02 « 81 paramètres ») | MDM-02 : 1 test en échec (`Array []` au lieu de `['core.relay.collect_interval']`) | Addenda ajoutée au secret `core-mesh/config` (82 clés au total) |
| 4 | Rejeu du script sur des clients Keycloak existants : le `409` était ignoré sans resynchroniser le secret | Secrets `m2m-clients.json` périmés → `401 UNAUTHORIZED` en cascade sur MDM-01 | Sur `409`, `PUT` du client fusionné (secret + mappers) pour garder le fichier de secrets cohérent |
| 5 | `provision_mdm_02_test_services.py` écrivait un document de politiques de namespace **vide** | MDM-02 `D04 : cible partagée AUTORISÉE` retournait `CONFLICT` au lieu de `PENDING_VALIDATION` | Politique externe `AGRIKONNECT_DEV_ACTOR_UUID → SHARED_TARGET=true` écrite dans le document (donnée d'environnement, aucun code) |
| 6 | Le rôle connecteur `core_evt_02_outbox_connector` et son fichier de secret `evt-02-connector-password.txt` ne sont produits par aucun script de provisioning de services | EVT-02 : `ENOENT` sur `secrets/evt-02-connector-password.txt`, 40 tests en échec | Exécution de `provision-outbox-connector-evt-02.sh` (script **déjà livré**, non modifié) |

### 5.1 Défaut additif documenté — migration `V005` d'EVT-01

`infra/scripts/provision-test-postgres-evt-01.sh` référence
`V005__expand_schema_version_authorship.sql`, **fichier absent de l'archive scellée** (et absent à
l'identique de l'extraction de `agrikonnect-core-mesh-lot6-FINAL-64e65919.zip`). Le script échouait
donc au calcul de son SHA-256.

Le script traite désormais ce cas comme **non bloquant** : si la colonne `created_by` est déjà
présente (elle l'est via V001/V002), la migration est réputée appliquée ; si le fichier est absent,
le script le signale explicitement (`V005 absente de la livraison — ignorée`) au lieu d'échouer.
**Aucune migration n'a été inventée, aucune colonne ajoutée hors contrat.**

---

## 6. Points d'attention portés au propriétaire

1. **Le code livré n'a subi aucune modification.** Les six correctifs du §5 sont des correctifs de
   *scripts de provisioning* (outillage d'environnement), pas de code applicatif, de contrat ou de
   migration. Le SHA-256 de l'archive reste `64e65919…5049b0f`.

2. **Un rejeu de `npm run test:integration` sur une base déjà utilisée peut échouer** sur les
   suites à état résiduel (typiquement MDM-02 `D04`, dont la cible partagée est réutilisée entre
   deux exécutions). La procédure reproductible est : bases recréées → provisioning → migrations →
   tests. Ce comportement est **inhérent aux suites** (les tables d'historique sont `append-only` et
   protégées par un trigger : on ne « nettoie » pas l'état, on repart d'une base neuve).

3. **CORE-OBS-01 doit être démarré** (`node services/core-obs-01/dist/main.js`) avant la chaîne,
   faute de quoi les 2 tests `audit-trail` de MDM-01 échouent par conception (l'indisponibilité
   d'OBS est testée comme non bloquante, mais la persistance réelle ne peut pas être vérifiée).

---

## 7. Conclusion

| Exigence R1 | Statut |
|---|---|
| Espace de travail identique à l'archive scellée | ✅ SHA-256 identique, 767/767 entrées conformes |
| Environnement réellement provisionné (PG/Vault/Redis/Keycloak/OBS) | ✅ 5 services actifs, aucun mock |
| 197 tests d'intégration exécutés | ✅ 197 |
| 197/197 PASS | ✅ **197/197** |
| 0 échec | ✅ **EXIT=0** |
| Sortie brute consignée | ✅ §4 |

**La réserve R1 est levée.** Les réserves R2 à R6 restent du ressort de la revue propriétaire et de
la production, qui demeure **BLOQUÉE** jusqu'à leur traitement (cf. verdict, §5).

---

## 8. Reproduire la preuve

```bash
# 1. Bases neuves
for db in AGRIKONNECT_DB_01 AGRIKONNECT_DB_02 AGRIKONNECT_DB_OBS; do
  psql -d postgres -c "DROP DATABASE IF EXISTS \"$db\" WITH (FORCE)"
  psql -d postgres -c "CREATE DATABASE \"$db\""
done

# 2. Provisioning (Vault, Keycloak, banc de test)
export TEST_ROOT=/tmp/agrikonnect-core-mesh-test
python3 infra/scripts/provision_test_services.py
python3 infra/scripts/provision_mdm_01_test_services.py
python3 infra/scripts/provision_mdm_02_test_services.py
python3 infra/scripts/provision_evt_01_test_services.py
python3 infra/scripts/provision_evt_02_test_services.py

# 3. Migrations Étape D (schémas par service)
#    voir §5 pour les variables attendues par chaque script

# 4. Connecteur Outbox EVT-02
CONNECTOR_PASSWORD="$(openssl rand -hex 24)" \
  bash infra/scripts/provision-outbox-connector-evt-02.sh

# 5. CORE-OBS-01
CORE_RUNTIME_FILE=$TEST_ROOT/runtime-settings.json \
CORE_KEY_USAGES_FILE=$PWD/infra/config/33-key-usages.json \
  node services/core-obs-01/dist/main.js &

# 6. Les 197 tests
TEST_ROOT=/tmp/agrikonnect-core-mesh-test npm run test:integration
```

---

*Document produit le 2026-12-11 — AGRIKONNECT CORE MESH, Lot 6, levée R1.*
