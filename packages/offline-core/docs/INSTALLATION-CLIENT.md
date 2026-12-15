# Installation chez le client

Guide pour l'équipe qui installe le système sur le poste du client.

---

## 1. Ce qui est livré

| Élément | Rôle |
|---|---|
| `packages/offline-core/` | Le cœur partagé — ne pas modifier sans refaire les tests |
| `apps/web/` | L'application web (PWA) |
| `apps/mobile/` | L'application mobile (React Native) |
| `backend/` | Le schéma Supabase et le service local |
| `tools/` | Démarrage du banc, validation, scan de sécurité |
| `docs/` | Cette documentation |

---

## 2. Prérequis sur le poste client

| Logiciel | Version minimale | Vérifier avec |
|---|---|---|
| Node.js | 20 LTS | `node --version` |
| npm | 10 | `npm --version` |
| PostgreSQL | 15 (17 recommandé) | `psql --version` |
| Chromium (tests) | récent | `npx playwright install chromium` |

**Réseau** : le poste doit pouvoir joindre le projet Supabase en HTTPS.

---

## 3. Procédure d'installation

### Étape 1 — Extraire l'archive

```bash
unzip agrikonnect-offline-first-<horodatage>.zip
cd OFFLINE-FIRST
```

### Étape 2 — Vérifier l'intégrité

```bash
sha256sum -c MANIFEST-OFFLINE.sha256
```

**Toute ligne en `FAILED` invalide l'archive.** Ne pas poursuivre : redemander la livraison.

### Étape 3 — Installer les dépendances

```bash
npm install
```

Attendu : environ 350 paquets, aucun avertissement critique.

### Étape 4 — Configurer

Créer le fichier `.env` **hors du dépôt** (ou utiliser les variables d'environnement du serveur) :

```
SUPABASE_URL=https://xxxxxxxx.supabase.co
SUPABASE_ANON_KEY=<clé publique>
DATABASE_URL=postgres://...        # réservé au serveur, jamais au client
SUPABASE_JWT_SECRET=<secret>       # réservé au serveur, jamais au client
```

> **Règle absolue** : `SUPABASE_JWT_SECRET`, `SUPABASE_SERVICE_ROLE_KEY` et `DATABASE_URL` ne doivent **jamais** apparaître dans un fichier servi au navigateur ni dans le code de l'application mobile.

### Étape 5 — Construire l'application web

```bash
cd apps/web
npm run build
```

Attendu :
```
[build] Service Worker : 6 fichiers précachés, ~183 Ko
[build] OK — fichiers produits : index.html, app.js, styles.css, sw.js, manifest.webmanifest
```

### Étape 6 — Démarrer

```bash
cd ../..
bash tools/bench-up.sh
```

Attendu :
```
[bench] banc prêt :
[bench]   PostgreSQL  http://127.0.0.1:55440  (base offline_test2)
[bench]   Backend     http://127.0.0.1:54321
[bench]   Web         http://127.0.0.1:5173
```

### Étape 7 — Vérifier

Ouvrir `http://127.0.0.1:5173` dans un navigateur.

Contrôles visuels :
- bandeau vert « En ligne » en haut ;
- quatre compteurs à zéro ;
- bouton « Synchroniser maintenant » ;
- formulaire « Nouvelle fiche agricole ».

---

## 4. Validation à réception

Exécuter la suite complète :

```bash
bash tools/run-all-tests.sh
```

Puis vérifier la dernière ligne de `RESULTATS-TESTS.txt` :

```
TOUT EST VERT — 0 échec
```

Attendu dans le détail :

| Suite | Résultat attendu |
|---|---|
| Cœur partagé | 54 / 54 |
| Mobile | 18 / 18 |
| Moteur backend | 23 / 23 |
| Navigateur réel | 44 / 44 |
| Cohérence Web/Mobile | 23 / 23 |
| Scan secrets | VIERGE |

**Si un chiffre diffère, ne pas valider la réception.** Relever la sortie complète et la transmettre.

---

## 5. Test manuel hors connexion

Ce test se fait à la main, en cinq minutes. Il vérifie ce qu'aucun test automatique ne remplace : le comportement perçu par l'utilisateur.

1. Ouvrir l'application, attendre que « Synchroniser maintenant » soit actif.
2. **Couper le réseau** (mode avion, ou débrancher le câble).
3. Vérifier que le bandeau devient brun « Hors connexion — les saisies restent sur cet appareil ».
4. **Recharger la page** (F5). L'application doit se recharger **normalement**. C'est le Service Worker qui la sert.
5. Créer une fiche : nom `Test hors-ligne`, culture `mil`. Valider.
6. Vérifier : compteur « En attente » à 1.
7. **Fermer complètement le navigateur**, puis le rouvrir.
8. Retourner sur l'application : la fiche est toujours là, toujours en attente.
9. **Rétablir le réseau.**
10. Attendre (30 s) ou appuyer sur « Synchroniser maintenant ».
11. Vérifier : « En attente » à 0, « Synchronisées » à 1, date de dernière synchronisation affichée.
12. Contrôler en base :
    ```sql
    select name, version, created_at from public.agricultural_records
     where name = 'Test hors-ligne';
    ```
    Une seule ligne, version 1.

**Si l'étape 4 échoue**, le Service Worker n'est pas actif : vérifier que l'application a bien été servie en HTTPS ou sur `localhost` (les Service Workers ne s'enregistrent pas sur une origine non sécurisée).

---

## 6. Installation sur mobile

### Prérequis

- Compte Expo (gratuit) ou chaîne de build React Native
- Un appareil Android (ou un émulateur)

### Procédure

```bash
cd apps/mobile
npx expo install expo-sqlite
# puis brancher expo-sqlite derrière createSqliteStore (voir docs/ARCHITECTURE.md §9)
npx expo start
```

Scanner le QR code avec Expo Go, ou construire un APK :

```bash
npx expo build:android
```

> **Attention** : l'adaptation à `expo-sqlite` n'a pas été testée sur appareil physique. Voir README §8.2. Prévoir une recette sur au moins un téléphone avant tout déploiement terrain.

---

## 7. En cas de problème

| Symptôme | Cause probable | Que faire |
|---|---|---|
| `SUPABASE_JWT_SECRET absent` | Variable non définie | Définir la variable avant de démarrer le backend |
| `PROFILE_REQUIRED` | Utilisateur sans profil | Créer la ligne dans `public.profiles` |
| Page blanche | Build absent ou obsolète | `cd apps/web && npm run build` |
| Application indisponible hors connexion | Service Worker non enregistré (origine non sécurisée) | Servir en HTTPS ou sur localhost |
| `SCIENTIFIC_IMMUTABLE` | Tentative de modification d'une mesure | Comportement normal : passer par une révision |
| Port déjà utilisé | Instance précédente non arrêtée | `bash tools/bench-down.sh` puis relancer |

---

## 8. Contrôle final avant de quitter le site

- [ ] `sha256sum -c MANIFEST-OFFLINE.sha256` : toutes les lignes OK
- [ ] `bash tools/run-all-tests.sh` : « TOUT EST VERT »
- [ ] Test manuel hors connexion : les 12 étapes passées
- [ ] Les identifiants Supabase sont configurés côté serveur uniquement
- [ ] Aucun secret dans le code servi au navigateur
- [ ] La personne en charge de l'exploitation sait où trouver `docs/EXPLOITATION.md`
