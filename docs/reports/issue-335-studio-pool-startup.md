# Issue #335: SQLite connection retention during Studio startup

Validation date: 2026-12-08. The reproduction used the versioned CardDemo corpus copied to a temporary workspace, a fresh SQLite database, the real Studio browser app and the API with Hikari pool size 1. Hikari leak detection was enabled at 2 seconds only for the diagnostic run.

The API log showed a connection retained by `WorkbenchAiService.summary` after `ProjectService.getProject` while Source Explorer computed the source context. This was caused by Spring JPA `open-in-view`, which kept a request-scoped persistence context open after the repository call. A second trace showed `WorkbenchArchitectureCanvasService.read` invoking `ArchitecturePreviewService.preview` inside read transactions while the preview generated architecture from the COBOL workspace. These CPU/filesystem operations do not need to hold the SQLite connection.

The fix disables `spring.jpa.open-in-view` and removes the read transaction boundaries around DomainModel and architecture canvas projection and architecture preview generation. Repository calls still execute their own transactions. Write transactions and the one-connection SQLite pool from #332 are unchanged.

| Run | Studio startup | Context and Analysis inventory | Hikari leak warning | HTTP 500 |
| --- | --- | --- | --- | --- |
| #333 baseline | Analysis stayed `Analyzing...` before job creation; Source Explorer and Canvas Versions failed | Timed out after 30 s | Connection acquisition timed out | 2 observed |
| `open-in-view=false` only | Studio loaded | Context and Analysis returned at about 11 s | Yes, inside architecture canvas/preview | 0 in this run |
| Final change | Studio loaded, Analyze enabled | Context and Analysis returned at about 2.2 s | None | 0 |

The final browser run returned 11 HTTP 200 API responses and no HTTP 500. Source Explorer completed at 1.67 s, context and Analysis inventory at 2.21 s. The AI context endpoint still took 18.66 s; it no longer monopolized the SQLite connection. The optional `/api/v1/capabilities` probe failed independently and was not involved in the connection timeout.

`WorkbenchSingleConnectionPoolReleaseTest` checks that a concurrent context request succeeds while Source Explorer continues filesystem work with a one-connection pool. It also asserts that COBOL architecture generation runs without an active database transaction. Existing Architecture Preview, Canvas and DomainModel tests pass with the narrower transaction scopes.

This resolves the connection starvation seen in #335. Full Domain rendering at 12,612 nodes remains tracked in #336, so #333 stays open.
