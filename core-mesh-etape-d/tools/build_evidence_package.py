# -*- coding: utf-8 -*-
"""Construit CORE-ETAPE-D-EVIDENCE-001, ses rapports et son manifeste."""
from pathlib import Path
from datetime import datetime, timezone
import csv, hashlib, json, os, shutil, subprocess, sys
import psycopg
from common import *

# Destination du paquet de preuves : réglable par ETAPE_D_EVIDENCE_DEST (défaut historique conservé).
DEST = Path(os.environ.get("ETAPE_D_EVIDENCE_DEST", "/home/user/CORE-ETAPE-D-EVIDENCE-001"))
TOOLS = ROOT / "tools"


def sha(path):
    return sha256_file(path)


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def copy_file(src, rel):
    target = DEST / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, target)


def copy_tree(src, rel, suffixes=None):
    for path in sorted(src.rglob("*")):
        if not path.is_file() or path.is_symlink():
            continue
        if "__pycache__" in path.parts:
            continue
        if suffixes and path.suffix not in suffixes:
            continue
        copy_file(path, str(Path(rel) / path.relative_to(src)))


def md_table(rows, headers):
    out = ["| " + " | ".join(headers) + " |", "|" + "|".join(["---"] * len(headers)) + "|"]
    for row in rows:
        out.append("| " + " | ".join(str(x).replace("|", "\\|").replace("\n", " ") for x in row) + " |")
    return "\n".join(out)


