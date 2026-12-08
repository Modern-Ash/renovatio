# Issue #319 — relation suggestion flow verification

Date: 2026-12-08. Branch: `feature/relation-suggestion-e2e`.

## Execution

- Java: `mvn -q -pl renovatio-api -am -Dexec.skip=true -Dtest=CardDemoRelationReviewFlowTest,DomainRelationSuggestionProducerTest,WorkbenchDomainModelApiTest -Dsurefire.failIfNoSpecifiedTests=false test` — 13 tests passed, zero failures or errors.
- Studio: `RENOVATIO_E2E_BASE_URL=http://127.0.0.1:32123/ PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/google-chrome ./node_modules/.bin/playwright test e2e/relation-suggestion-review.spec.mjs --workers=1` — 6 tests passed, zero failures. Studio was built from this branch with `npm run build` and served locally on port 32123.

## Evidence and boundaries

| Scenario | Evidence |
| --- | --- |
| COBOL analysis to review queue | `CardDemoRelationReviewFlowTest` parses representative `CBTRN01C.cbl` with FD and MOVE, projects semantic flow, extracts source coordinates, adapts a promoted cache envelope, queues a proposal, then accepts it over HTTP. The relation remains absent until acceptance and the decision survives a fresh GET. |
| Correct, inverse, duplicate, absent evidence | Real adapter tests in `DomainRelationSuggestionAdapterTest` cover direction, duplicate pairs and incomplete coordinates. Producer tests cover cache miss, deterministic timeout fallback, unpromoted output, invalid field, truncated schema and unavailable lookup. No invalid proposal is queued. |
| Human decisions and conflicts | `WorkbenchDomainModelApiTest` exercises accept, correction and reject through HTTP with 403 and 409 checks; a fresh GET persists each decision. Rejection keeps the deterministic Domain Model canonical hash. |
| Studio review | Six Playwright scenarios exercise Analysis → Domain, COBOL line navigation, UML and DER badges, accept/correct/reject, reload persistence, AI history, 403/409 and untrusted HTML rendered as text. |

The browser tests use deterministic HTTP fixtures rather than an external model or live promoted-cache repository. The Java integration uses a promoted envelope supplied by an in-memory lookup and real parser, producer, persistence and API components. Artifact byte equality is inferred from the unchanged Domain Model and source when suggestions are disabled, rejected or fail; this suite does not regenerate and compare target files byte for byte.
