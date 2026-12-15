from pathlib import Path
import json, shutil, sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tests'))
from common import *
with connect('AGRIKONNECT_DB_01','postgres') as c, c.cursor() as cur:
    cur.execute('TRUNCATE core_audit_event.audit_context, core_audit_event.audit_integrity_check, core_audit_event.audit_record, core_audit_event.technical_outbox_event, core_audit_event.technical_audit_chain_state, core_audit_event.technical_idempotency_record, core_audit_event.technical_inbox_receipt RESTART IDENTITY CASCADE')
    c.commit()
root=(SECRETS/'vault-root-token').read_text().strip()
try:
    vault_request('POST','transit/keys/obs01-audit-integrity/config',{'deletion_allowed':True},token=root)
    vault_request('DELETE','transit/keys/obs01-audit-integrity',token=root)
except Exception as e:
    print('reset key:',e)
vault_request('POST','transit/keys/obs01-audit-integrity',{'type':'hmac','key_size':32,'exportable':False},token=root)
for p in [RUNTIME/'res22-run-state.json', SECRETS/'vault-independent-token']:
    if p.exists(): p.unlink()
for name in ['batches','anchor-test-missing','anchor-test-altered']:
    p=EVIDENCE/name
    if p.exists():
        for q in p.rglob('*'):
            try: q.chmod(0o755 if q.is_dir() else 0o644)
            except Exception: pass
        try: p.chmod(0o755)
        except Exception: pass
        shutil.rmtree(p)
for name in ['res22-results.json','independent-verification.log']:
    p=EVIDENCE/name
    if p.exists(): p.unlink()
print('RESET_OK')
