# Vault pour CORE-MESH sur Render (render.coremesh.yaml, service coremesh-vault).
# Version identique au banc WSL (Vault v1.15.6) : aucune mise à niveau sans
# nouveau passage au banc.
FROM hashicorp/vault:1.15.6

# Render n'accorde pas la capacité IPC_LOCK : l'entrée officielle ne doit pas
# tenter `setcap` ; `disable_mlock` est posé dans VAULT_LOCAL_CONFIG.
ENV SKIP_SETCAP=true

# Mode serveur explicite (jamais le mode `-dev` par défaut de l'image, qui
# garderait tout en mémoire avec un jeton racine connu). L'entrée officielle
# écrit VAULT_LOCAL_CONFIG dans /vault/config puis lance
# `vault server -config=/vault/config`.
CMD ["server"]
