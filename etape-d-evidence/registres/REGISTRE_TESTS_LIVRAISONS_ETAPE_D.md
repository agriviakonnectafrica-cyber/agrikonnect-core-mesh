# Registre des tests et livraisons — Étape D

| Lot | Résultat | Emplacement |
|---|---|---|
| 33 scénarios transverses | **33/33 PASS** | `dynamic-results.json`, `logs/dynamic-final-consolidated.log` |
| 30 cas RES-22 | **30/30 PASS** | `res22-results.json`, `evidence/batches/` |
| Restauration logique | PASS | `evidence/backup-restore/` |
| PITR UTC | PASS | `evidence/pitr/` |
| HA / split-brain / RB-04 | PASS | `evidence/ha-failover/` |
| Redis RB-01 | PASS | `evidence/redis-rb01/` |
| Volumétrie RES-10 | PASS / mesures consignées | `evidence/performance/` |
| Vérification finale | **13 contrôles PASS** | `evidence/final-verification.json` |

Le manifeste `MANIFEST-ETAPE-D.sha256` couvre tous les fichiers du dossier, hors lui-même. Le script `tools/verify_package.py` contrôle les empreintes, l'absence de fichier non couvert, les résultats 33/30, les 32 migrations et l'absence de motifs de secrets.
