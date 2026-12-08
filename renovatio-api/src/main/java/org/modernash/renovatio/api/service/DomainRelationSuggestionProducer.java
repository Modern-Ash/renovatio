package org.modernash.renovatio.api.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.modernash.renovatio.llm.cache.CacheKey;
import org.modernash.renovatio.llm.cache.CacheEnvelope;
import org.modernash.renovatio.llm.cache.CommittedCacheArtifacts;
import org.modernash.renovatio.llm.cache.CommittedCacheArtifactsLoader;
import org.modernash.renovatio.llm.cache.ContentAddressedCache;
import org.modernash.renovatio.llm.cache.GitHeadRepositoryTree;
import org.modernash.renovatio.llm.cache.GitPromotionRepository;
import org.modernash.renovatio.llm.cache.GovernedPromotionVerifier;
import org.modernash.renovatio.llm.domain.DomainRelationSuggestionAdapter;
import org.modernash.renovatio.llm.prompt.PromptCatalogLoader;
import org.modernash.renovatio.llm.prompt.PromptRuntime;
import org.modernash.renovatio.llm.prompt.PreparedEnrichment;
import org.modernash.renovatio.semantic.ir.SemanticProgram;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.nio.file.Path;
import java.nio.file.Files;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/** Cache-only bridge from semantic COBOL facts to review-only relation proposals. */
@Service
public class DomainRelationSuggestionProducer {
    private final WorkbenchDomainModelService domainModels;
    private final DomainRelationFactExtractor extractor;
    private final Set<String> enabledProjects;
    private final String promptId;
    private final String provider;
    private final String model;
    private final String modelRevision;
    private final Path repository;

    public DomainRelationSuggestionProducer(WorkbenchDomainModelService domainModels, ObjectMapper json,
            @Value("${renovatio.relation-suggestions.enabled-projects:}") String enabledProjects,
            @Value("${renovatio.relation-suggestions.prompt-id:}") String promptId,
            @Value("${renovatio.relation-suggestions.provider:}") String provider,
            @Value("${renovatio.relation-suggestions.model:}") String model,
            @Value("${renovatio.relation-suggestions.model-revision:}") String modelRevision,
            @Value("${renovatio.relation-suggestions.repository:.}") String repository) {
        this.domainModels = domainModels;
        this.extractor = new DomainRelationFactExtractor(json);
        this.enabledProjects = java.util.Arrays.stream(enabledProjects.split(","))
                .map(String::trim).filter(value -> !value.isBlank()).collect(java.util.stream.Collectors.toSet());
        this.promptId = promptId;
        this.provider = provider;
        this.model = model;
        this.modelRevision = modelRevision;
        this.repository = Path.of(repository).toAbsolutePath().normalize();
    }

    public Summary produce(String projectId, Path workspaceRoot, List<SemanticProgram> programs) {
        return produce(projectId, workspaceRoot, programs, Map.of());
    }

    public boolean isEnabledFor(String projectId) {
        return enabledProjects.contains(projectId)
                && DomainRelationSuggestionAdapter.PROMPT_ID.equals(promptId)
                && !provider.isBlank() && !model.isBlank() && !modelRevision.isBlank();
    }

    public Map<String, String> snapshotSources(String projectId, Path root) {
        if (!enabledProjects.contains(projectId) || !DomainRelationSuggestionAdapter.PROMPT_ID.equals(promptId))
            return Map.of();
        try (var paths = Files.walk(root, 16)) {
            Path realRoot = root.toRealPath();
            Map<String, String> hashes = new java.util.LinkedHashMap<>();
            for (Path path : paths.filter(Files::isRegularFile).toList()) {
                String name = path.getFileName().toString().toLowerCase(java.util.Locale.ROOT);
                if (!List.of(".cbl", ".cob", ".cpy", ".jcl").stream().anyMatch(name::endsWith)) continue;
                if (!path.toRealPath().startsWith(realRoot)) return Map.of();
                hashes.put(root.relativize(path).toString().replace('\\', '/'),
                        CacheKey.sha256(Files.readAllBytes(path)));
            }
            return Map.copyOf(hashes);
        } catch (IOException failure) { return Map.of(); }
    }

