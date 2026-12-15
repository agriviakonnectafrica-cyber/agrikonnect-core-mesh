# Scellement des lots — vérifié à la construction de l'archive

Généré le 2026-12-10T07:51:08Z par `infra/scripts/build-delivery-archive.sh`.

Chaque manifeste `MANIFEST-LOT*.sha256` est recalculé **sur le contenu même
de cette archive** (pas sur le dépôt de travail).

| Lot | Manifeste | Entrées conformes | État |
|---|---|---|---|
| Lot 0 — socle partagé `@agrikonnect/core-common` | `MANIFEST-LOT0-1.sha256` | 53/56 | **ÉVOLUTIONS** |
| Lot 1 — `CORE-OBS-01` audit | `MANIFEST-LOT0-1.sha256` | 53/56 | **ÉVOLUTIONS** |
| Lot 2 — `CORE-MDM-01` master data | `MANIFEST-LOT2.sha256` | 56/56 | **CONFORME** |
| Lot 3 — `CORE-MDM-02` mappings & taxonomies | `MANIFEST-LOT3.sha256` | 55/55 | **CONFORME** |
| Lot 4 — `CORE-EVT-01` event registry | `MANIFEST-LOT4.sha256` | 50/50 | **CONFORME** |

## Fichiers ayant évolué après le scellement du Lot 0/1

Ces fichiers ont été **modifiés sciemment par un lot ultérieur**, après la
date de scellement du manifeste `MANIFEST-LOT0-1` (2026-12-08T22:46Z).
Leur empreinte diverge donc du manifeste historique : ce ne sont **pas**
des altérations, mais des évolutions additives documentées.

| Fichier | Évolution | Lot responsable |
|---|---|---|
| `package.json` | Ajout des scripts `build`/`test`/`lint` du workspace `core-evt-01` | Lot 4 |
| `packages/core-common/src/config/config.service.ts` | Extension de la validation des paramètres externes | Lot 2 |
| `services/core-obs-01/test/integration/obs.integration.spec.ts` | Durcissement des tests d'intégration OBS | Lot 2 |

Les manifestes des Lots 2, 3 et 4 sont, eux, **intégralement conformes**.
Le rapport de chaque lot reste la référence de son périmètre validé.

## Commandes de vérification

```bash
sha256sum -c agrikonnect-core-mesh-lots0-4-validated.zip.sha256
cd core-mesh && sha256sum -c evidence/lots/MANIFEST-LOT4.sha256
```

