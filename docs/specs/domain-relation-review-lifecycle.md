# Versioned relation suggestion review

Issue #317. This extends the Domain Model service without enabling an LLM or adding a browser endpoint for arbitrary proposal creation.

The internal `queueRelationProposal` method accepts the validated `DomainRelationSuggestionAdapter.Proposal`, an existing project and the expected Domain Model revision. It checks the proposal's source hash against a fingerprint of the current files before storing anything. The fingerprint is SHA-256 of sorted `relativePath:sha256(fileBytes)\n` entries for the distinct source paths. The producer in #323 must use this exact algorithm when preparing evidence. Queueing does not create a `DomainRelation` or a model revision. The API view exposes `relationSuggestions`, including proposed cardinality, alongside the existing node/invariant `suggestions` list.

The existing `POST /domain-model/suggestions/{suggestionId}` endpoint accepts relation IDs beginning with `suggestion:relation:`. Its existing role check applies. `accepted` creates a directed `ASSOCIATES_WITH` relation, `edited` accepts a human-selected kind/cardinality while preserving the evidenced endpoints and stable ID, and `rejected` records the decision without changing the model. Accept/edit recheck the source fingerprint and current node IDs and use `expectedRevision`; a stale or duplicate relation cannot be applied. Decisions remain in the existing audit table and are idempotent for the same action.

The UI integration in #318 will render `relationSuggestions`, navigate to the source spans and submit the existing decision action. The producer integration in #323 will call `queueRelationProposal` only after `adaptCommitted` has accepted a promoted model response. No inference occurs when the provider is disabled or unavailable.