    public Summary produce(String projectId, Path workspaceRoot, List<SemanticProgram> programs,
                           Map<String, String> sourceSnapshot) {
        if (!enabledProjects.contains(projectId)) return new Summary(0, List.of());
        if (!DomainRelationSuggestionAdapter.PROMPT_ID.equals(promptId))
            return new Summary(0, List.of("RELATION_PROMPT_NOT_ENABLED"));
        if (provider.isBlank() || model.isBlank() || modelRevision.isBlank())
            return new Summary(0, List.of("RELATION_MODEL_NOT_CONFIGURED"));
        try {
            var current = domainModels.read(projectId);
            var candidates = extractor.extract(workspaceRoot, programs, current.model());
            if (candidates.isEmpty()) return new Summary(0, List.of());
            if (sourceSnapshot.isEmpty()) return new Summary(0, List.of("RELATION_SOURCE_SNAPSHOT_UNAVAILABLE"));
            if (!sourcesMatch(workspaceRoot, candidates, sourceSnapshot))
                return new Summary(0, List.of("RELATION_SOURCE_CHANGED"));
            PromptRuntime runtime = new PromptRuntime(new PromptCatalogLoader().loadDefault());
            CommittedCacheArtifacts authority = new CommittedCacheArtifactsLoader()
                    .load(new GitHeadRepositoryTree(repository));
            new GovernedPromotionVerifier().verify(new GitPromotionRepository(repository), authority);
            ContentAddressedCache cache = new ContentAddressedCache(
                    repository.resolve("renovatio-llm/src/main/resources/llm-cache"),
                    repository.resolve("renovatio-llm/target/llm-cache-quarantine"));
            Set<String> existingPairs = new HashSet<>();
            current.model().relations().forEach(relation -> existingPairs.add(relation.fromId() + "->" + relation.toId()));
            Set<String> existingProposalIds = new HashSet<>();
            current.relationSuggestions().forEach(suggestion -> existingProposalIds.add(suggestion.id()));
            return processCandidates(projectId, current.revision(), candidates, runtime,
                    prepared -> cache.find(CacheKey.derive(prepared.identity()), authority.index(), authority.manifest()),
                    existingPairs, existingProposalIds);
        } catch (Exception failure) {
            return new Summary(0, List.of("RELATION_PRODUCER_UNAVAILABLE:" + failure.getClass().getSimpleName()));
        }
    }

    boolean sourcesMatch(Path root, List<DomainRelationFactExtractor.Candidate> candidates,
                         Map<String, String> snapshot) throws IOException {
        Set<String> sourcePaths = new HashSet<>();
        candidates.forEach(candidate -> {
            candidate.evidence().dependencies().forEach(value -> sourcePaths.add(value.path()));
            candidate.evidence().files().forEach(value -> sourcePaths.add(value.span().path()));
            candidate.evidence().moves().forEach(value -> sourcePaths.add(value.span().path()));
        });
        for (String path : sourcePaths) if (!sourceStillMatches(root, snapshot, path)) return false;
        return true;
    }

    private boolean sourceStillMatches(Path root, Map<String, String> snapshot, String path) throws IOException {
        Path file = root.resolve(path).normalize();
        return file.startsWith(root) && Files.isRegularFile(file)
                && file.toRealPath().startsWith(root.toRealPath())
                && CacheKey.sha256(Files.readAllBytes(file)).equals(snapshot.get(path));
    }

    Summary processCandidates(String projectId, long revision,
            List<DomainRelationFactExtractor.Candidate> candidates, PromptRuntime runtime,
            CommittedLookup lookup, Set<String> existingPairs) {
        return processCandidates(projectId, revision, candidates, runtime, lookup, existingPairs, new HashSet<>());
    }

    Summary processCandidates(String projectId, long revision,
            List<DomainRelationFactExtractor.Candidate> candidates, PromptRuntime runtime,
            CommittedLookup lookup, Set<String> existingPairs, Set<String> existingProposalIds) {
        DomainRelationSuggestionAdapter adapter = new DomainRelationSuggestionAdapter(runtime);
        List<String> diagnostics = new ArrayList<>();
        int queued = 0;
        for (var candidate : candidates) {
            try {
                var prepared = runtime.prepare(DomainRelationSuggestionAdapter.PROMPT_ID,
                        candidate.input(), provider, model);
                var envelope = lookup.find(prepared);
                if (envelope.isEmpty()) { diagnostics.add("RELATION_CACHE_MISS:" + candidate.pair()); continue; }
                var proposals = adapter.adaptCommitted(prepared, envelope.orElseThrow(),
                        candidate.evidence(), modelRevision, existingPairs);
                for (var proposal : proposals) {
                    if (!existingProposalIds.add(proposal.id())) continue;
                    domainModels.queueRelationProposal(projectId, revision, proposal);
                    existingPairs.add(proposal.fromNodeId() + "->" + proposal.toNodeId());
                    queued++;
                }
            } catch (RuntimeException failure) {
                diagnostics.add("RELATION_PROPOSAL_REJECTED:" + candidate.pair() + ":"
                        + failure.getClass().getSimpleName());
            }
        }
        return new Summary(queued, List.copyOf(diagnostics));
    }

    @FunctionalInterface interface CommittedLookup {
        Optional<CacheEnvelope> find(PreparedEnrichment prepared);
    }

    public record Summary(int queued, List<String> diagnostics) { }
}
