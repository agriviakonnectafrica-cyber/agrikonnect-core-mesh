# AGRIKONNECT AFRICA — CORE-MESH
# CORE-ETAPE-D-EVIDENCE-001 — Rapport d'exécution et de preuves

| Champ | Valeur |
|---|---|
| Référence | `AGRIKONNECT-CORE-ETAPE-D-EVIDENCE-001` |
| Date UTC | 2026-12-08T18:15:54.558399Z |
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

| ID | Statut | Résultat |
|---|---|---|
| D-API-01 | PASS | Réponse 201 rejouable puis conflit logique 409 |
| D-APP-01 | PASS | Append-only : INSERT oui, UPDATE/DELETE non |
| D-APP-02 | PASS | Contenu publié refusé, transition DEPRECATED autorisée |
| D-AUD-01 | PASS | RECORD avec FK, HMAC et chaîne vérifiés |
| D-AUD-02 | PASS | BATCH sans enregistrement créé et accepté |
| D-AUD-03 | PASS | BATCH avec enregistrement rejeté par contrainte |
| D-AUD-04 | PASS | Protocole RES-22 complet : 30/30 cas dynamiques PASS |
| D-BAK-01 | PASS | Restauration logique isolée de chaque base et privilèges vérifiés |
| D-BAK-02 | PASS | PITR UTC des deux bases, marqueurs et rapprochement RES-22 |
| D-DDL-01 | PASS | 2 bases et 8 schémas 5/3 créés |
| D-DDL-02 | PASS | PK/FK/UNIQUE/CHECK/dates positifs et négatifs |
| D-EVT-01 | PASS | Atomicité état/Outbox et doublon détectable |
| D-EVT-02 | PASS | Deux consommateurs concurrents, un seul effet |
| D-HA-01 | PASS | Bascule physique avec fencing, RPO/RTO mesurés |
| D-HA-02 | PASS | Ancien primaire isolé/lecture seule, double écriture refusée |
| D-ISO-01 | PASS | 32 rôles, privilèges et isolation 5/3 |
| D-ISO-02 | PASS | search_path propriétaire + pg_catalog uniquement |
| D-MDM-01 | PASS | Même lignée et même code sur deux versions |
| D-MDM-02 | PASS | Chevauchement rejeté, dérogation historisée |
| D-MDM-03 | PASS | Cycle, parent autre version et profondeur rejetés |
| D-MIG-01 | PASS | 8 journaux Flyway indépendants, checksums et roll-forward |
| D-MIG-02 | PASS | DROP/TRUNCATE bloqués et clean Flyway désactivé |
| D-PAY-01 | PASS | UNKNOWN conservé, répétition idempotente bloquée |
| D-PAY-02 | PASS | Signature invalide mise en quarantaine et retraitement historisé |
| D-PERF-01 | PASS | Volumétrie RES-10 exécutée et plans mesurés |
| D-RES-01 | PASS | Panne Redis SIGKILL, reprise AOF et absence de double effet |
| D-RES-02 | PASS | Rejeu DLQ borné, auditable et idempotent |
| D-RES-03 | PASS | Bascule PostgreSQL RB-04 et reconstruction de l'ancien primaire |
| D-RES-04 | PASS | Révocation signature, vérification historique et reprise RB-05 |
| D-SEC-01 | PASS | JWT valide accepté, six invalides refusés sans journaliser le jeton |
| D-SEC-02 | PASS | 27 scopes, refus interservice et SoD |
| D-SEC-03 | PASS | 33 usages et rotations avec vérification historique |
| D-SEC-04 | PASS | Aucun secret/JWT/payload sensible dans les artefacts |

## 5. Les 30 cas RES-22

| ID | Statut | Résultat |
|---|---|---|
| AUD-T01 | PASS | Genèse séquence 1 et previousHmac NULL |
| AUD-T02 | PASS | Cinq traces chaînées |
| AUD-T03 | PASS | Canonicalisation JCS indépendante de l'ordre |
| AUD-T04 | PASS | Null, absence et objet vide non ambigus |
| AUD-T05 | PASS | NFC obligatoire, UTC et six décimales |
| AUD-T06 | PASS | Altérations détectées sur la copie canonique |
| AUD-T07 | PASS | Suppression détectée dans la copie |
| AUD-T08 | PASS | Insertion/réordonnancement détectés |
| AUD-T09 | PASS | Rejeu détecté par les clés d'idempotence |
| AUD-T10 | PASS | 40 insertions concurrentes sans fork |
| AUD-T11 | PASS | Rollback transactionnel sans trou |
| AUD-T12 | PASS | Contrôle RECORD avec FK 1:N |
| AUD-T13 | PASS | Lot BATCH valide sans audit_record_id |
| AUD-T14 | PASS | BATCH avec FK rejeté par CHECK |
| AUD-T15 | PASS | Altération de lot détectée, preuve FAIL conservée |
| AUD-T16 | PASS | Bornes début inclus / fin exclue |
| AUD-T17 | PASS | Partition vide représentée avec compteur zéro |
| AUD-T18 | PASS | Rotation sans rupture historique |
| AUD-T19 | PASS | Lot de transition multi-versions ancré |
| AUD-T20 | PASS | Retrait de clé explicite puis restauration contrôlée |
| AUD-T21 | PASS | Nouvelle genèse/ancre de reprise, période marquée |
| AUD-T22 | PASS | Deux copies relues et vérifiées en lecture seule |
| AUD-T23 | PASS | Fichier manquant et altération détectés |
| AUD-T24 | PASS | Continuité des ancres et suppression détectée |
| AUD-T25 | PASS | Restauration PITR UTC des deux bases et rapprochement indépendant |
| AUD-T26 | PASS | Privilèges runtime et triggers append-only vérifiés |
| AUD-T27 | PASS | Vault indisponible : aucun HMAC ni enregistrement, reprise sûre |
| AUD-T28 | PASS | Aucune clé, référence acteur/ressource ou payload en clair dans les preuves |
| AUD-T29 | PASS | Volumétrie RES-10 mesurée et chaîne HMAC réelle échantillonnée |
| AUD-T30 | PASS | Second opérateur technique, jeton et processus distincts |

