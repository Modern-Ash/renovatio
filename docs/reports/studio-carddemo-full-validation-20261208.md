# Studio with the full CardDemo corpus

Validation date: 2026-12-08. API commit: `86843c93` (`main`, including #332). Studio was served from the build made for PR #330; `renovatio-workbench` has no changes between that build's base (`7474830b`) and the API commit. Chromium was controlled by Playwright without intercepting HTTP.

The versioned corpus at `renovatio-provider-cobol/src/test/resources/corpus/carddemo` was copied to an isolated temporary workspace. The API used a fresh SQLite database and its default one-connection Hikari pool. Studio and API listened on local ports 32124 and 18083. The project was created through `POST /api/projects`.

## Results

| Check | Result |
| --- | --- |
| Source corpus | 44 COBOL files, 62 copybooks, 46 JCL files reported by Analysis |
| Analyze job | `COMPLETED`; 2,172 ms from `started_at` to `completed_at` |
| DomainModel revision 1 | 12,612 nodes and 12,612 relations; stored JSON 9,755,395 bytes |
| DomainModel API | HTTP 200; 10,059,632 bytes in 0.113 s when measured in isolation |
| Studio Analysis | Completed state visible; [capture](studio-carddemo-full-analysis-20261208.png) |
| Studio Domain | Screenshot timed out after 20 s; DER, List and UML clicks each timed out after 20 s |
| Initial Studio load | Source Explorer and Architecture Canvas Versions returned HTTP 500 during parallel startup requests; API reported Hikari connection acquisition timeout after 30 s |

The first cold load left Analysis showing `Analyzing...` before any job had been created. Source Explorer alone later returned HTTP 200 in 0.196 s; Analysis inventory alone returned HTTP 200 in 2.041 s. A second browser run could start Analyze and complete it. After the full model was loaded, Domain stopped responding to Playwright interactions. The script was stopped after the failed Domain checks; Architecture, AI, Changes and Equivalence were **not validated with the full model loaded**. Earlier screenshots of those areas were taken before Analyze and do not count as full-corpus validation.

These are two distinct blockers. [#335](https://github.com/Modern-Ash/renovatio/issues/335) tracks connection-pool exhaustion during cold Studio load. [#336](https://github.com/Modern-Ash/renovatio/issues/336) tracks Domain rendering at full CardDemo scale. Issue #333 remains open until Studio can complete the entire navigation.

## Reproduction

1. Build the API from `main`: `mvn -q -pl renovatio-api -am -DskipTests -Dexec.skip=true package`.
2. Copy `renovatio-provider-cobol/src/test/resources/corpus/carddemo` to a temporary workspace. Configure `renovatio.security.workspace-roots` to that workspace and `spring.datasource.url` to a fresh SQLite file.
3. Start the API with local development access and the Studio origin, then start Studio with `RENOVATIO_BACKEND_URL` pointing at that API.
4. Create a project whose `workspacePath` is the corpus copy. Open the project and Analysis in Chromium; observe the initial parallel requests. Start Analyze, wait for completion, then open Domain and try UML, DER and List.
5. Record API HTTP status/timings, Hikari logs, browser console errors and interaction timeouts. Use `GET /api/projects/{id}/workbench/domain-model` separately to distinguish API transfer from browser rendering.

All project and database data in this run were under `/tmp/renovatio-carddemo-333`; no production data or external services were used.
