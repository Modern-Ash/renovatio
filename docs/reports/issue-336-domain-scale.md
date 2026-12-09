# Studio Domain at CardDemo scale

Validated on 2026-12-08 against the complete CardDemo workspace: 44 COBOL files, 62 copybooks, 46 JCL files, and a DomainModel with 12,612 nodes and 12,612 relations. The model generated 2,102 diagnostics.

## Change

The UML and DER views now render a bounded projection of at most 80 nodes and 160 relations. Selecting an element focuses its neighborhood; searching finds elements elsewhere in the model. The complete draft remains available for editing and saving. The List view renders 50 entries per section per page, and diagnostics render 50 per page. Both lists retain their full counts. The diagram error fallback uses the paginated List view.

The backend now accepts the `shadow` and `changes` navigation areas when saving workbench context, matching the Studio activity rail.

## Real browser validation

Headless Chrome at 1600 × 900, Studio on port 32128, local API on port 18088, complete CardDemo project. One end-to-end run produced:

| Step | Time |
| --- | ---: |
| Load project | 2.521 s |
| Open Domain | 2.334 s |
| DER | 0.254 s |
| List | 0.215 s |
| UML | 0.362 s |
| List page 2 | 0.240 s |
| Find and select last node | 0.265 s |
| Architecture, AI, Changes, Equivalence | 0.567–0.610 s each |

Every step passed. No browser JavaScript errors or HTTP responses with status 400 or higher were observed. [Screenshot](studio-carddemo-domain-scaled-20261208.png).

These timings are local measurements, not a performance guarantee for other machines or larger models. The diagram intentionally shows a focused subset; the List and search provide access to the full model.
