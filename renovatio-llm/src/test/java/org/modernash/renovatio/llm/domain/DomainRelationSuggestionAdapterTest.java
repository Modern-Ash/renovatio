package org.modernash.renovatio.llm.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.modernash.renovatio.llm.cache.CacheEnvelope;
import org.modernash.renovatio.llm.cache.CacheKey;
import org.modernash.renovatio.llm.cache.ResultDisposition;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence.FileFact;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence.MoveFact;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence.SourceSpan;
import org.modernash.renovatio.llm.prompt.OutputValidationException;
import org.modernash.renovatio.llm.prompt.PreparedEnrichment;
import org.modernash.renovatio.llm.prompt.PromptCatalogLoader;
import org.modernash.renovatio.llm.prompt.PromptRuntime;

import java.util.List;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class DomainRelationSuggestionAdapterTest {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String SOURCE_HASH = "a".repeat(64);
    private final PromptRuntime runtime = new PromptRuntime(new PromptCatalogLoader().loadDefault());
    private final DomainRelationSuggestionAdapter adapter = new DomainRelationSuggestionAdapter(runtime);

    @Test
    void cardDemoMoveChainProducesReviewOnlyDirectedProposalWithExactSpans() throws Exception {
        var proposals = adapter.adapt(prepared(), output("CARD-XREF", "ACCOUNT", "XREF-ACCT-ID"),
                evidence(), "dd011942ce8d", Set.of());
        assertEquals(1, proposals.size());
        var proposal = proposals.get(0);
        assertTrue(proposal.id().startsWith("suggestion:relation:"));
        assertEquals("xref-node", proposal.fromNodeId());
        assertEquals("account-node", proposal.toNodeId());
        assertEquals("XREF-ACCT-ID", proposal.evidenceField());
        assertEquals(List.of("src/CBTRN01C.cbl:40", "src/CBTRN01C.cbl:52",
                        "src/CBTRN01C.cbl:175", "src/CBTRN01C.cbl:242"),
                proposal.sourceSpans().stream().map(SourceSpan::sourceRef).toList());
        assertEquals(SOURCE_HASH, proposal.sourceHash());
        assertEquals("dd011942ce8d", proposal.modelRevision());
        assertEquals(proposal.id(), adapter.adapt(prepared(), output("CARD-XREF", "ACCOUNT", "XREF-ACCT-ID"),
                evidence(), "dd011942ce8d", Set.of()).get(0).id());
    }

    @Test
    void reverseRelationAndWrongEvidenceAreRejected() throws Exception {
        assertThrows(OutputValidationException.class, () -> adapter.adapt(prepared(),
                output("ACCOUNT", "CARD-XREF", "ACCT-ID"), evidence(), "revision", Set.of()));
        assertThrows(OutputValidationException.class, () -> adapter.adapt(prepared(),
                output("CARD-XREF", "ACCOUNT", "FD-ACCT-ID"), evidence(), "revision", Set.of()));
    }

    @Test
    void inventedRelationAndMissingCoordinatesRejectEntireBatch() throws Exception {
        JsonNode invented = JSON.readTree(output("CARD-XREF", "ACCOUNT", "XREF-ACCT-ID").toString()
                .replace("XREF-ACCT-ID\",\"cardinality", "UNKNOWN\",\"cardinality"));
        assertThrows(OutputValidationException.class, () -> adapter.adapt(prepared(), invented,
                evidence(), "revision", Set.of()));
        var incomplete = new DomainRelationEvidence(SOURCE_HASH, evidence().files(),
                evidence().moves().subList(0, 1));
        assertThrows(OutputValidationException.class, () -> adapter.adapt(prepared(),
                output("CARD-XREF", "ACCOUNT", "XREF-ACCT-ID"), incomplete, "revision", Set.of()));
        var mixed = ((com.fasterxml.jackson.databind.node.ObjectNode) output("CARD-XREF", "ACCOUNT", "XREF-ACCT-ID"));
        mixed.withArray("relations").add(output("ACCOUNT", "CARD-XREF", "ACCT-ID").path("relations").get(0));
        assertThrows(OutputValidationException.class, () -> adapter.adapt(prepared(), mixed,
                evidence(), "revision", Set.of()));
    }

    @Test
    void duplicateDirectedPairDoesNotCreateAnotherSuggestion() throws Exception {
        assertTrue(adapter.adapt(prepared(), output("CARD-XREF", "ACCOUNT", "XREF-ACCT-ID"),
                evidence(), "revision", Set.of("xref-node->account-node")).isEmpty());
    }

    @Test
    void duplicateModelOutputPairRejectsWholeBatch() throws Exception {
        var duplicated = (com.fasterxml.jackson.databind.node.ObjectNode) output("CARD-XREF", "ACCOUNT", "XREF-ACCT-ID");
        duplicated.withArray("relations").add(duplicated.withArray("relations").get(0).deepCopy());
        assertThrows(OutputValidationException.class, () -> adapter.adapt(prepared(), duplicated,
                evidence(), "revision", Set.of()));
    }

    @Test
    void sharedDestinationKeyCannotIdentifyOneTargetFile() throws Exception {
        var input = (com.fasterxml.jackson.databind.node.ObjectNode) prepared().request().input().deepCopy();
        input.withArray("facts").add(JSON.readTree("""
                {"fd":"OTHER-ACCOUNT-FILE","assignTo":"OTHERACCT","recordKey":"FD-ACCT-ID","fields":["FD-ACCT-ID"]}
                """));
        PreparedEnrichment ambiguous = runtime.prepare(DomainRelationSuggestionAdapter.PROMPT_ID,
                input, "ollama", "xmainframe-7b:q4_k_m");
        var coordinates = new DomainRelationEvidence(SOURCE_HASH,
                List.of(evidence().files().get(0), evidence().files().get(1),
                        new FileFact(4, "OTHER-ACCOUNT-FILE", "other-node", new SourceSpan("src/CBTRN01C.cbl", 60, 62))),
                evidence().moves());
        assertThrows(OutputValidationException.class, () -> adapter.adapt(ambiguous,
                output("CARD-XREF", "ACCOUNT", "XREF-ACCT-ID"), coordinates, "revision", Set.of()));
    }

    @Test
    void malformedSchemaCannotProduceProposal() throws Exception {
        assertThrows(OutputValidationException.class, () -> adapter.adapt(prepared(), JSON.readTree("{\"relations\":[]}"),
                evidence(), "revision", Set.of()));
    }

    @Test
    void productionPathRequiresCommittedModelSuccessWithMatchingIdentity() throws Exception {
        PreparedEnrichment prepared = prepared();
        JsonNode output = output("CARD-XREF", "ACCOUNT", "XREF-ACCT-ID");
        CacheEnvelope pending = CacheEnvelope.pending(CacheKey.derive(prepared.identity()),
                ResultDisposition.MODEL_SUCCESS, prepared.identity(), "b".repeat(64),
                CacheKey.sha256(output.toString()), null, output, "run-1", "repo://candidate");
        assertThrows(OutputValidationException.class, () -> adapter.adaptCommitted(prepared, pending,
                evidence(), "revision", Set.of()));
        assertEquals(1, adapter.adaptCommitted(prepared, pending.promote(), evidence(),
                "revision", Set.of()).size());
        CacheEnvelope fallback = CacheEnvelope.pending(CacheKey.derive(prepared.identity()),
                ResultDisposition.DETERMINISTIC_FALLBACK, prepared.identity(), "b".repeat(64),
                CacheKey.sha256(output.toString()), "PROVIDER_TIMEOUT", output, "run-1", "repo://candidate");
        assertThrows(OutputValidationException.class, () -> adapter.adaptCommitted(prepared, fallback.promote(),
                evidence(), "revision", Set.of()));
    }

    private PreparedEnrichment prepared() throws Exception {
        return runtime.prepare(DomainRelationSuggestionAdapter.PROMPT_ID, JSON.readTree("""
                {"facts":[
                  {"fd":"XREF-FILE","assignTo":"XREFFILE","recordKey":"FD-XREF-CARD-NUM","fields":["FD-XREF-CARD-NUM","XREF-ACCT-ID"]},
                  {"fd":"ACCOUNT-FILE","assignTo":"ACCTFILE","recordKey":"FD-ACCT-ID","fields":["FD-ACCT-ID","ACCT-ID"]},
                  {"move":{"source":"XREF-ACCT-ID","target":"ACCT-ID"}},
                  {"move":{"source":"ACCT-ID","target":"FD-ACCT-ID"}}
                ]}
                """), "ollama", "xmainframe-7b:q4_k_m");
    }

    private DomainRelationEvidence evidence() {
        return new DomainRelationEvidence(SOURCE_HASH,
                List.of(new FileFact(0, "XREF-FILE", "xref-node", new SourceSpan("src/CBTRN01C.cbl", 40, 43)),
                        new FileFact(1, "ACCOUNT-FILE", "account-node", new SourceSpan("src/CBTRN01C.cbl", 52, 55))),
                List.of(new MoveFact(2, "XREF-ACCT-ID", "ACCT-ID", new SourceSpan("src/CBTRN01C.cbl", 175, 175)),
                        new MoveFact(3, "ACCT-ID", "FD-ACCT-ID", new SourceSpan("src/CBTRN01C.cbl", 242, 242))));
    }

    private JsonNode output(String from, String to, String field) throws Exception {
        return JSON.readTree("""
                {"entities":[
                  {"name":"CARD-XREF","sourceFacts":["XREF-FILE"],"fields":["FD-XREF-CARD-NUM","XREF-ACCT-ID"]},
                  {"name":"ACCOUNT","sourceFacts":["ACCOUNT-FILE"],"fields":["FD-ACCT-ID","ACCT-ID"]}
                ],"relations":[{"fromEntity":"%s","toEntity":"%s","evidenceField":"%s",
                "cardinality":"MANY_TO_ONE","confidence":0.9,"rationale":"Account lookup through two MOVE statements."}]}
                """.formatted(from, to, field));
    }
}
