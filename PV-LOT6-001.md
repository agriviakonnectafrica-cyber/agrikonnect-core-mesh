# PV-LOT6-001 — Procès-verbal de recette du Lot 6 (CORE-PAY-01)

**Objet** : recette du Lot 6 — service `CORE-PAY-01` (connecteur de paiement)
**Date de recette** : 2026-12-11
**Lieu d'exécution** : poste client — `D:\AGRIKONNECT\Soupabase\Nouveau dossier\AKRIKONNECT -CORE MESH\CORE PROPRE\agrikonnect-core-mesh-lots0-4-validated`
**Archive reçue** : `agrikonnect-core-mesh-lot6-FINAL-64e65919.zip` — SHA-256 `64e6591992e981c3b4e4a7cf84ccfd50e8b745b5a3560df152895e85d5049b0f`
**Verdict** : **RECETTE PRONONCÉE — conforme sur les critères vérifiables hors infrastructure**
**Production** : **BLOQUÉE** (voir §7)
**Lot 7 (`CORE-PAY-02`)** : **NON OUVERT**

---

## 1. Objet de la recette

Vérifier que le Lot 6 est **installé, intègre et fonctionnel** sur l'environnement réel du client,
et que les lots antérieurs (0 à 5) n'ont subi aucune régression.

---

## 2. Contrôles exécutés sur le poste client

### 2.1 Intégrité de l'archive et du contenu

| # | Contrôle | Commande | Résultat | Verdict |
|---|---|---|---|---|
| C1 | Empreinte de l'archive | `sha256sum …FINAL-64e65919.zip` | `64e65919…5049b0f` | **CONFORME** |
| C2 | Extraction | `unzip` | 769 fichiers | **CONFORME** |
| C3 | Manifeste interne | étape `[3/6]` du script | **PASS — 767 empreintes** + 3 contrats GATE-E | **CONFORME** |
| C4 | Application | étape `[5/6]` | `0 ajouté, 6 écrasé, 763 identique` | **CONFORME** |
| C5 | Non-régression Lots 0→5 | étape `[6/6]` | **5/5 PASS**, 21 écarts documentés (§8 bis) | **CONFORME** |
| C6 | Préservation `core-mesh-etape-d/` | `find` | **255 / 255** fichiers | **CONFORME** |
| C7 | Préservation `node_modules/` | étape `[5/6]` | préservé | **CONFORME** |

**Les 6 fichiers écrasés** (journal `ECRASEMENT-LOT6-20261211-143345.txt`) :

```
MANIFEST-LOT6.sha256
services/core-evt-01/test/setup.ts
services/core-evt-02/test/setup.ts
services/core-mdm-01/test/setup.ts
services/core-mdm-02/test/setup.ts
services/core-obs-01/test/setup.ts
```

→ 5 correctifs de `setup.ts` + 1 manifeste. **Aucun fichier de production (`src/`) écrasé.**

### 2.2 Compilation et qualité

| # | Contrôle | Commande | Résultat | Verdict |
|---|---|---|---|---|
| C8 | Compilation | `npm run build` | **7 / 7 workspaces**, 0 erreur | **CONFORME** |
| C9 | Analyse statique | `npm run lint` | **7 / 7 workspaces**, 0 erreur | **CONFORME** |
| C10 | Anti-secret | `python infra/scripts/scan-secrets.py` | **VIERGE** — 61 fichiers analysés, 0 correspondance | **CONFORME** |

### 2.3 Tests unitaires — **368 / 368**

| Workspace | Suites | Tests | Verdict |
|---|---|---|---|
| `@agrikonnect/core-common` | 1 | **12** | PASS |
| `@agrikonnect/core-obs-01` | 1 | **7** | PASS |
| `@agrikonnect/core-mdm-01` | 4 | **66** | PASS |
| `@agrikonnect/core-mdm-02` | 3 | **61** | PASS |
| `@agrikonnect/core-evt-01` | 4 | **61** | PASS |
| `@agrikonnect/core-evt-02` | 4 | **52** | PASS |
| `@agrikonnect/core-pay-01` | 7 | **109** | PASS |
| **TOTAL** | **24** | **368** | **0 échec** |

Exécution réelle sur le poste client, `npm run test:unit`, sans infrastructure de test provisionnée.

### 2.4 Structure installée

| Élément | Attendu | Constaté | Verdict |
|---|---|---|---|
| `services/` | 6 workspaces | **6** | CONFORME |
| `contracts/` | 163 livrés + contrats client | **533** (163 livrés + `CORE-COM-ADD-01`) | CONFORME |
| `core-mesh-etape-d/` | 255 | **255** | CONFORME |
| `OUTILS-VERIFICATION/` | 4 | **4** | CONFORME |
| `.gitignore`, `.gitattributes` | présents | **présents** | CONFORME |
| Fichiers hors `node_modules`/`dist` | 769 | 769 après retrait du backup imbriqué | CONFORME |
| Fichiers `dist/` (générés) | n/a | 777 (produits par `npm run build`) | NORMAL |

---

## 3. Défauts du livrable — historique des corrections

Sept archives successives ont été nécessaires. **Aucun de ces défauts n'a été détecté par
les contrôles internes du fournisseur** : tous l'ont été par l'exécution chez le client.

