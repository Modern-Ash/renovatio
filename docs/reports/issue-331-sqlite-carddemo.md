# Issue #331: concurrent SQLite writes during CardDemo analysis

On 2026-12-08, a fresh SQLite database and the full CardDemo workspace were used to reproduce the failure. The workspace contained 44 COBOL files and 62 copybooks. During analysis, eight workers sent 80 context updates to `PUT /api/projects/{id}/workbench/context`.

| Configuration | Successful updates | HTTP 500 | Analysis |
| --- | ---: | ---: | --- |
| Default Hikari pool | 40 | 40 | Completed |
| `maximum-pool-size=1` | 80 | 0 | Completed |

The failing API log reported `SQLITE_BUSY` during `UPDATE projects` and transaction commit. Both analyses produced a domain model with 12,612 nodes and 12,612 relations. The model contains 9,360 value objects and 2,284 external systems; relation kinds include 10,251 `CONTAINS` and 2,359 `USES`. Inspection of the semantic projector shows these relation kinds are emitted per detected type and boundary. Their matching aggregate total is therefore not evidence of duplicated records.

The API now uses a single Hikari connection for its SQLite database. This serializes its own read and write transactions, including background analysis and Studio context updates. It does not coordinate another process opening the same database, and large CardDemo model rendering remains a separate performance concern.

Verification: the isolated single-connection run above exercised real HTTP requests, a fresh database, and the full CardDemo corpus. The existing `WorkbenchContextServiceTest` covers context validation and persistence behavior.
