# Governed relation proposals during COBOL analysis

The analyze job seeds the deterministic Domain Model first. Relation suggestions are an optional, cache-only follow-up. The feature is disabled unless all of these are configured:

```properties
renovatio.relation-suggestions.enabled-projects=<comma-separated project UUIDs>
renovatio.relation-suggestions.prompt-id=cobol.domain.entities.v1
renovatio.relation-suggestions.provider=<cache identity provider>
renovatio.relation-suggestions.model=<cache identity model>
renovatio.relation-suggestions.model-revision=<display revision>
renovatio.relation-suggestions.repository=<Git repository with promoted cache authority>
```

The producer snapshots source and copybook hashes before semantic projection, then builds one prompt input for each unresolved directed pair. It takes FD/file facts, declared keys, record fields and MOVE flows from semantic IR; it never guesses a pair from names alone. It excludes pairs already present in the deterministic Domain Model. Each candidate carries parser-owned source spans, including copybook dependencies, and a fingerprint of the files in those spans. The analyzed program's recorded SHA-256 and every referenced file's snapshot hash must still match the workspace before cache lookup. Queueing checks the fingerprint again.

Only an envelope found through the committed cache index and verified promotion manifest can reach `adaptCommitted`. The producer never constructs or invokes an LLM provider. A cache miss, invalid output, stale source or concurrent Domain revision leaves the Domain Model untouched and records a diagnostic in the analyze job result under `relationSuggestions`. Studio shows those diagnostics on the Analysis surface and links to Domain review when proposals were queued. The default disabled path returns the same deterministic model and generated artifacts as before.

For browser-uploaded temporary workspaces, queueing succeeds only if the persistent project workspace has the same referenced relative paths and file hashes. Otherwise the source fingerprint check fails closed.

MOVE field flows are projected only for enabled, fully configured suggestion runs. The ordinary semantic projection and deterministic Domain Model remain unchanged when suggestions are disabled.