| # | Défaut | Détecté par | Correction |
|---|---|---|---|
| D1 | `contracts/` absent de l'archive | `git status` client | 163 fichiers intégrés |
| D2 | `core-mesh-etape-d/` absent (255 fichiers) | `ls` client | intégré, préservé à l'installation |
| D3 | 19 chemins `/home/user/…` codés en dur dans les tests | grep client | helper `test/chemins.ts`, remontée vers `package.json` |
| D4 | 5 `setup.ts` exigeant un banc de test inexistant (`ENOENT`) | `npm run test:unit` client | garde `existsSync` + `fixtureAvailable()` |
| D5 | Empreinte de référence périmée dans le script (auto-référence) | `[1/6]` client | lecture de `<zip>.sha256`, plus de constante |
| D6 | Cache navigateur servant l'archive précédente | `0 écrasé` client | nom de fichier horodaté |
| D7 | Nom d'archive réutilisé 6 fois | idem | idem |

**Impact sur le client** : les états intermédiaires n'ont jamais endommagé le projet.
Chaque échec survenait **avant écriture** (`[1/6]` contrôle d'empreinte, `[4/6]` test de renommage).
Aucun fichier client n'a été perdu (`0 écrasé` jusqu'au passage final).

---

## 4. Points de vigilance constatés

| # | Constat | Traitement |
|---|---|---|
| V1 | `Device or resource busy` au renommage du dossier cible | Contourné : mode « bascule en place », sans renommage ni suppression |
| V2 | `tsc`/`jest` introuvables après `npm install` | `npm install --include=dev` (devDependencies non installées au 1er passage) |
| V3 | `node_modules` du backup imbriqué dans le projet | À sortir — sans impact sur le code |
| V4 | Historique Git perdu (`.git` déplacé puis `rm -rf`) | **Assumé** : dépôt local conservé tel quel, à la demande du client |
| V5 | 50 vulnérabilités npm (transitives) | Hors périmètre — **ne pas lancer `npm audit fix`** (casserait le lock) |

---

## 5. Constat sur la conduite du lot

Ce lot a nécessité **sept itérations de livraison**. Le constat doit être consigné sans
atténuation :

- Les contrôles du fournisseur vérifiaient **l'intégrité interne** de ce qu'il produisait
  (manifestes, empreintes, structure de son propre espace de travail).
- Ils ne vérifiaient **pas l'adéquation au dépôt réel du client** : fichiers présents chez
  le client mais absents de l'archive, chemins absolus propres à l'espace de travail du
  fournisseur, dépendance à une infrastructure inexistante chez le client.
- **La recette n'a de valeur que si elle s'exécute chez le client.** C'est la leçon
  opérationnelle de ce lot.

Aucun de ces défauts n'a mis en danger les données du client.

---

## 6. Critères de recette

| Critère | Exigence | Résultat |
|---|---|---|
| Archive intègre et vérifiable | empreinte + manifeste | **SATISFAIT** |
| Application sans perte de fichier | 0 suppression | **SATISFAIT** |
| Non-régression Lots 0→5 | manifestes scellés | **SATISFAIT** (21 écarts documentés) |
| Compilation | 7 workspaces | **SATISFAIT** |
| Analyse statique | 7 workspaces | **SATISFAIT** |
| Tests unitaires | ≥ 368 | **SATISFAIT — 368/368** |
| Aucun secret dans le livrable | scan vierge | **SATISFAIT** |
| `CORE-PAY-01` : 14 opérations OpenAPI | conformité contrat | **SATISFAIT** (tests unitaires pay-01) |
| Payload Option A conforme | schéma JSON | **SATISFAIT** (15 tests event-payloads) |
| Machine d'états B1 | transitions | **SATISFAIT** (18 tests) |
| précision monétaire B5 | `NUMERIC(19,4)` | **SATISFAIT** (21 tests) |

---

## 7. Réserves — production bloquée

| # | Réserve | Nature |
|---|---|---|
| R1 | **197 tests d'intégration non exécutés** — exigent PostgreSQL `:55433`, Vault `:18200`, Redis `:56380`, Keycloak `:18080` | Bloquant pour la production, non bloquant pour la recette du code |
| R2 | `CHECK` DDL de machine d'états non ajouté (Étape D gelée) | Additif à prévoir |
| R3 | Opération orpheline `01a26201-d830-74e0-80e7-5b0375ccf21b` (statut `REQUESTED`) | Décision d'exploitation |
| R4 | RES-17 — précision métier non certifiée | Ouverte |
| R5 | PAY-01-D05 — `operationType` en texte libre | Ouverte |
| R6 | Historique Git local perdu | Assumé par le client |

---

## 8. Conclusion

**Le Lot 6 est RECEVABLE sur l'ensemble de ses critères vérifiables hors infrastructure.**

- `CORE-PAY-01` est installé, compile, et passe **109/109** de ses tests unitaires.
- Les **5 lots antérieurs** restent intacts (**259/259** tests, manifestes scellés à 5/5).
- **368 tests** au total, **0 échec**, sur l'environnement réel du client.
- Aucun secret, aucun fichier de production écrasé, aucune perte de données.

**La production reste BLOQUÉE** tant que les réserves R1 à R5 ne sont pas levées,
en particulier l'exécution des 197 tests d'intégration sur une infrastructure provisionnée.

**Le Lot 7 (`CORE-PAY-02`) n'est pas ouvert.**

---

*Établi le 2026-12-11 — recette exécutée par le client, contrôles reproduits par le fournisseur.*
