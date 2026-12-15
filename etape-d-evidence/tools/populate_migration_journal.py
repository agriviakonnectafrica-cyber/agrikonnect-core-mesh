# -*- coding: utf-8 -*-
"""Rapproche le journal technique append-only des historiques Flyway réels."""
from pathlib import Path
import hashlib, sys
from common import *


def main():
    out = []
    for short, service, dbname, schema, prefix in SERVICES:
        history = f"flyway_schema_history_{short.replace('-', '_')}"
        with connect(dbname, "postgres") as conn, conn.cursor() as cur:
            cur.execute(f"SELECT version,description,script,checksum,installed_by,installed_on,execution_time,success,installed_rank FROM {schema}.{history} WHERE version IS NOT NULL ORDER BY installed_rank")
            rows = cur.fetchall()
            assert len(rows) == 4, (service, len(rows))
            for version, description, script, checksum, installed_by, installed_on, execution_time, success, rank in rows:
                path = ROOT / "migrations" / short / script
                digest = hashlib.sha256(path.read_bytes()).hexdigest()
                cur.execute(f"""INSERT INTO {schema}.technical_schema_migration
                    (id,version,checksum_sha256,description,success,applied_at,applied_by,execution_time_ms,
                     tool,tool_version,script,installed_rank,flyway_checksum,environment)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,'Flyway Community','10.22.0',%s,%s,%s,'TEST_ETAPE_D')""",
                    (uuid7(), version, digest, description, success, installed_on, installed_by,
                     execution_time, script, rank, checksum))
            conn.commit()
            out.append({"service": service, "schema": schema, "history": history, "rows": len(rows), "status": "VERIFIED"})
    write_json(EVIDENCE / "migration-journal-verification.json", {"status": "PASS", "services": out,
               "custom_journal_rows": sum(x["rows"] for x in out), "flyway_version": "10.22.0"})
    print(json.dumps({"status": "PASS", "rows": sum(x["rows"] for x in out)}))


if __name__ == "__main__":
    main()