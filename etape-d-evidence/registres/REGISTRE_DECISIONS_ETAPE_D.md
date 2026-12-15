# Registre des décisions — Étape D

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
