#!/usr/bin/env bash
# Descelle le Vault du banc avec la clé locale du banc (jamais affichée).
export VAULT_ADDR=http://127.0.0.1:18200
/tmp/vault operator unseal "$(cat /tmp/agrikonnect-core-mesh-test/secrets/vault-unseal.key)" >/dev/null 2>&1; echo "unseal exit=$?"
curl -s $VAULT_ADDR/v1/sys/seal-status | python3 -c "import sys,json;d=json.load(sys.stdin);print('scellé',d.get('sealed'))"
