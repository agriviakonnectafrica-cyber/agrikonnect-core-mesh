# CORE-EVENT-CONTRACTS-001

Artefacts canoniques proposés :

- `event-catalog.json` : catalogue machine ;
- `schemas/` : enveloppe, payloads, catalogue et 58 schémas d'événements ;
- `examples/` : 58 exemples valides ;
- `compatibility-baseline.json` : baseline initiale immutable ;
- `tests/` : 22 cas négatifs et leurs résultats ;
- `transport-redis-streams.json` : règles Outbox/relay/idempotence.

Validation : `python tools/verify_events.py` depuis `core-mesh-contracts`.

Aucun seuil de retry/DLQ/rétention/taille n'est fixé. `GATE-E` reste à prononcer.
