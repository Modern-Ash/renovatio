package org.modernash.renovatio.api.controller;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.modernash.renovatio.api.entity.ProjectEntity;
import org.modernash.renovatio.api.repository.DomainSuggestionDecisionRepository;
import org.modernash.renovatio.api.repository.DomainRelationProposalRepository;
import org.modernash.renovatio.api.repository.ProjectDomainModelVersionRepository;
import org.modernash.renovatio.api.repository.ProjectRepository;
import org.modernash.renovatio.api.service.WorkbenchDomainModelService;
import org.modernash.renovatio.domain.model.DomainModel;
import org.modernash.renovatio.domain.model.DomainModel.DomainNode;
import org.modernash.renovatio.domain.model.DomainModel.Evidence;
import org.modernash.renovatio.domain.model.DomainModel.Kind;
import org.modernash.renovatio.domain.model.DomainModel.Origin;
import org.modernash.renovatio.llm.cache.CacheKey;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence.SourceSpan;
import org.modernash.renovatio.llm.domain.DomainRelationSuggestionAdapter.Proposal;
import org.modernash.renovatio.domain.model.DomainModel.Property;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class WorkbenchDomainModelApiTest {
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired ProjectRepository projects;
    @Autowired ProjectDomainModelVersionRepository versions;
    @Autowired DomainSuggestionDecisionRepository decisions;
    @Autowired DomainRelationProposalRepository relationProposals;
    @Autowired WorkbenchDomainModelService domainModels;
    @TempDir Path workspace;
    private String projectId;

    @BeforeEach
    void setUp() {
        decisions.deleteAll();
        relationProposals.deleteAll();
        versions.deleteAll();
        projects.deleteAll();
        projectId = projects.save(ProjectEntity.builder().name("Domain API")
                .workspacePath(workspace.toString()).branch("main").build()).getId();
    }

    @Test
    void readsEmptyModelAndRequiresModifyRoleForVersionedSave() throws Exception {
        String path = "/api/projects/" + projectId + "/workbench/domain-model";
        mvc.perform(get("/api/projects").header("X-Role", "VIEWER")).andExpect(status().isOk());
        mvc.perform(get(path).header("X-Role", "ADMIN"))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.header().string("X-Can-Modify-Domain-Model", "true"))
                .andExpect(jsonPath("$.revision").value(0))
                .andExpect(jsonPath("$.model.nodes").isEmpty());
        mvc.perform(get(path).header("X-Role", "VIEWER"))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.header().string("X-Can-Modify-Domain-Model", "false"));

        DomainModel model = new DomainModel("1", projectId, List.of(), List.of(), List.of());
        String request = json.writeValueAsString(Map.of("expectedRevision", 0, "model", model));
        mvc.perform(put(path).header("X-Role", "VIEWER").contentType(MediaType.APPLICATION_JSON).content(request))
                .andExpect(status().isForbidden());
        mvc.perform(put(path).header("X-Role", "MANAGER").contentType(MediaType.APPLICATION_JSON).content(request))
                .andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(1));
        mvc.perform(put(path).header("X-Role", "MANAGER").contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of("expectedRevision", 0, "model", model))))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("REVISION_CONFLICT"));
    }

    @Test
    void editsReloadsComparesRestoresAndRecordsSuggestionDecision() throws Exception {
        String path = "/api/projects/" + projectId + "/workbench/domain-model";
        Evidence evidence = new Evidence("src/PAYROLL.CBL#CUSTOMER", "sha256:" + "a".repeat(64), "COBOL record");
        DomainNode suggested = new DomainNode("customer", Kind.ENTITY, "Suggested customer",
                List.of(new Property("number", "PIC-9", true, List.of(evidence))),
                List.of(evidence), Origin.LLM, 0.82);
        DomainModel first = new DomainModel("1", projectId, List.of(suggested), List.of(), List.of());
        mvc.perform(put(path).header("X-Role", "MANAGER").contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of("expectedRevision", 0, "model", first))))
                .andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(1));

        DomainNode corrected = new DomainNode("customer", Kind.AGGREGATE, "Customer account",
                suggested.properties(), suggested.evidence(), Origin.LLM, 0.91);
        DomainModel second = new DomainModel("1", projectId, List.of(corrected), List.of(), List.of());
        mvc.perform(put(path).header("X-Role", "MANAGER").contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of("expectedRevision", 1, "model", second))))
                .andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(2));
        mvc.perform(get(path).header("X-Role", "ADMIN"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.model.nodes[0].name").value("Customer account"))
                .andExpect(jsonPath("$.model.nodes[0].properties[0].name").value("number"));
        mvc.perform(get(path + "/versions").header("X-Role", "ADMIN"))
                .andExpect(status().isOk()).andExpect(jsonPath("$[0].revision").value(2));
        mvc.perform(get(path + "/compare").param("from", "1").param("to", "2").header("X-Role", "ADMIN"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.changed[0].targetId").value("customer"));

        mvc.perform(post(path + "/versions/1:restore").header("X-Role", "MANAGER")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"expectedRevision\":2}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(3))
                .andExpect(jsonPath("$.model.nodes[0].name").value("Suggested customer"));
        mvc.perform(post(path + "/suggestions/node:customer").header("X-Role", "MANAGER")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"action\":\"accepted\",\"expectedRevision\":3}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.suggestions[0].status").value("accepted"));
    }

    @Test
    void rejectsRelationThatReferencesUnknownNode() throws Exception {
        String path = "/api/projects/" + projectId + "/workbench/domain-model";
        String request = json.writeValueAsString(Map.of(
                "expectedRevision", 0,
                "model", Map.of(
                        "schemaVersion", "1", "projectId", projectId,
                        "nodes", List.of(),
                        "relations", List.of(Map.of(
                                "id", "broken", "fromId", "missing-a", "toId", "missing-b",
                                "kind", "USES", "sourceCardinality", "ONE", "targetCardinality", "ONE")),
                        "invariants", List.of())));
        mvc.perform(put(path).header("X-Role", "MANAGER").contentType(MediaType.APPLICATION_JSON).content(request))
                .andExpect(status().isBadRequest());
        mvc.perform(get(path).header("X-Role", "ADMIN"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(0));
    }

    @ParameterizedTest
    @ValueSource(strings = {"accepted", "edited", "rejected"})
    void relationDecisionRequiresRoleAndRevisionAndSurvivesReload(String action) throws Exception {
        String source = "MOVE XREF-ACCT-ID TO ACCT-ID.\n";
        Files.writeString(workspace.resolve("CARD.cbl"), source);
        DomainNode xref = new DomainNode("xref", Kind.REPOSITORY, "Card Xref", List.of(), Origin.DETERMINISTIC, 1);
        DomainNode account = new DomainNode("account", Kind.REPOSITORY, "Account", List.of(), Origin.DETERMINISTIC, 1);
        domainModels.save(projectId, 0, new DomainModel("1", projectId, List.of(xref, account), List.of(), List.of()));
        String fileHash = CacheKey.sha256(source.getBytes(StandardCharsets.UTF_8));
        String sourceHash = CacheKey.sha256(("CARD.cbl:" + fileHash + "\n").getBytes(StandardCharsets.UTF_8));
        String suggestionId = "suggestion:relation:" + "1".repeat(24);
        domainModels.queueRelationProposal(projectId, 1, new Proposal(suggestionId, "xref", "account",
                "XREF-ACCT-ID", "MANY_TO_ONE", 0.9, "Card to account lookup",
                List.of(new SourceSpan("CARD.cbl", 1, 1)), sourceHash, "cobol.domain.entities.v1",
                "b".repeat(64), "model", "revision"));
        String deterministicHash = domainModels.read(projectId).canonicalHash();

        String path = "/api/projects/" + projectId + "/workbench/domain-model";
        String decisionPath = path + "/suggestions/" + suggestionId;
        Map<String, Object> decision = new java.util.LinkedHashMap<>();
        decision.put("action", action);
        decision.put("expectedRevision", 1);
        if (action.equals("edited")) decision.put("editedRelation", Map.of(
                "id", "relation:llm:" + "1".repeat(24), "fromId", "xref", "toId", "account",
                "kind", "MAPS_TO", "sourceCardinality", "ONE", "targetCardinality", "ONE"));
        String request = json.writeValueAsString(decision);
        mvc.perform(post(decisionPath).header("X-Role", "VIEWER").contentType(MediaType.APPLICATION_JSON)
                .content(request)).andExpect(status().isForbidden());
        mvc.perform(post(decisionPath).header("X-Role", "MANAGER").contentType(MediaType.APPLICATION_JSON)
                .content(request.replace("\"expectedRevision\":1", "\"expectedRevision\":0")))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("REVISION_CONFLICT"));
        mvc.perform(get(path).header("X-Role", "ADMIN"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(1))
                .andExpect(jsonPath("$.model.relations").isEmpty())
                .andExpect(jsonPath("$.relationSuggestions[0].status").value("pending"));

        int expectedRevision = action.equals("rejected") ? 1 : 2;
        mvc.perform(post(decisionPath).header("X-Role", "MANAGER").contentType(MediaType.APPLICATION_JSON)
                .content(request)).andExpect(status().isOk())
                .andExpect(jsonPath("$.revision").value(expectedRevision))
                .andExpect(jsonPath("$.relationSuggestions[0].status").value(action));
        mvc.perform(get(path).header("X-Role", "ADMIN"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(expectedRevision))
                .andExpect(jsonPath("$.relationSuggestions[0].status").value(action))
                .andExpect(jsonPath("$.model.relations.length()").value(action.equals("rejected") ? 0 : 1));
        if (action.equals("rejected")) {
            mvc.perform(get(path).header("X-Role", "ADMIN")).andExpect(status().isOk())
                    .andExpect(jsonPath("$.canonicalHash").value(deterministicHash));
        }
        if (!action.equals("rejected")) {
            mvc.perform(get(path + "/versions").header("X-Role", "ADMIN"))
                    .andExpect(status().isOk()).andExpect(jsonPath("$[0].revision").value(2));
        }
    }
}
