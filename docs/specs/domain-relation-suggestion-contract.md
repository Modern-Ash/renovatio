# Review-only COBOL relation suggestion contract

Issues: #315 and #316. The first consumer is the future versioned Domain Model decision path (#317).

## Inputs and trust boundary

`DomainRelationSuggestionAdapter` accepts a prepared `cobol.domain.entities.v1` request, a model response, and `DomainRelationEvidence` built by the deterministic extractor. The evidence supplies a source SHA-256, a relative source path and line range for every input FD and MOVE, plus the existing Domain node ID for each FD. For persisted review proposals, the source SHA-256 is the hash of sorted `relativePath:sha256(fileBytes)\n` entries over distinct referenced files, checked again by the API at queue and decision time. The model does not supply any of those coordinates or node IDs.

The production entry point `adaptCommitted` accepts only a valid-hash, committed, model-success cache envelope whose request identity and schema hash match the prepared request. Candidate evaluation can call `adapt` directly; both paths validate the catalog JSON schema and the grounded relation rules.

## Acceptance rules

- Every output entity maps to one supplied FD; all its fields belong to that FD.
- `evidenceField` is a field of exactly one source FD and cannot be a target-only key. The destination record key must also belong to exactly one FD; an unqualified MOVE cannot disambiguate two files declaring the same key name.
- A directed chain of supplied MOVE facts must lead from that field to the destination FD's declared record key. The chosen shortest chain supplies source locations for review.
- Same-node, reverse-without-flow, duplicate directed-pair, invented field, missing coordinate and malformed-schema cases cannot produce an accepted candidate. The batch is rejected if any relation fails validation.
- A pair already present in the deterministic Domain Model is omitted to avoid duplicate work.

The returned `Proposal` is **not** a `DomainRelation` and cannot mutate the model. It carries a stable ID, mapped node IDs, evidence field, rationale, source spans, source hash, prompt/schema identity, model name and model revision. The caller must compare the source hash with the current source before offering an acceptance action. #317 will add that decision and revision check; #318 will render the spans as navigation links.

This adapter deliberately does not choose or enable an LLM. Timeout or fallback envelopes cannot create proposals. The existing deterministic foreign-key inference remains the baseline.
