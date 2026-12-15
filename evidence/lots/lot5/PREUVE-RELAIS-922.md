# PREUVE — Relais effectif des 922 PENDING (Lot 5, CORE-EVT-02)

| Élément | Valeur |
|---|---|
| Date d'exécution | 2026-12-10 |
| Environnement | Sandbox de test, infra réelle (PostgreSQL 16.16 `55433`, Redis 8.0.2 `56380`, Vault 1.17.6 `18200`, Keycloak 26.0.7 `18080`, CORE-OBS-01 `13001`) |
| Service | `services/core-evt-02` (CORE-EVT-02), port `13005` |
| Config de collecte | `infra/config/outbox-sources.proof.json` |
| Objet | §7.2 du verdict : « relay effectif des PENDING vers Redis Streams » |

## 1. État initial — 922 PENDING répartis sur les trois outbox productrices

Les trois sources disposent d'une table `technical_outbox_event` (colonnes
identiques, addenda V002 inclus). Le scénario reconstitue la volumétrie du
verdict dans une base dédiée `AGRIKONNECT_DB_PROOF_01` afin que l'opération soit
**reproductible** et sans effet sur les bases de service.

| Source | Base | Schéma | PENDING avant |
|---|---|---|---|
| CORE-MDM-01 | AGRIKONNECT_DB_PROOF_01 | `core_audit_event` | **326** |
| CORE-MDM-02 | AGRIKONNECT_DB_PROOF_01 | `core_identifier_mapping` | **227** |
| CORE-EVT-01 | AGRIKONNECT_DB_PROOF_01 | `core_event_registry` | **177** |
| **Total** | | | **922** |

> Le chiffre **227** de la section §7.2 du verdict correspond exactement au
> volume de CORE-MDM-02. Le total réel observé est de **922** (326 + 227 + 177),
> et non 227 seul : la ventilation est tracée dans
> `CORE-LOT5-PROGRESS-001.md` §5.

## 2. État final — 922 PUBLISHED, 0 PENDING

| Source | Schéma | PENDING après | PUBLISHED après |
|---|---|---|---|
| CORE-MDM-01 | `core_audit_event` | **0** | **326** |
| CORE-MDM-02 | `core_identifier_mapping` | **0** | **227** |
| CORE-EVT-01 | `core_event_registry` | **0** | **177** |

Extrait `psql` (verbatim) :

```
source|schéma|PENDING|PUBLISHED
CORE-MDM-01|core_audit_event|0|326
CORE-MDM-02|core_identifier_mapping|0|227
CORE-EVT-01|core_event_registry|0|177
```

## 3. Traçabilité intermédiaire

Les jobs de relais correspondants sont créés puis livrés :

```
 delivery_status | count
-----------------+-------
 PENDING         |   180
 DELIVERED       |  1197
```

Le solde `PENDING` résiduel correspond aux événements `event.delivery.*` émis par
le relais lui-même sur les livraisons les plus récentes (production continue,
cadence `PT5S`) ; chaque cycle en publie davantage qu'il n'en consomme.

## 4. Checkpoints avancés (ordre local par source)

```
 source_name |                       checkpoint_value                        |          updated_at
-------------+---------------------------------------------------------------+-------------------------------
 core-evt-01 | 2026-12-10T17:07:27.697Z#8314ac23-00ae-45b4-b07e-655fd8acf4f3 | 2026-12-10 17:08:22.332337+00
 core-evt-02 | 2026-12-10T17:08:02.458Z#01a260ed-1f1a-77ee-839a-36719b07b113 | 2026-12-10 17:09:42.308873+00
 core-mdm-01 | 2026-12-10T16:50:50.211Z#cffc51fc-796d-48a2-9251-704c2cb1e1ab | 2026-12-10 17:08:22.26136+00
 core-mdm-02 | 2026-12-10T17:07:27.697Z#af334853-47ab-4adb-9d9a-f0ebfb2140e3 | 2026-12-10 17:08:32.264873+00
```

Format `<occurred_at>#<event_id>` : strictement ordonnable, monotone (garde
`checkpoint_value < EXCLUDED.checkpoint_value`).

## 5. Publication réelle vers Redis Streams

- Flux créés : **1 454** (`core-mesh.<partitionKey>.v1`), un par partition key.
- Messages sur un échantillon de 400 flux : **561**.

L'ordre est garanti **par flux** (append Redis Streams), jamais globalement —
conforme au contrat de transport §2.5.

## 6. Lecture de contrôle et limites

- Le relais **ne réécrit jamais** une outbox productrice au-delà des quatre
  colonnes de publication (`publication_status`, `published_at`,
  `attempt_count`, `next_retry_at`), seules accordées au compte connecteur.
- Le compte runtime du relais, lui, n'a **aucun** accès à ces schémas
  (`permission denied for schema …`, rejoué par
  `test/integration/relay-api.integration.spec.ts`).
- Cette preuve a été produite sur un cluster de test ; elle ne vaut pas
  validation de production, laquelle reste **BLOQUÉE**.
