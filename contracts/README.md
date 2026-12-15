# AGRIKONNECT CORE-MESH — Phases 3 et 4

**Statut : PROPOSED / PENDING_APPROVAL — aucun code de production.**

Ce répertoire contient les contrats REST/OpenAPI et événements demandés pour les huit services CORE-MESH.

## Résultats

- **OpenAPI 3.1** : 8 spécifications, 73 chemins, 103 opérations ; 8/8 valides ; 1020/1020 contrôles PASS.
- **JSON Schema 2020-12** : 58 événements, 61 schémas, 58 exemples valides, 22 tests négatifs rejetés ; 1204/1204 contrôles PASS.
- **Compatibilité** : BACKWARD, baseline initiale de 58 schémas.
- **Aucune** opération DELETE, aucun `tenantId`, aucun secret exposé, aucune troisième base, aucun accès SQL croisé.
- **`GATE-E` non prononcée.**

## Lecture recommandée

1. `CORE-PHASE3-4-PROGRESS-001.md`
2. `CORE-CONTRACT-VERIFICATION-001.md`
3. `CORE-API-CONTRACTS-001/CORE-API-CONTRACTS-001.md`
4. `CORE-EVENT-CONTRACTS-001/CORE-EVENT-CATALOG-001.md`
5. `CORE-EVENT-CONTRACTS-001/ENVELOPE-AND-TRANSPORT.md`
6. `registres/`

## Rejouer les validations

```bash
cd core-mesh-contracts
python -m pip install -r requirements-contracts.txt
python tools/verify_openapi.py
python tools/verify_events.py
python tools/verify_all.py
```

## Limite de gouvernance

Le propriétaire déclare `AGRIKONNECT-CORE-GATE-C-PRONONCE-001` v1.0 transmise et `GATE-C` franchie. L'acte n'est pas disponible dans les fichiers accessibles : son contenu et ses arbitrages ne sont pas vérifiés. Les présents artefacts restent des propositions et ne constituent ni un franchissement de `GATE-E`, ni une autorisation d'implémenter ou d'exécuter du DDL.
