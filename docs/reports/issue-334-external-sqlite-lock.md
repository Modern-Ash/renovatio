# External SQLite lock recovery in Studio

Validated on 2026-12-08 with a copy of the CardDemo SQLite database under `/tmp`. No user database was modified.

## Reproduction

Start the API against the temporary database with `renovatio.workbench.dev-no-auth-enabled=true`. In a separate process, hold an exclusive transaction:

```sh
python3 -c 'import sqlite3,time; c=sqlite3.connect("/tmp/renovatio-sqlite-lock-334.db", timeout=0); c.execute("BEGIN EXCLUSIVE"); time.sleep(15); c.rollback()'
```

While the transaction is open, request a project workbench context or Analysis endpoint. Before the change, the API returned HTTP 500 with a generic `Internal Server Error`; the server log showed SQLite error code 5, `SQLITE_BUSY`. With the change, the same request returns HTTP 503, `Retry-After: 2`, and `{"code":"SQLITE_BUSY","message":"The project database is temporarily busy. Retry after the other process releases it."}`. The message contains no database or workspace path. After releasing the lock, the same endpoint returned HTTP 200 without restarting the API.

Studio shows the temporary lock separately from a failed scan root or unavailable API. Project startup offers **Retry loading projects**. Analysis offers **Retry loading analysis** and holds Analyze disabled until the lock clears. Retrying reads the existing Analyze jobs before enabling a new one. If a job is already pending or running, Studio resumes polling it and does not create another.

## Verification

- `SQLiteBusyRecoveryApiTest`: real SQLite file, independent JDBC connection holding `BEGIN EXCLUSIVE`, HTTP 503 and subsequent HTTP 200.
- `WorkbenchProjectsApiTest`: project-scoped job listing used during recovery.
- `sqlite-lock-recovery.spec.mjs`: browser checks for Analysis recovery, a previously accepted job, and project startup recovery.
- Manual two-process run: HTTP 500 before, HTTP 503 with stable code during lock after the change, then HTTP 200 after release.

The automatic browser tests use controlled API responses; the independent JDBC and manual two-process runs verify the actual SQLite behavior. A non-SQLite database failure remains a generic HTTP 500 `DATABASE_ERROR` response.
