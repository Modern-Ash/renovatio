package org.modernash.renovatio.api.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.modernash.renovatio.llm.cache.CacheEnvelope;
import org.modernash.renovatio.llm.cache.CacheKey;
import org.modernash.renovatio.llm.cache.ResultDisposition;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence.FileFact;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence.MoveFact;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence.SourceSpan;
import org.modernash.renovatio.llm.prompt.PreparedEnrichment;
import org.modernash.renovatio.llm.prompt.PromptCatalogLoader;
import org.modernash.renovatio.llm.prompt.PromptRuntime;

import java.util.HashSet;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Optional;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class DomainRelationSuggestionProducerTest {
    @TempDir Path workspace;
    private final ObjectMapper json = new ObjectMapper();
    private final PromptRuntime runtime = new PromptRuntime(new PromptCatalogLoader().loadDefault());
    private final WorkbenchDomainModelService domain = mock(WorkbenchDomainModelService.class);
    private final DomainRelationSuggestionProducer producer = new DomainRelationSuggestionProducer(
            domain, json, "project", "cobol.domain.entities.v1", "ollama", "model", "revision", ".");

    @Test
    void disabledProjectAndPromptDoNotInspectOrMutateDomain() {
        var disabled = new DomainRelationSuggestionProducer(domain, json, "", "cobol.domain.entities.v1",
                "ollama", "model", "revision", ".");
        assertThat(disabled.produce("project", null, List.of()).queued()).isZero();
        var otherPrompt = new DomainRelationSuggestionProducer(domain, json, "project", "",
                "ollama", "model", "revision", ".");
        assertThat(otherPrompt.produce("project", null, List.of()).diagnostics())
                .containsExactly("RELATION_PROMPT_NOT_ENABLED");
        verifyNoInteractions(domain);
    }

    @Test
    void sourceModifiedAfterSnapshotIsRejectedBeforeCacheLookup() throws Exception {
        Files.writeString(workspace.resolve("PROGRAM.cbl"), "MOVE XREF-ACCT-ID TO ACCT-ID.\n");
        var snapshot = producer.snapshotSources("project", workspace);
        assertThat(producer.sourcesMatch(workspace, List.of(candidate()), snapshot)).isTrue();
        Files.writeString(workspace.resolve("PROGRAM.cbl"), "MOVE OTHER TO ACCT-ID.\n");
        assertThat(producer.sourcesMatch(workspace, List.of(candidate()), snapshot)).isFalse();
    }

    @Test
    void queuesOnlyCommittedValidDirectedOutput() throws Exception {
        var candidate = candidate();
        var output = validOutput();
        var result = producer.processCandidates("project", 3, List.of(candidate), runtime,
                prepared -> Optional.of(envelope(prepared, output, ResultDisposition.MODEL_SUCCESS, true)),
                new HashSet<>());
        assertThat(result.queued()).isEqualTo(1);
        assertThat(result.diagnostics()).isEmpty();
        verify(domain).queueRelationProposal(eq("project"), eq(3L), any());
    }

    @Test
    void missesFallbacksAndReversedOutputNeverQueue() throws Exception {
        var candidate = candidate();
        var prepared = runtime.prepare("cobol.domain.entities.v1", candidate.input(), "ollama", "model");
        var valid = validOutput();
        var reversed = reversedOutput();
        assertThat(producer.processCandidates("project", 3, List.of(candidate), runtime,
                ignored -> Optional.empty(), new HashSet<>()).diagnostics()).containsExactly("RELATION_CACHE_MISS:xref->account");
        assertThat(producer.processCandidates("project", 3, List.of(candidate), runtime,
                ignored -> Optional.of(envelope(prepared, valid, ResultDisposition.DETERMINISTIC_FALLBACK, true)),
                new HashSet<>()).queued()).isZero();
        assertThat(producer.processCandidates("project", 3, List.of(candidate), runtime,
                ignored -> Optional.of(envelope(prepared, reversed, ResultDisposition.MODEL_SUCCESS, true)),
                new HashSet<>()).queued()).isZero();
        assertThat(producer.processCandidates("project", 3, List.of(candidate), runtime,
                ignored -> Optional.of(envelope(prepared, valid, ResultDisposition.MODEL_SUCCESS, false)),
                new HashSet<>()).queued()).isZero();
        verify(domain, never()).queueRelationProposal(any(), eq(3L), any());
    }

    @Test
    void duplicatePairAndConcurrentRevisionNeverQueue() throws Exception {
        var candidate = candidate();
        var prepared = runtime.prepare("cobol.domain.entities.v1", candidate.input(), "ollama", "model");
        var envelope = envelope(prepared, validOutput(), ResultDisposition.MODEL_SUCCESS, true);
        assertThat(producer.processCandidates("project", 3, List.of(candidate), runtime,
                ignored -> Optional.of(envelope), new HashSet<>(Set.of("xref->account"))).queued()).isZero();
        when(domain.queueRelationProposal(eq("project"), eq(3L), any()))
                .thenThrow(new WorkbenchDomainModelService.RevisionConflictException(4));
        var conflicted = producer.processCandidates("project", 3, List.of(candidate), runtime,
                ignored -> Optional.of(envelope), new HashSet<>());
        assertThat(conflicted.queued()).isZero();
        assertThat(conflicted.diagnostics()).anyMatch(value -> value.contains("RevisionConflictException"));
    }

    @Test
    void truncatedMaliciousAndUnavailableCacheResultsRemainDiagnosticsOnly() throws Exception {
        var candidate = candidate();
        var prepared = runtime.prepare("cobol.domain.entities.v1", candidate.input(), "ollama", "model");
        var truncated = json.readTree("{\"entities\":[]}");
        var malicious = json.readTree(validOutput().toString().replace("XREF-ACCT-ID\",\"cardinality",
                "UNVERIFIED-FIELD\",\"cardinality"));
        for (JsonNode output : List.of(truncated, malicious)) {
            var result = producer.processCandidates("project", 3, List.of(candidate), runtime,
                    ignored -> Optional.of(envelope(prepared, output, ResultDisposition.MODEL_SUCCESS, true)),
                    new HashSet<>());
            assertThat(result.queued()).isZero();
            assertThat(result.diagnostics()).anyMatch(value -> value.startsWith("RELATION_PROPOSAL_REJECTED:"));
        }
        var unavailable = producer.processCandidates("project", 3, List.of(candidate), runtime,
                ignored -> { throw new IllegalStateException("cache unavailable"); }, new HashSet<>());
        assertThat(unavailable.queued()).isZero();
        assertThat(unavailable.diagnostics()).anyMatch(value -> value.contains("IllegalStateException"));
        verify(domain, never()).queueRelationProposal(any(), eq(3L), any());
    }

    private DomainRelationFactExtractor.Candidate candidate() throws Exception {
        JsonNode input = json.readTree("""
                {"facts":[
                  {"fd":"XREF-FILE","assignTo":"XREF","recordKey":"XREF-ID","fields":["XREF-ID","XREF-ACCT-ID"]},
                  {"fd":"ACCOUNT-FILE","assignTo":"ACCOUNT","recordKey":"ACCT-ID","fields":["ACCT-ID"]},
                  {"move":{"source":"XREF-ACCT-ID","target":"ACCT-ID"}}
                ]}
                """);
        var evidence = new DomainRelationEvidence("a".repeat(64),
                List.of(new FileFact(0, "XREF-FILE", "xref", new SourceSpan("PROGRAM.cbl", 1, 1)),
                        new FileFact(1, "ACCOUNT-FILE", "account", new SourceSpan("PROGRAM.cbl", 2, 2))),
                List.of(new MoveFact(2, "XREF-ACCT-ID", "ACCT-ID", new SourceSpan("PROGRAM.cbl", 3, 3))));
        return new DomainRelationFactExtractor.Candidate(input, evidence, "xref->account");
    }

    private JsonNode validOutput() throws Exception {
        return json.readTree("""
                {"entities":[
                  {"name":"XREF","sourceFacts":["XREF-FILE"],"fields":["XREF-ID","XREF-ACCT-ID"]},
                  {"name":"ACCOUNT","sourceFacts":["ACCOUNT-FILE"],"fields":["ACCT-ID"]}
                ],"relations":[{"fromEntity":"XREF","toEntity":"ACCOUNT","evidenceField":"XREF-ACCT-ID",
                "cardinality":"MANY_TO_ONE","confidence":0.9,"rationale":"MOVE into account key"}]}
                """);
    }

    private JsonNode reversedOutput() throws Exception {
        return json.readTree("""
                {"entities":[
                  {"name":"XREF","sourceFacts":["XREF-FILE"],"fields":["XREF-ID","XREF-ACCT-ID"]},
                  {"name":"ACCOUNT","sourceFacts":["ACCOUNT-FILE"],"fields":["ACCT-ID"]}
                ],"relations":[{"fromEntity":"ACCOUNT","toEntity":"XREF","evidenceField":"ACCT-ID",
                "cardinality":"ONE_TO_MANY","confidence":0.9,"rationale":"Reversed"}]}
                """);
    }

    private CacheEnvelope envelope(PreparedEnrichment prepared, JsonNode output,
                                   ResultDisposition disposition, boolean promoted) {
        CacheEnvelope pending = CacheEnvelope.pending(CacheKey.derive(prepared.identity()), disposition,
                prepared.identity(), "b".repeat(64), CacheKey.sha256(output.toString()),
                disposition == ResultDisposition.DETERMINISTIC_FALLBACK ? "TIMEOUT" : null,
                output, "run", "repo://cache");
        return promoted ? pending.promote() : pending;
    }
}