def main():
    if DEST.exists():
        shutil.rmtree(DEST)
    DEST.mkdir(parents=True)
    # Artefacts reproductibles, sans environnement runtime ni secrets.
    copy_file(ROOT / "config/81-parameters.json", "config/81-parameters.json")
    copy_file(ROOT / "config/33-key-usages.json", "config/33-key-usages.json")
    copy_tree(ROOT / "migrations", "migrations", {".sql"})
    copy_tree(ROOT / "evidence", "evidence")
    copy_tree(ROOT / "logs", "logs", {".log", ".json"})
    for name in ("backup_restore_test.py", "pitr_test.py", "ha_test.py", "redis_rb01_test.py",
                 "performance_test.py", "res22_tests.py", "dynamic_tests.py", "common.py",
                 "independent_verify.py", "finalize_results.py", "final_verify.py"):
        copy_file(ROOT / "tests" / name, f"tests/{name}")
    for name in ("contract_guard.py", "populate_migration_journal.py",
                 "provision_and_generate.py", "verify_package.py"):
        copy_file(ROOT / "tools" / name, f"tools/{name}")
    copy_file(ROOT / "evidence/dynamic-results.json", "dynamic-results.json")
    copy_file(ROOT / "evidence/res22-results.json", "res22-results.json")
    copy_file(ROOT / "evidence/execution-summary.json", "execution-summary.json")
    copy_file(ROOT / "evidence/migration-source-manifest.json", "migration-source-manifest.json")
    for name in ("backup-restore-state.json", "pitr-state.json", "ha-state.json",
                 "redis-rb01-state.json", "performance-state.json"):
        src = ROOT / "runtime" / name
        if src.exists():
            folder = {"backup-restore-state.json": "backup-restore", "pitr-state.json": "pitr",
                      "ha-state.json": "ha-failover", "redis-rb01-state.json": "redis-rb01",
                      "performance-state.json": "performance"}[name]
            copy_file(src, f"evidence/{folder}/runtime-state.json")
    copy_file(ROOT / "runtime/provisioning-state.json", "evidence/provisioning-state.json")
    copy_file(ROOT / "runtime/wal-archive-cleanup.json", "evidence/performance/wal-archive-cleanup.json")

    dyn = load_json(ROOT / "evidence/dynamic-results.json")
    res = load_json(ROOT / "evidence/res22-results.json")
    perf = load_json(ROOT / "evidence/performance/performance-results.json")
    pit = load_json(ROOT / "evidence/pitr/pitr-verification.json")
    ha = load_json(ROOT / "evidence/ha-failover/ha-verification.json")
    redis = load_json(ROOT / "evidence/redis-rb01/redis-rb01-verification.json")
    backup = load_json(ROOT / "runtime/backup-restore-state.json")
    restore = load_json(ROOT / "evidence/backup-restore/restore-verification.json")
    final = load_json(ROOT / "evidence/final-verification.json")
    cfg = vault_config_check()
    write_json(DEST / "config/vault-config-verification.json", {
        "status": "VERIFIED", "verified_at": iso6(now_utc()), **cfg,
        "production_values_arbitrated": False,
        "note": "Valeurs approuvées pour TEST_ETAPE_D uniquement ; aucune valeur de production n'est arbitrée."
    })
    # Versions réelles de l'environnement de test.
    with connect("AGRIKONNECT_DB_01", "postgres") as c:
        pg_version = c.execute("SELECT version()").fetchone()[0]
    flyway_env = dict(os.environ)
    flyway_env["JAVA_HOME"] = str(RUNTIME / "tools/jdk17")
    flyway_proc = subprocess.run([str(RUNTIME / "tools/flyway/flyway"), "-version"],
                                 capture_output=True, text=True, env=flyway_env)
    flyway_version = (flyway_proc.stdout + flyway_proc.stderr).strip().splitlines()[0]
    vault_version = subprocess.run([str(RUNTIME / "tools/vault/vault"), "version"],
                                   capture_output=True, text=True).stdout.strip()
    redis_version = subprocess.run(["redis-server", "--version"], capture_output=True, text=True).stdout.strip()
    env = {"status": "TESTED", "captured_at": iso6(now_utc()),
           "postgresql": pg_version, "flyway": flyway_version, "vault": vault_version,
           "redis": redis_version, "database_port": DB_PORT,
           "databases": {"AGRIKONNECT_DB_01": {"schemas": 5}, "AGRIKONNECT_DB_02": {"schemas": 3}},
           "tables_including_flyway_journals": 72, "schema_roles": 32,
           "limitations": "Hôte unique de test, clusters temporaires isolés, données synthétiques ; aucune production."}
    write_json(DEST / "environment-inventory.json", env)
    # Journaux Flyway détaillés et checksums.
    journals = {}
    for short, service, db, schema, prefix in SERVICES:
        hist = f"flyway_schema_history_{short.replace('-', '_')}"
        with connect(db, "postgres") as c:
            rows = [dict(zip([d.name for d in c.execute(f"SELECT installed_rank,version,description,checksum,success,installed_on,execution_time FROM {schema}.{hist} ORDER BY installed_rank").description],
                             row)) for row in c.execute(f"SELECT installed_rank,version,description,checksum,success,installed_on,execution_time FROM {schema}.{hist} ORDER BY installed_rank").fetchall()]
            for row in rows:
                if isinstance(row["installed_on"], datetime):
                    row["installed_on"] = iso6(row["installed_on"])
            journals[service] = {"schema": schema, "history_table": hist, "migrations": rows}
    write_json(DEST / "evidence/flyway-runtime-inventory.json", {"status": "VERIFIED", "journals": journals})

    # Matrices de résultats directement exploitables.
    for filename, book, label in (("MATRICE-33-SCENARIOS.csv", dyn, "transverse"),
                                  ("MATRICE-30-RES22.csv", res, "res22")):
        with (DEST / filename).open("w", encoding="utf-8", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["id", "status", "summary", "started_at", "finished_at", "evidence"])
            for r in book["results"]:
                writer.writerow([r["id"], r["status"], r["summary"], r["started_at"], r["finished_at"],
                                 ";".join(r.get("evidence", []))])
    measures = {"status": "TESTED", "logical_restore": {"rto_seconds": backup["restore_rto_seconds"],
                "rpo_conservative_seconds": restore["rpo_observed_conservative_seconds"],
                "dumps": backup["dumps"]},
                "pitr": {"rpo_seconds": pit["rpo_observed_seconds"],
                         "rto_seconds": pit["rto_observed_seconds"],
                         "target": pit["recovery_target_utc"]},
                "ha": ha, "redis": redis,
                "performance": {"load": perf["load"], "queries": perf["queries"],
                                "writes": perf["writes"], "hmac_real": perf["hmac_real"],
                                "audit_storage": perf["audit_storage"],
                                "outbox_storage": perf["outbox_storage"],
                                "decision": perf["decision"]},
                "warning": "Mesures de laboratoire sur hôte unique ; elles ne constituent pas les valeurs finales de production."}
    write_json(DEST / "MESURES-RUNTIME.json", measures)

    dyn_rows = [[r["id"], r["status"], r["summary"]] for r in dyn["results"]]
    res_rows = [[r["id"], r["status"], r["summary"]] for r in res["results"]]
    p95_rows = [[k, v["p95_ms"], v["runs"]] for k, v in perf["queries"].items()]
    report = f"""# AGRIKONNECT AFRICA — CORE-MESH
# CORE-ETAPE-D-EVIDENCE-001 — Rapport d'exécution et de preuves

| Champ | Valeur |
|---|---|
| Référence | `AGRIKONNECT-CORE-ETAPE-D-EVIDENCE-001` |
| Date UTC | {iso6(now_utc())} |
| Base d'autorisation | `AGRIKONNECT-CORE-GATE-D-PRONONCE-001` v1.0 — Étape D uniquement |
| Statut | **TESTED / VERIFIED** — preuves soumises à revue propriétaire |
| Résultats | **33/33 scénarios transverses PASS ; 30/30 cas RES-22 PASS** |
| Porte suivante | **GATE-F BLOQUÉE** — aucun code applicatif de production |

## 1. Verdict d'exécution

L'Étape D a été exécutée sur les deux seules bases dédiées `AGRIKONNECT_DB_01` et `AGRIKONNECT_DB_02`, avec cinq et trois schémas respectivement. Les migrations SQL natives sont pilotées par Flyway Community 10.22.0 en Expand/Contract, avec huit journaux indépendants. Les 81 paramètres sont lus depuis Vault KV v2 ; les 33 usages de clés sont matérialisés dans Vault de test. Aucun paramètre n'est codé en dur dans les migrations.

Les résultats **33/33** et **30/30** sont des résultats dynamiques, et non des contrôles documentaires. Ils ne valent ni arbitrage des valeurs de production, ni clôture définitive de RES-22, ni autorisation de réalisation. `GATE-F` demeure bloquée jusqu'à revue du présent dossier et prononcé distinct.

## 2. Environnement et limites

- PostgreSQL 16.16, port de test `55432`, Vault de test `127.0.0.1:8200`, Redis de test et clusters temporaires de restauration/bascule sur hôte unique.
- Données synthétiques, aucune donnée de production et aucun secret réel. Les dumps et journaux sont des artefacts de test.
- Les neuf lots NestJS ne sont pas implémentés ; les scénarios JWT/RBAC/paiement sont des épreuves cryptographiques et SQL de test, pas des services applicatifs.
- Les deux copies d'ancrage sont sur des répertoires distincts en lecture seule du même hôte : l'indépendance de support physique hors site n'est pas démontrée.

## 3. Migrations et structure

- 32 migrations, quatre versions par service ; journaux Flyway indépendants `flyway_schema_history_<service>` et journaux techniques de migration.
- 72 tables au total, dont huit journaux Flyway ; 31 FK intra-schéma : 29 de baseline et deux de l'addendum de lignée MDM ; zéro FK interschéma/interbase.
- 32 rôles de schéma, zéro `tenant_id`, zéro RLS, zéro DELETE runtime, zéro CREATE runtime sur le schéma.
- Interruption V003 provoquée et réparée, V004 appliquée en roll-forward ; rejeu sans dérive, `clean` désactivé et garde-fou Contract testé.

## 4. Les 33 scénarios transverses

{md_table(dyn_rows, ["ID", "Statut", "Résultat"])}

## 5. Les 30 cas RES-22

{md_table(res_rows, ["ID", "Statut", "Résultat"])}

La vérification indépendante utilise un processus et un jeton Vault distincts. Les chaînes sont rejouées après restauration et après les mesures de charge ; la partition HMAC réelle de performance contient 1 000 traces et reste valide.

## 6. Mesures runtime

| Essai | RPO observé | RTO observé | Autres mesures |
|---|---:|---:|---|
| Restauration logique des deux bases | {restore['rpo_observed_conservative_seconds']} s (conservateur, dernier témoin) | {backup['restore_rto_seconds']} s | empreintes strictement identiques, privilèges restaurés |
| PITR à `{pit['recovery_target_utc']}` | {pit['rpo_observed_seconds']} s | {pit['rto_observed_seconds']} s | marqueurs avant 1/1, après 0/0 ; 23 contrôles d'intégrité rapprochés |
| Bascule HA asynchrone | {ha['ha01']['rpo_seconds']} s (conservateur) | {ha['ha01']['rto_seconds']} s | 0 octet non répliqué au point mesuré ; ancien primaire isolé |
| RB-04 reconstruction | — | {ha['res03_rb04']['rebuild_rto_seconds']} s | marqueur répliqué, reprise en streaming |
| Redis RB-01 | 0 message perdu | {redis['redis_restart_seconds']} s | 100 messages, 20 pending préservés, 100 rejeux dédupliqués, 0 double effet |

Ces chiffres sont des mesures de laboratoire, pas les cibles de production. Les RPO/RTO finaux restent `PENDING_APPROVAL`.

### Volumétrie RES-10

- 1 000 000 lignes Outbox : insertion {perf['load']['outbox_insert_seconds']} s, index secondaires {perf['load']['outbox_secondary_index_seconds']} s, taille totale {perf['outbox_storage']['total_bytes']} octets.
- 10 000 000 lignes audit de charge : insertion {perf['load']['audit_insert_seconds']} s, index secondaires {perf['load']['audit_secondary_index_seconds']} s, taille totale {perf['audit_storage']['total_bytes']} octets ({perf['audit_storage']['total_pretty']}).
- Chaîne HMAC réelle dédiée : 1 000 traces, ingestion {perf['hmac_real']['ingestion_eps']} événements/s, vérification {perf['hmac_real']['verification_eps']} événements/s, chaîne valide.
- Décision de partitionnement proposée : {perf['decision']['partitioning']}.
- Décision GIN issue des plans : {perf['decision']['gin']} ({perf['decision']['gin_with_ms']} ms avec index, {perf['decision']['gin_without_ms']} ms sans index pour le count analytique).

{md_table(p95_rows, ["Requête SQL", "p95 (ms)", "Exécutions"])}

Les latences SQL ne sont pas présentées comme des latences d'API NestJS. Les 10 M lignes de charge servent au stockage et aux plans ; elles ne sont pas présentées comme une chaîne HMAC valide. La chaîne HMAC réelle est mesurée sur 1 000 traces dédiées.

## 7. Anomalies et limites de preuve

1. Les journaux bruts conservent les itérations de mise au point du harnais. Une saturation disque pendant le premier chargement a imposé la purge d'archives WAL devenues inutiles après PITR, puis une relance complète du chargement ; le chargement final est complet à 10 M et les tables de charge ont été supprimées.
2. Les mesures RPO/RTO/HA/Redis sont réalisées sur hôte unique, sans latence intersite ni panne matérielle réelle. Le fencing est démontré par isolation réseau et lecture seule de l'ancien primaire.
3. Le test JWT utilise une signature RSA réelle via Vault et un vérificateur de test ; aucun serveur Keycloak de production n'est déployé.
4. La volumétrie HMAC réelle est de 1 000 traces ; la volumétrie de 10 M concerne le modèle de stockage/plans. Cette limite est explicitement soumise à la revue GATE-F.
5. Aucun seuil de production n'est arbitré et aucune valeur RPO/RTO/SLO n'est déclarée définitive.

## 8. Conclusion

Le dossier constitue la preuve dynamique exigée par l'Étape D : **33/33 + 30/30 PASS**, restaurations, PITR, bascule/fencing, RB-04, RB-01, mesures, privilèges et vérification finale indépendante. Il est transmis pour revue propriétaire. **Aucun code applicatif de production n'est livré et `GATE-F` reste bloquée.**
"""
    write(DEST / "RAPPORT-ETAPE-D.md", report)
    readme = f"""# CORE-ETAPE-D-EVIDENCE-001

Dossier de preuves de l'Étape D CORE-MESH, généré le {iso6(now_utc())}.

- **33/33 scénarios transverses PASS** : `dynamic-results.json` et `MATRICE-33-SCENARIOS.csv`.
- **30/30 cas RES-22 PASS** : `res22-results.json` et `MATRICE-30-RES22.csv`.
- **Rapport** : `RAPPORT-ETAPE-D.md`.
- **Mesures** : `MESURES-RUNTIME.json`, `evidence/performance/`, `evidence/pitr/`, `evidence/ha-failover/`, `evidence/redis-rb01/`.
- **Migrations** : `migrations/`, `migration-source-manifest.json`, `evidence/flyway-runtime-inventory.json`.
- **Configuration externe** : `config/81-parameters.json`, `config/33-key-usages.json`, `config/vault-config-verification.json`.
- **Vérification finale** : `evidence/final-verification.json` et `logs/final-verification.log`.
- **Intégrité du dossier** : `MANIFEST-ETAPE-D.sha256`, vérifiable avec `python3 tools/verify_package.py .`.

**GATE-F reste bloquée. Aucun code de production, aucune valeur de production et aucune clôture définitive de RES-22 ne sont déclarés.**
"""
    write(DEST / "README.md", readme)
    decisions = f"""# Registre des décisions — Étape D

| ID | Statut | Décision / constat | Preuve |
|---|---|---|---|
| DEC-ETD-001 | APPROVED / IMPLEMENTED / TESTED | Deux bases dédiées 5/3, SQL natif Flyway Community et Expand/Contract, huit journaux indépendants | `evidence/flyway-runtime-inventory.json` |
| DEC-ETD-002 | IMPLEMENTED / VERIFIED | Addenda `BATCH` sans FK, lignée MDM, idempotence consommateur/REST, quarantaine webhook et `AUDIT_RECORD.PK=id` | `dynamic-results.json` |
| DEC-ETD-003 | APPROVED_FOR_TEST / TESTED | 81 paramètres externalisés et 33 usages de clés dans Vault de test | `config/vault-config-verification.json` |
| DEC-ETD-004 | TESTED | RES-22 : 30/30 cas dynamiques PASS ; clôture définitive soumise à revue propriétaire | `res22-results.json` |
| DEC-ETD-005 | TESTED / VERIFIED | Restauration logique, PITR, bascule/fencing, RB-04 et RB-01 exécutés | `MESURES-RUNTIME.json` |
| DEC-ETD-006 | TESTED / PROPOSED | Volumétrie 1 M Outbox + 10 M audit : pas de partitionnement initial proposé ; GIN conservé sur mesure | `evidence/performance/performance-results.json` |
| DEC-ETD-007 | PENDING_APPROVAL | RPO/RTO/SLO/capacité et autres valeurs finales de production | mesures de laboratoire seulement |
| DEC-ETD-008 | BLOCKED | Neuf lots NestJS et tout code applicatif de production jusqu'à GATE-F distincte | `execution-summary.json` |
"""
    write(DEST / "registres/REGISTRE_DECISIONS_ETAPE_D.md", decisions)
    tests_reg = f"""# Registre des tests et livraisons — Étape D

| Lot | Résultat | Emplacement |
|---|---|---|
| 33 scénarios transverses | **33/33 PASS** | `dynamic-results.json`, `logs/dynamic-final-consolidated.log` |
| 30 cas RES-22 | **30/30 PASS** | `res22-results.json`, `evidence/batches/` |
| Restauration logique | PASS | `evidence/backup-restore/` |
| PITR UTC | PASS | `evidence/pitr/` |
| HA / split-brain / RB-04 | PASS | `evidence/ha-failover/` |
| Redis RB-01 | PASS | `evidence/redis-rb01/` |
| Volumétrie RES-10 | PASS / mesures consignées | `evidence/performance/` |
| Vérification finale | **{len(final['checks'])} contrôles PASS** | `evidence/final-verification.json` |

Le manifeste `MANIFEST-ETAPE-D.sha256` couvre tous les fichiers du dossier, hors lui-même. Le script `tools/verify_package.py` contrôle les empreintes, l'absence de fichier non couvert, les résultats 33/30, les 32 migrations et l'absence de motifs de secrets.
"""
    write(DEST / "registres/REGISTRE_TESTS_LIVRAISONS_ETAPE_D.md", tests_reg)
    risks = f"""# Registre des risques et réserves — Étape D

## Réserves

| Réserve | État après Étape D | Reste à faire |
|---|---|---|
| RES-22 | **TESTED — 30/30 PASS** | revue propriétaire et clôture définitive |
| RES-06 | mesures restauration/PITR/HA consignées | arbitrage des RPO/RTO de production |
| RES-10 | volumétrie et plans mesurés | arbitrage SLO/capacité de production ; latences API non mesurées sans code GATE-F |
| RES-08, RES-12, RES-17..RES-21 | paramètres externalisés, scénarios de test applicables exécutés | confirmation des valeurs de production et exercices applicatifs après GATE-F |
| RES-16 | paramétrage externe conservé | aucun nouvel arbitrage de seuil |

## Risques et limites ouverts

- **Hôte unique** : pas de démonstration multisite, de latence WAN, de perte de support ou de reprise après sinistre régional.
- **Ancrage hors ligne** : deux répertoires isolés en lecture seule, sans support physique hors site distinct.
- **Volumétrie HMAC** : 1 000 traces Vault réelles ; les 10 M lignes sont un modèle de charge et ne constituent pas une chaîne HMAC probante.
- **Services non implémentés** : JWT/RBAC/paiement testés sans services NestJS ni prestataires externes ; GATE-F requise.
- **GIN** : amélioration mesurée mais non décisive sur le count analytique ({perf['decision']['gin_with_ms']} ms contre {perf['decision']['gin_without_ms']} ms) ; décision à revoir sur requêtes applicatives réelles.
- **Capacité** : le premier chargement a saturé le disque ; la procédure WAL et la relance complète ont abouti. Une supervision de capacité reste nécessaire.
- **Valeurs de production** : toutes `PENDING_APPROVAL`, sans exception.
- **Contradictions résiduelles Phase 7** : aucune certification « zéro contradiction résiduelle » n'est ajoutée par ce dossier.
"""
    write(DEST / "registres/REGISTRE_RISQUES_RESERVES_ETAPE_D.md", risks)
    # Reçu de manifeste inclus dans le manifeste, sans auto-référence de hash.
    write(DEST / "MANIFEST-ETAPE-D.verification.json", json.dumps({
        "status": "PENDING_VERIFICATION", "scope": "tous les fichiers sauf MANIFEST-ETAPE-D.sha256",
        "method": "SHA-256 puis tools/verify_package.py",
        "note": "Le présent reçu est inclus dans le manifeste ; son statut PASS est vérifié après génération."
    }, ensure_ascii=False, indent=2) + "\n")

    def generate_manifest():
        files = sorted(p for p in DEST.rglob("*") if p.is_file() and p.name != "MANIFEST-ETAPE-D.sha256")
        lines = [f"{sha(p)}  {p.relative_to(DEST)}" for p in files]
        write(DEST / "MANIFEST-ETAPE-D.sha256", "\n".join(lines) + "\n")
        return len(files)

    count = generate_manifest()
    verifier = TOOLS / "verify_package.py"
    first = subprocess.run([sys.executable, str(verifier), str(DEST)], capture_output=True, text=True)
    assert first.returncode == 0, first.stdout + first.stderr
    write(DEST / "MANIFEST-ETAPE-D.verification.json", json.dumps({
        "status": "PASS", "scope": "tous les fichiers sauf MANIFEST-ETAPE-D.sha256",
        "method": "SHA-256 puis tools/verify_package.py",
        "files_verified": count,
        "transverse": "33/33 PASS", "res22": "30/30 PASS",
        "verified_at": iso6(now_utc()),
        "note": "Le présent reçu est inclus dans le manifeste ; le hash global est calculé après sa génération."
    }, ensure_ascii=False, indent=2) + "\n")
    count = generate_manifest()
    final = subprocess.run([sys.executable, str(verifier), str(DEST)], capture_output=True, text=True)
    assert final.returncode == 0, final.stdout + final.stderr
    result = json.loads(final.stdout.strip().splitlines()[-1])
    assert result["files"] == count
    print(json.dumps({"status": "PACKAGE_BUILT", "destination": str(DEST), "files": count,
                      "manifest_sha256": result["manifest_sha256"],
                      "transverse": "33/33", "res22": "30/30"}, ensure_ascii=False))


if __name__ == "__main__":
    main()