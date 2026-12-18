#!/usr/bin/env bash
# =============================================================================
# Descellement MANUEL de Vault (pilote Render, palier 2), par le fondateur.
#
# En offre gratuite, Vault se re-scelle à chaque mise en veille ou redémarrage :
# ce script demande les clés de descellement une par une, en SAISIE MASQUÉE
# (rien ne s'affiche, rien n'est écrit sur disque ni dans l'historique), et
# n'affiche que la progression (ex. 1/2) puis l'état final.
#
# Usage (WSL ou tout terminal bash avec curl et python3) :
#   bash deploy/render/vault/desceller.sh [adresse de Vault]
# Adresse par défaut : https://coremesh-vault.onrender.com
# =============================================================================
set -uo pipefail
A="${1:-https://coremesh-vault.onrender.com}"

# Lecture de l'état (réveille aussi l'instance gratuite si elle dort).
etat() {
  curl -s --max-time 120 "$A/v1/sys/seal-status" | python3 -c '
import json, sys
d = json.load(sys.stdin)
print("scelle" if d["sealed"] else "descelle", d["progress"], d["t"])'
}

lecture="$(etat)" || { echo "Vault injoignable à $A"; exit 2; }
read -r statut progression seuil <<<"$lecture"
[ "$statut" = "descelle" ] && { echo "Vault est déjà descellé."; exit 0; }
echo "Vault scellé : $seuil clé(s) nécessaire(s)."

# Empreintes (SHA-256) des clés déjà saisies dans cette session : refus local d'un doublon.
deja=""
while [ "$statut" = "scelle" ]; do
  # Saisie masquée : la clé n'apparaît ni à l'écran ni dans l'historique du terminal.
  read -r -s -p "Clé de descellement ($((progression + 1))/$seuil) : " cle; echo
  [ -n "$cle" ] || { echo "Clé vide : arrêt."; exit 1; }
  # Espaces ou retours parasites du copier-coller retirés.
  cle="$(printf '%s' "$cle" | tr -d '[:space:]')"
  empreinte="$(printf '%s' "$cle" | sha256sum | cut -c1-16)"
  case " $deja " in *" $empreinte "*) echo "Cette clé a déjà été saisie : donnez une AUTRE clé du même jeu."; unset cle; continue ;; esac
  deja="$deja $empreinte"
  # La clé passe par l'entrée standard de python (jamais en argument de commande visible).
  reponse="$(printf '%s' "$cle" | python3 -c 'import json, sys; print(json.dumps({"key": sys.stdin.read().strip()}))' \
    | curl -s --max-time 60 -X PUT -H 'Content-Type: application/json' --data-binary @- "$A/v1/sys/unseal")"
  unset cle
  lecture="$(printf '%s' "$reponse" | python3 -c '
import json, sys
d = json.load(sys.stdin)
if "errors" in d: print("erreur 0 0 " + " | ".join(d["errors"])[:200]); sys.exit()
print("scelle" if d["sealed"] else "descelle", d["progress"], d["t"])')"
  read -r statut progression seuil message <<<"$lecture"
  if [ "$statut" = "erreur" ]; then
    echo "Clé refusée par Vault : ${message:-raison non précisée}."
    echo "Vérifiez que les clés viennent toutes du fichier ACTUEL (vault-init.json), sans en mélanger d'anciennes."
    # Remise à zéro de la tentative en cours, pour repartir proprement.
    curl -s --max-time 60 -X PUT -H 'Content-Type: application/json' -d '{"reset":true}' "$A/v1/sys/unseal" >/dev/null
    exit 1
  fi
  [ "$statut" = "scelle" ] && echo "Clé acceptée : progression $progression/$seuil."
done
echo "Vault est DESCELLÉ."
