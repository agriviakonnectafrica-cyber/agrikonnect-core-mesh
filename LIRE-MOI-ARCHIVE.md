# AGRIKONNECT CORE-MESH — archive scellée Lots 0 → 4

Archive de sauvegarde produite avant l'ouverture du Lot 5. Elle contient
l'intégralité du code source, des migrations, des contrats, des scripts
d'infrastructure et des preuves des lots validés.

## Périmètre

| Lot | Service / composant | Emplacement |
|---|---|---|
| Lot 0 | Socle partagé `@agrikonnect/core-common` | `core-mesh/packages/core-common/` |
| Lot 1 | `CORE-OBS-01` — audit | `core-mesh/services/core-obs-01/` |
| Lot 2 | `CORE-MDM-01` — master data | `core-mesh/services/core-mdm-01/` |
| Lot 3 | `CORE-MDM-02` — mappings & taxonomies | `core-mesh/services/core-mdm-02/` |
| Lot 4 | `CORE-EVT-01` — event registry | `core-mesh/services/core-evt-01/` |
| Migrations | `V001`–`V004` par schéma, `V005` pour `core_event_registry` | `core-mesh/infra/sql/` |
| Contrats | OpenAPI Phase 3, catalogue & schémas d'événements Phase 4 | `contracts/` |
| Design | Phase 2 — design physique | `phase2/` |
| Étape D | Migrations Flyway, matrices RES-22 / 33 scénarios, preuves | `etape-d-evidence/` |
| Outils | Scripts de provisioning, vérification des manifestes | `core-mesh/infra/scripts/`, `OUTILS-VERIFICATION/` |

## Absences volontaires

- **Aucun secret.** Ni mot de passe, ni jeton, ni clé privée. Les secrets vivent
  exclusivement dans Vault KV v2 et dans `/tmp/agrikonnect-core-mesh-test/secrets/`
  (hors archive, permissions 0600).
- `core-mesh-etape-d/runtime/` est **exclu** : il contient les identifiants de
  rôles PostgreSQL et les secrets de réplication.
- `node_modules/`, `dist/`, caches de build et fichiers temporaires exclus :
  l'archive est reconstructible avec `npm ci && npm run build`.

## Vérification

```bash
# 1. Intégrité de l'archive elle-même
sha256sum -c agrikonnect-core-mesh-lots0-4-validated.zip.sha256

# 2. Intégrité du contenu, manifeste par manifeste
cd agrikonnect-core-mesh-lots0-4-validated
./OUTILS-VERIFICATION/VERIFY-ARCHIVE.sh
```

Chaque lot possède son manifeste `core-mesh/evidence/lots/MANIFEST-LOT*.sha256`
et son rapport `core-mesh/reports/CORE-LOT*-PROGRESS-001.md`.

## Reconstruction

```bash
cd core-mesh
npm ci
npm run build      # core-common, core-obs-01, core-mdm-01, core-mdm-02, core-evt-01
npm run lint && npm run lint:tests
npm run test:unit
```

Les suites d'intégration exigent PostgreSQL `AGRIKONNECT_DB_02`, Vault KV v2,
Redis, Keycloak et CORE-OBS-01 démarrés (voir `infra/scripts/`).

## Statut

Production **BLOQUÉE**. Le Lot 5 `CORE-EVT-02` n'est **pas** ouvert : il requiert
la revue architecte du Lot 4 puis une autorisation explicite.
