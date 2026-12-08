package org.modernash.renovatio.api.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.Files;
import java.nio.file.Path;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import org.modernash.renovatio.api.dto.WorkbenchDomainModelDto.SuggestionRequest;
import org.modernash.renovatio.api.entity.ProjectEntity;
import org.modernash.renovatio.api.repository.DomainSuggestionDecisionRepository;
import org.modernash.renovatio.api.repository.DomainRelationProposalRepository;
import org.modernash.renovatio.api.repository.ProjectDomainModelVersionRepository;
import org.modernash.renovatio.api.repository.ProjectRepository;
import org.modernash.renovatio.domain.model.DomainModel;
import org.modernash.renovatio.domain.model.DomainModel.DomainNode;
import org.modernash.renovatio.domain.model.DomainModel.Evidence;
import org.modernash.renovatio.domain.model.DomainModel.Kind;
import org.modernash.renovatio.domain.model.DomainModel.Origin;
import org.modernash.renovatio.llm.domain.DomainRelationSuggestionAdapter.Proposal;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence.SourceSpan;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;

@SpringBootTest
@ActiveProfiles("test")
class WorkbenchDomainModelServiceTest {
    @Autowired WorkbenchDomainModelService service;
    @Autowired ProjectRepository projects;
    @Autowired ProjectDomainModelVersionRepository versions;
    @Autowired DomainSuggestionDecisionRepository decisions;
    @Autowired DomainRelationProposalRepository relationProposals;
    @TempDir Path workspace;

    private String projectId;

    @BeforeEach
    void setUp() {
        decisions.deleteAll();
        relationProposals.deleteAll();
        versions.deleteAll();
        projects.deleteAll();
        projectId = projects.save(ProjectEntity.builder().name("Domain editor")
                .workspacePath(workspace.toString()).branch("main").build()).getId();
    }

    @Test
    void versionsByHashComparesAndRestoresWithoutRewritingHistory() {
        assertThat(service.read(projectId).revision()).isZero();

        var first = service.save(projectId, 0, model(node("customer", "Customer", Origin.DETERMINISTIC)));
        assertThat(first.revision()).isEqualTo(1);
        assertThat(service.save(projectId, 1, first.model()).revision()).isEqualTo(1);

        DomainNode renamed = node("customer", "Account holder", Origin.HUMAN);
        var second = service.save(projectId, 1, model(renamed));
        assertThat(second.revision()).isEqualTo(2);
        assertThat(service.versions(projectId)).extracting(value -> value.revision()).containsExactly(2L, 1L);
        assertThat(service.compare(projectId, 1, 2).changed())
                .extracting(value -> value.targetId()).containsExactly("customer");

        var restored = service.restore(projectId, 1, 2);
        assertThat(restored.revision()).isEqualTo(3);
        assertThat(restored.model().nodes().get(0).name()).isEqualTo("Customer");
        assertThat(service.versions(projectId)).hasSize(3);
        assertThatThrownBy(() -> service.save(projectId, 1, model(renamed)))
                .isInstanceOf(WorkbenchDomainModelService.RevisionConflictException.class);
    }

    @Test
    void flagsMissingEvidenceAndRejectsCrossProjectSaves() {
        DomainNode unsupported = new DomainNode("orphan", Kind.ENTITY, "Orphan", List.of(),
                List.of(), Origin.HUMAN, 0.4);
        var saved = service.save(projectId, 0, model(unsupported));
        assertThat(saved.diagnostics()).extracting(value -> value.code())
                .containsExactlyInAnyOrder("MISSING_EVIDENCE", "LOW_CONFIDENCE");

        assertThatThrownBy(() -> service.save(projectId, 1,
                new DomainModel("1", "another-project", List.of(), List.of(), List.of())))
                .isInstanceOf(WorkbenchDomainModelService.ValidationException.class);
    }

    @Test
    void layoutAndPruneMetadataRoundTripAsVersionedDomainModelChanges() {
        DomainNode customer = node("customer", "Customer", Origin.DETERMINISTIC);
        var first = service.save(projectId, 0, model(customer));
        DomainModel arranged = new DomainModel("1", projectId, first.model().nodes(), first.model().relations(),
                first.model().invariants(), Map.of("customer", new DomainModel.LayoutPosition(120, 240)),
                List.of(new DomainModel.ExcludedNode("customer", "Not generated in pilot")));

        var saved = service.save(projectId, 1, arranged);

        assertThat(saved.model().layout()).containsEntry("customer", new DomainModel.LayoutPosition(120, 240));
        assertThat(saved.model().excludedNodeIds()).containsExactly(new DomainModel.ExcludedNode("customer", "Not generated in pilot"));
        assertThat(service.read(projectId).model().excludedNodeIds())
                .containsExactly(new DomainModel.ExcludedNode("customer", "Not generated in pilot"));
        assertThat(service.compare(projectId, 1, 2).added()).extracting(value -> value.targetType())
                .contains("layout", "excludedNode");
    }

