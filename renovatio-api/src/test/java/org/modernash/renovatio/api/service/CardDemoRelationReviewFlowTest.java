package org.modernash.renovatio.api.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.modernash.renovatio.api.entity.ProjectEntity;
import org.modernash.renovatio.api.repository.DomainRelationProposalRepository;
import org.modernash.renovatio.api.repository.DomainSuggestionDecisionRepository;
import org.modernash.renovatio.api.repository.ProjectDomainModelVersionRepository;
import org.modernash.renovatio.api.repository.ProjectRepository;
import org.modernash.renovatio.domain.model.DomainModel;
import org.modernash.renovatio.llm.cache.CacheEnvelope;
import org.modernash.renovatio.llm.cache.CacheKey;
import org.modernash.renovatio.llm.cache.ResultDisposition;
import org.modernash.renovatio.llm.prompt.PromptCatalogLoader;
import org.modernash.renovatio.llm.prompt.PromptRuntime;
import org.modernash.renovatio.provider.cobol.translation.CobolIntermediateModelService;
import org.modernash.renovatio.provider.cobol.translation.CobolSemanticProjector;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class CardDemoRelationReviewFlowTest {
    @Autowired WorkbenchDomainModelService domain;
    @Autowired ProjectRepository projects;
    @Autowired ProjectDomainModelVersionRepository versions;
    @Autowired DomainRelationProposalRepository proposals;
    @Autowired DomainSuggestionDecisionRepository decisions;
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @TempDir Path workspace;
    private String projectId;

    @BeforeEach
    void setUp() {
        decisions.deleteAll();
        proposals.deleteAll();
        versions.deleteAll();
        projects.deleteAll();
        projectId = projects.save(ProjectEntity.builder().name("CardDemo relation review")
                .workspacePath(workspace.toString()).branch("main").build()).getId();
    }

    @Test
    void parsedMovePromotedOutputQueueAndVersionedDecisionRemainReviewable() throws Exception {
        String cobol = """
                IDENTIFICATION DIVISION.
                PROGRAM-ID. CBTRN01C.
                ENVIRONMENT DIVISION.
                INPUT-OUTPUT SECTION.
                FILE-CONTROL.
                    SELECT XREF-FILE ASSIGN TO XREF
                        ORGANIZATION IS INDEXED
                        RECORD KEY IS XREF-ID.
                    SELECT ACCOUNT-FILE ASSIGN TO ACCOUNT
                        ORGANIZATION IS INDEXED
                        RECORD KEY IS ACCT-ID.
                DATA DIVISION.
                FILE SECTION.
                FD XREF-FILE.
                01 XREF-RECORD.
                   05 XREF-ID PIC X(8).
                   05 XREF-ACCT-ID PIC X(8).
                FD ACCOUNT-FILE.
                01 ACCOUNT-RECORD.
                   05 ACCT-ID PIC X(8).
                PROCEDURE DIVISION.
                MAIN.
                    READ XREF-FILE.
                    MOVE XREF-ACCT-ID TO ACCT-ID.
                    READ ACCOUNT-FILE.
                """;
        Files.writeString(workspace.resolve("CBTRN01C.cbl"), cobol);
        var parsed = new CobolIntermediateModelService().parse(cobol);
        var program = new CobolSemanticProjector().projectForRelationSuggestions(parsed,
                "CBTRN01C.cbl", cobol.getBytes(), Optional.empty(), Optional.empty());
        var model = new DomainModel("1", projectId, List.of(
                new DomainModel.DomainNode("xref", DomainModel.Kind.REPOSITORY, "XREF-FILE",
                        List.of(), DomainModel.Origin.DETERMINISTIC, 1),
                new DomainModel.DomainNode("account", DomainModel.Kind.REPOSITORY, "ACCOUNT-FILE",
                        List.of(), DomainModel.Origin.DETERMINISTIC, 1)), List.of(), List.of());
        domain.save(projectId, 0, model);
        var candidates = new DomainRelationFactExtractor(json).extract(workspace, List.of(program), model);
        assertThat(candidates).hasSize(1);
        assertThat(candidates.get(0).evidence().moves().get(0).span().sourceRef())
                .isEqualTo("CBTRN01C.cbl:24");
        var output = json.readTree("""
                {"entities":[
                  {"name":"XREF","sourceFacts":["XREF-FILE"],"fields":["XREF-ACCT-ID"]},
                  {"name":"ACCOUNT","sourceFacts":["ACCOUNT-FILE"],"fields":["ACCT-ID"]}
                ],"relations":[{"fromEntity":"XREF","toEntity":"ACCOUNT","evidenceField":"XREF-ACCT-ID",
                "cardinality":"MANY_TO_ONE","confidence":0.9,"rationale":"MOVE into account key"}]}
                """);
        var runtime = new PromptRuntime(new PromptCatalogLoader().loadDefault());
        var producer = new DomainRelationSuggestionProducer(domain, json, projectId,
                "cobol.domain.entities.v1", "ollama", "model", "revision", ".");
        var summary = producer.processCandidates(projectId, 1, candidates, runtime, prepared -> Optional.of(
                CacheEnvelope.pending(CacheKey.derive(prepared.identity()), ResultDisposition.MODEL_SUCCESS,
                        prepared.identity(), "a".repeat(64), CacheKey.sha256(output.toString()), null,
                        output, "run", "repo://cache").promote()), new HashSet<>());
        assertThat(summary.queued()).isEqualTo(1);
        assertThat(domain.read(projectId).model().relations()).isEmpty();
        String suggestionId = domain.read(projectId).relationSuggestions().get(0).id();
        String path = "/api/projects/" + projectId + "/workbench/domain-model";
        mvc.perform(get(path).header("X-Role", "ADMIN"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(1))
                .andExpect(jsonPath("$.relationSuggestions[0].status").value("pending"))
                .andExpect(jsonPath("$.relationSuggestions[0].sourceSpans[0].path").value("CBTRN01C.cbl"));
        mvc.perform(post(path + "/suggestions/" + suggestionId).header("X-Role", "MANAGER")
                .contentType(MediaType.APPLICATION_JSON).content("{\"action\":\"accepted\",\"expectedRevision\":1}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(2));
        mvc.perform(get(path).header("X-Role", "ADMIN"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.relationSuggestions[0].status").value("accepted"))
                .andExpect(jsonPath("$.model.relations[0].fromId").value("xref"))
                .andExpect(jsonPath("$.model.relations[0].toId").value("account"));
    }
}
