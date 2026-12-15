# Provenance — @agrikonnect/offline-core

Moteur hors-ligne **canonique et unique** de CORE-MESH (décision du fondateur,
directive « Stabilisation unifiée »). Il sert COMP-05 (CORE-COM) et toute
application Web ou Mobile qui écrit hors connexion.

| Élément | Valeur |
|---|---|
| Archive source | `agrikonnect-offline-first-20261212-155445.tar.gz` |
| SHA-256 archive | `961437399ad8bab3e00b78f8399c4e11a5556e26528b33001c99e8bda713aa44` |
| Manifeste d'origine | `docs/MANIFEST-OFFLINE-ORIGINE.sha256` (64 lignes, vérifié OK à l'import) |
| Fichiers repris tels quels | `src/*`, `test/*`, `docs/*.md` |
| Seule modification | `package.json` : ajout des scripts `test:unit` et `test:integration` attendus par le dépôt |

## Séparation mécanisme / métier (décision du fondateur)

- **Mécanisme** (journal des opérations, reçus, conflits, curseur) : schéma
  `core_offline_sync` dans `AGRIKONNECT_DB_02`.
- **Métier** (fiches agricoles, inspections, observations…) : chez le service
  propriétaire de chaque entité, jamais dans CORE-MESH. La migration Supabase
  d'origine est gardée **pour référence seulement** dans `reference/`. Elle
  n'est appliquée nulle part.