    @Test
    void suggestionDecisionsAreExplicitIdempotentAndRevisionAware() {
        DomainNode suggestion = node("customer", "Suggested customer", Origin.LLM);
        service.save(projectId, 0, model(suggestion));
        assertThat(service.read(projectId).suggestions()).extracting(value -> value.status())
                .containsExactly("pending");

        var accepted = service.decide(projectId, "node:customer",
                new SuggestionRequest("accepted", 1, null, null));
        assertThat(accepted.suggestions()).extracting(value -> value.status()).containsExactly("accepted");
        assertThat(service.decide(projectId, "node:customer",
                new SuggestionRequest("accepted", 1, null, null)).revision()).isEqualTo(1);
        assertThatThrownBy(() -> service.decide(projectId, "node:customer",
                new SuggestionRequest("rejected", 1, null, null)))
                .isInstanceOf(WorkbenchDomainModelService.RevisionConflictException.class);
    }

    @Test
    void editingSuggestionCreatesHumanVersionAndRejectingReferencedNodeFails() {
        DomainNode suggestion = node("customer", "Suggested customer", Origin.LLM);
        var account = node("account", "Account", Origin.DETERMINISTIC);
        DomainModel referenced = new DomainModel("1", projectId, List.of(suggestion, account),
                List.of(new DomainModel.DomainRelation("owns", "account", "customer",
                        DomainModel.RelationKind.CONTAINS)), List.of());
        service.save(projectId, 0, referenced);
        assertThatThrownBy(() -> service.decide(projectId, "node:customer",
                new SuggestionRequest("rejected", 1, null, null)))
                .isInstanceOf(WorkbenchDomainModelService.ValidationException.class);

        DomainNode edited = node("customer", "Customer", Origin.LLM);
        var result = service.decide(projectId, "node:customer",
                new SuggestionRequest("edited", 1, edited, null));
        assertThat(result.revision()).isEqualTo(2);
        assertThat(result.model().nodes().stream().filter(node -> node.id().equals("customer"))
                .findFirst().orElseThrow().origin()).isEqualTo(Origin.HUMAN);
        assertThat(result.suggestions()).isEmpty();
    }

    @Test
    void relationProposalStaysReviewOnlyUntilVersionedAcceptance() throws IOException {
        Files.writeString(workspace.resolve("CARD.cbl"), "MOVE XREF-ACCT-ID TO FD-ACCT-ID");
        service.save(projectId, 0, model(node("xref", "Card Xref", Origin.DETERMINISTIC),
                node("account", "Account", Origin.DETERMINISTIC)));
        Proposal proposal = relationProposal();
        var queued = service.queueRelationProposal(projectId, 1, proposal);
        assertThat(queued.revision()).isEqualTo(1);
        assertThat(queued.model().relations()).isEmpty();
        assertThat(queued.relationSuggestions()).extracting(value -> value.status()).containsExactly("pending");
        assertThat(queued.relationSuggestions().get(0).sourceSpans().get(0).sourceRef()).isEqualTo("CARD.cbl:1");
        assertThat(queued.relationSuggestions().get(0).cardinality()).isEqualTo("MANY_TO_ONE");

        var accepted = service.decide(projectId, proposal.id(), new SuggestionRequest("accepted", 1, null, null));
        assertThat(accepted.revision()).isEqualTo(2);
        assertThat(accepted.model().relations()).hasSize(1);
        assertThat(accepted.model().relations().get(0).fromId()).isEqualTo("xref");
        assertThat(accepted.model().relations().get(0).toId()).isEqualTo("account");
        assertThat(accepted.relationSuggestions()).extracting(value -> value.status()).containsExactly("accepted");
        assertThat(service.decide(projectId, proposal.id(), new SuggestionRequest("accepted", 2, null, null))
                .revision()).isEqualTo(2);
    }