La vérification indépendante utilise un processus et un jeton Vault distincts. Les chaînes sont rejouées après restauration et après les mesures de charge ; la partition HMAC réelle de performance contient 1 000 traces et reste valide.

## 6. Mesures runtime

| Essai | RPO observé | RTO observé | Autres mesures |
|---|---:|---:|---|
| Restauration logique des deux bases | {'DB_01': 0.106, 'DB_02': 0.165} s (conservateur, dernier témoin) | 0.854 s | empreintes strictement identiques, privilèges restaurés |
| PITR à `2026-12-08T17:46:12.437334Z` | 1.119 s | 0.226 s | marqueurs avant 1/1, après 0/0 ; 23 contrôles d'intégrité rapprochés |
| Bascule HA asynchrone | 0.123 s (conservateur) | 0.225 s | 0 octet non répliqué au point mesuré ; ancien primaire isolé |
| RB-04 reconstruction | — | 1.501 s | marqueur répliqué, reprise en streaming |
| Redis RB-01 | 0 message perdu | 0.035 s | 100 messages, 20 pending préservés, 100 rejeux dédupliqués, 0 double effet |

Ces chiffres sont des mesures de laboratoire, pas les cibles de production. Les RPO/RTO finaux restent `PENDING_APPROVAL`.

### Volumétrie RES-10

- 1 000 000 lignes Outbox : insertion 16.772 s, index secondaires 11.481 s, taille totale 630054912 octets.
- 10 000 000 lignes audit de charge : insertion 550.969 s, index secondaires 269.344 s, taille totale 10075545600 octets (9609 MB).
- Chaîne HMAC réelle dédiée : 1 000 traces, ingestion 378.41 événements/s, vérification 771.27 événements/s, chaîne valide.
- Décision de partitionnement proposée : AUCUN partitionnement initial : 10 000 000 lignes < 50 000 000 et taille mesurée < 100 Go ; réévaluation sur seuil durable ou dégradation.
- Décision GIN issue des plans : CONSERVÉ pour les requêtes de containment mesurées (17510.347 ms avec index, 18468.315 ms sans index pour le count analytique).

| Requête SQL | p95 (ms) | Exécutions |
|---|---|---|
| audit_pk_point | 0.267 | 50 |
| audit_correlation | 0.231 | 50 |
| audit_source_time_page | 0.33 | 50 |
| audit_keyset_50 | 0.23 | 50 |
| outbox_ready_50 | 0.469 | 50 |

Les latences SQL ne sont pas présentées comme des latences d'API NestJS. Les 10 M lignes de charge servent au stockage et aux plans ; elles ne sont pas présentées comme une chaîne HMAC valide. La chaîne HMAC réelle est mesurée sur 1 000 traces dédiées.

## 7. Anomalies et limites de preuve

1. Les journaux bruts conservent les itérations de mise au point du harnais. Une saturation disque pendant le premier chargement a imposé la purge d'archives WAL devenues inutiles après PITR, puis une relance complète du chargement ; le chargement final est complet à 10 M et les tables de charge ont été supprimées.
2. Les mesures RPO/RTO/HA/Redis sont réalisées sur hôte unique, sans latence intersite ni panne matérielle réelle. Le fencing est démontré par isolation réseau et lecture seule de l'ancien primaire.
3. Le test JWT utilise une signature RSA réelle via Vault et un vérificateur de test ; aucun serveur Keycloak de production n'est déployé.
4. La volumétrie HMAC réelle est de 1 000 traces ; la volumétrie de 10 M concerne le modèle de stockage/plans. Cette limite est explicitement soumise à la revue GATE-F.
5. Aucun seuil de production n'est arbitré et aucune valeur RPO/RTO/SLO n'est déclarée définitive.

## 8. Conclusion

Le dossier constitue la preuve dynamique exigée par l'Étape D : **33/33 + 30/30 PASS**, restaurations, PITR, bascule/fencing, RB-04, RB-01, mesures, privilèges et vérification finale indépendante. Il est transmis pour revue propriétaire. **Aucun code applicatif de production n'est livré et `GATE-F` reste bloquée.**
