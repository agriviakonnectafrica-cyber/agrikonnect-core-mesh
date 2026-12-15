# Registre des risques et réserves — Étape D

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
- **GIN** : amélioration mesurée mais non décisive sur le count analytique (17510.347 ms contre 18468.315 ms) ; décision à revoir sur requêtes applicatives réelles.
- **Capacité** : le premier chargement a saturé le disque ; la procédure WAL et la relance complète ont abouti. Une supervision de capacité reste nécessaire.
- **Valeurs de production** : toutes `PENDING_APPROVAL`, sans exception.
- **Contradictions résiduelles Phase 7** : aucune certification « zéro contradiction résiduelle » n'est ajoutée par ce dossier.
