# -*- coding: utf-8 -*-
"""Vérification indépendante d'une copie d'ancre — second opérateur technique."""
from pathlib import Path
import json, sys
from common import *


def main():
    target = Path(sys.argv[1])
    required = ["batch-manifest.json", "batch-manifest.jcs", "record-index.jsonl", "anchor-envelope.json",
                "anchor-envelope.jcs", "anchor.hmac", "SHA256SUMS", "verification-report.json"]
    for name in required:
        assert (target / name).is_file(), f"Fichier manquant : {name}"
    sums = {}
    for line in (target / "SHA256SUMS").read_text().splitlines():
        h, name = line.split("  ", 1)
        sums[name] = h
    for name, expected in sums.items():
        assert sha256_file(target / name) == expected, f"Empreinte invalide : {name}"
    env = json.loads((target / "anchor-envelope.json").read_text())
    manifest = json.loads((target / "batch-manifest.json").read_text())
    env_c = (target / "anchor-envelope.jcs").read_bytes()
    man_c = (target / "batch-manifest.jcs").read_bytes()
    assert jcs_bytes(env) == env_c
    assert jcs_bytes(manifest) == man_c
    anchor_hmac = (target / "anchor.hmac").read_text().strip()
    assert vault_verify(env_c, f"v{env['keyVersion']}:{anchor_hmac}", independent=True)
    assert vault_verify(man_c, f"v{env['keyVersion']}:{env['batchRootHmac']}", independent=True)
    assert sha256_bytes(man_c) == env["manifestSha256"]
    index = (target / "record-index.jsonl").read_bytes()
    assert sha256_bytes(index) == env["recordIndexSha256"]
    rows = [json.loads(x) for x in index.decode().splitlines() if x.strip()]
    assert len(rows) == manifest["recordCountTotal"]
    for chain in manifest["chains"]:
        selected = [r for r in rows if r["chainPartition"] == chain["partition"]]
        assert len(selected) == chain["recordCount"]
        assert sha256_bytes(jcs_bytes(selected)) == chain["recordIndexSha256"]
        if selected:
            assert selected[0]["sequence"] == chain["fromSequence"]
            assert selected[-1]["sequence"] == chain["toSequence"]
            assert selected[-1]["integrityHash"] == chain["lastHmac"]
    result = {"status": "PASS", "operator": "independent-verifier-B", "anchorId": env["anchorId"],
              "batchId": env["batchId"], "records": len(rows), "sha256_entries": len(sums),
              "verified_at": iso6(now_utc()), "independent_process": True, "independent_vault_token": True}
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()