    @Test
    void staleSourceCannotBeAcceptedButCanBeDiscarded() throws IOException {
        Files.writeString(workspace.resolve("CARD.cbl"), "ORIGINAL");
        service.save(projectId, 0, model(node("xref", "Card Xref", Origin.DETERMINISTIC),
                node("account", "Account", Origin.DETERMINISTIC)));
        Proposal proposal = relationProposal();
        service.queueRelationProposal(projectId, 1, proposal);
        Files.writeString(workspace.resolve("CARD.cbl"), "CHANGED");
        assertThat(service.read(projectId).relationSuggestions()).extracting(value -> value.status()).containsExactly("stale");
        assertThatThrownBy(() -> service.decide(projectId, proposal.id(),
                new SuggestionRequest("accepted", 1, null, null)))
                .isInstanceOf(WorkbenchDomainModelService.ValidationException.class);
        var rejected = service.decide(projectId, proposal.id(), new SuggestionRequest("rejected", 1, null, null));
        assertThat(rejected.model().relations()).isEmpty();
        assertThat(rejected.relationSuggestions()).extracting(value -> value.status()).containsExactly("rejected");
        assertThatThrownBy(() -> service.decide(projectId, proposal.id(),
                new SuggestionRequest("accepted", 1, null, null)))
                .isInstanceOf(WorkbenchDomainModelService.RevisionConflictException.class);
    }

    @Test
    void proposalAlreadyStaleBeforeQueueingIsRejected() throws IOException {
        Files.writeString(workspace.resolve("CARD.cbl"), "ORIGINAL");
        service.save(projectId, 0, model(node("xref", "Card Xref", Origin.DETERMINISTIC),
                node("account", "Account", Origin.DETERMINISTIC)));
        Proposal proposal = relationProposal();
        Files.writeString(workspace.resolve("CARD.cbl"), "CHANGED BEFORE QUEUE");
        assertThatThrownBy(() -> service.queueRelationProposal(projectId, 1, proposal))
                .isInstanceOf(WorkbenchDomainModelService.ValidationException.class);
        assertThat(service.read(projectId).relationSuggestions()).isEmpty();
    }

    @Test
    void correctionPreservesEvidenceDirectionAndRejectsConcurrentRevision() throws IOException {
        Files.writeString(workspace.resolve("CARD.cbl"), "MOVE XREF-ACCT-ID TO FD-ACCT-ID");
        service.save(projectId, 0, model(node("xref", "Card Xref", Origin.DETERMINISTIC),
                node("account", "Account", Origin.DETERMINISTIC)));
        Proposal proposal = relationProposal();
        service.queueRelationProposal(projectId, 1, proposal);
        var wrongDirection = new DomainModel.DomainRelation("relation:llm:" + "1".repeat(24),
                "account", "xref", DomainModel.RelationKind.MAPS_TO);
        assertThatThrownBy(() -> service.decide(projectId, proposal.id(),
                new SuggestionRequest("edited", 1, null, null, wrongDirection)))
                .isInstanceOf(WorkbenchDomainModelService.ValidationException.class);
        var corrected = new DomainModel.DomainRelation("relation:llm:" + "1".repeat(24),
                "xref", "account", DomainModel.RelationKind.MAPS_TO);
        assertThatThrownBy(() -> service.decide(projectId, proposal.id(),
                new SuggestionRequest("edited", 0, null, null, corrected)))
                .isInstanceOf(WorkbenchDomainModelService.RevisionConflictException.class);
        var decided = service.decide(projectId, proposal.id(),
                new SuggestionRequest("edited", 1, null, null, corrected));
        assertThat(decided.model().relations()).containsExactly(corrected);
        assertThat(decided.relationSuggestions()).extracting(value -> value.status()).containsExactly("edited");
    }

    private Proposal relationProposal() throws IOException {
        String fileHash = sha256(Files.readAllBytes(workspace.resolve("CARD.cbl")));
        String sourceHash = sha256(("CARD.cbl:" + fileHash + "\n").getBytes(StandardCharsets.UTF_8));
        return new Proposal("suggestion:relation:" + "1".repeat(24), "xref", "account", "XREF-ACCT-ID",
                "MANY_TO_ONE", 0.9, "Card to account lookup",
                List.of(new SourceSpan("CARD.cbl", 1, 1)), sourceHash, "cobol.domain.entities.v1",
                "b".repeat(64), "xmainframe-7b:q4_k_m", "dd011942ce8d");
    }

    private String sha256(byte[] value) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value)); }
        catch (NoSuchAlgorithmException error) { throw new IllegalStateException(error); }
    }

    private DomainModel model(DomainNode... nodes) {
        return new DomainModel("1", projectId, List.of(nodes), List.of(), List.of());
    }

    private DomainNode node(String id, String name, Origin origin) {
        return new DomainNode(id, Kind.ENTITY, name, List.of(),
                List.of(new Evidence("src/" + id + ".cbl:1", "a".repeat(64), "fixture")), origin, 0.9);
    }
}
