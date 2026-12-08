package org.modernash.renovatio.llm.domain;

import com.fasterxml.jackson.databind.JsonNode;
import org.modernash.renovatio.llm.cache.CacheEnvelope;
import org.modernash.renovatio.llm.cache.CacheKey;
import org.modernash.renovatio.llm.cache.PromotionDisposition;
import org.modernash.renovatio.llm.cache.ResultDisposition;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence.FileFact;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence.MoveFact;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence.SourceSpan;
import org.modernash.renovatio.llm.enrichment.PersistenceSanitizer;
import org.modernash.renovatio.llm.prompt.OutputValidationException;
import org.modernash.renovatio.llm.prompt.PreparedEnrichment;
import org.modernash.renovatio.llm.prompt.PromptOutputValidator;
import org.modernash.renovatio.llm.prompt.PromptRuntime;
import org.modernash.renovatio.llm.provider.ProviderFailure;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/** Converts schema-valid model output into review-only relations proven by parser-owned MOVE facts. */
public final class DomainRelationSuggestionAdapter {
    public static final String PROMPT_ID = "cobol.domain.entities.v1";
    private final PromptOutputValidator validator;

    public DomainRelationSuggestionAdapter(PromptRuntime runtime) {
        validator = new PromptOutputValidator(Objects.requireNonNull(runtime), new PersistenceSanitizer());
    }

    /** Production entry point: pending, fallback or mismatched cache artifacts cannot create proposals. */
    public List<Proposal> adaptCommitted(PreparedEnrichment prepared, CacheEnvelope envelope,
                                         DomainRelationEvidence evidence, String modelRevision,
                                         Set<String> existingDirectedPairs) {
        Objects.requireNonNull(envelope, "envelope");
        if (envelope.resultDisposition() != ResultDisposition.MODEL_SUCCESS
                || envelope.promotionDisposition() != PromotionDisposition.COMMITTED
                || !envelope.hasValidHash()
                || !envelope.cacheKey().equals(CacheKey.derive(prepared.identity()))
                || !envelope.outputSchemaHash().equals(prepared.identity().outputSchemaHash()))
            throw rejected();
        return adapt(prepared, envelope.sanitizedResult(), evidence, modelRevision, existingDirectedPairs);
    }

    public List<Proposal> adapt(PreparedEnrichment prepared, JsonNode rawOutput,
                                DomainRelationEvidence evidence, String modelRevision,
                                Set<String> existingDirectedPairs) {
        Objects.requireNonNull(prepared, "prepared");
        Objects.requireNonNull(evidence, "evidence");
        Objects.requireNonNull(existingDirectedPairs, "existingDirectedPairs");
        if (!PROMPT_ID.equals(prepared.definition().promptId()) || modelRevision == null || modelRevision.isBlank())
            throw new IllegalArgumentException("domain entities prompt and model revision are required");
        JsonNode output = validator.validate(prepared, rawOutput);
        JsonNode facts = prepared.request().input().path("facts");
        if (!facts.isArray()) throw rejected();
        Map<String, FileFact> files = bindFiles(facts, evidence);
        Map<Integer, MoveFact> moves = bindMoves(facts, evidence);
        Map<String, FileFact> entities = bindEntities(output.path("entities"), facts, files);
        List<Proposal> proposals = new ArrayList<>();
        Set<String> outputPairs = new HashSet<>();
        for (JsonNode relation : output.path("relations")) {
            FileFact from = entities.get(relation.path("fromEntity").asText());
            FileFact to = entities.get(relation.path("toEntity").asText());
            String field = relation.path("evidenceField").asText();
            if (from == null || to == null || from.nodeId().equals(to.nodeId())) throw rejected();
            JsonNode fromInput = facts.get(from.factIndex());
            JsonNode toInput = facts.get(to.factIndex());
            if (!contains(fromInput.path("fields"), field) || !uniqueOwner(facts, field, from.factIndex()))
                throw rejected();
            String targetKey = toInput.path("recordKey").asText();
            if (targetKey.isBlank() || !contains(toInput.path("fields"), targetKey)
                    || !uniqueOwner(facts, targetKey, to.factIndex())) throw rejected();
            List<MoveFact> path = path(field, targetKey, moves.values());
            if (path.isEmpty()) throw rejected();
            String pair = from.nodeId() + "->" + to.nodeId();
            if (!outputPairs.add(pair)) throw rejected();
            if (existingDirectedPairs.contains(pair)) continue;
            List<SourceSpan> spans = new ArrayList<>();
            spans.add(from.span());
            spans.add(to.span());
            path.forEach(move -> spans.add(move.span()));
            spans.addAll(evidence.dependencies());
            String id = "suggestion:relation:" + sha256(evidence.sourceHash() + "\n" + pair + "\n" + field).substring(0, 24);
            proposals.add(new Proposal(id, from.nodeId(), to.nodeId(), field,
                    relation.path("cardinality").asText(""), relation.path("confidence").asDouble(),
                    relation.path("rationale").asText(), List.copyOf(spans), evidence.sourceHash(),
                    prepared.definition().promptId(), prepared.identity().outputSchemaHash(),
                    prepared.identity().model(), modelRevision));
        }
        return List.copyOf(proposals);
    }

    private static Map<String, FileFact> bindFiles(JsonNode facts, DomainRelationEvidence evidence) {
        Map<String, FileFact> files = new HashMap<>();
        Set<Integer> indexed = new HashSet<>();
        for (FileFact file : evidence.files()) {
            if (file.factIndex() >= facts.size() || !indexed.add(file.factIndex())
                    || !file.fd().equals(facts.get(file.factIndex()).path("fd").asText())
                    || files.putIfAbsent(file.fd(), file) != null) throw rejected();
        }
        for (int i = 0; i < facts.size(); i++) {
            if (facts.get(i).has("fd") && !indexed.contains(i)) throw rejected();
        }
        return files;
    }

    private static Map<Integer, MoveFact> bindMoves(JsonNode facts, DomainRelationEvidence evidence) {
        Map<Integer, MoveFact> moves = new HashMap<>();
        for (MoveFact move : evidence.moves()) {
            if (move.factIndex() >= facts.size() || moves.putIfAbsent(move.factIndex(), move) != null)
                throw rejected();
            JsonNode supplied = facts.get(move.factIndex()).path("move");
            if (!move.source().equals(supplied.path("source").asText())
                    || !move.target().equals(supplied.path("target").asText())) throw rejected();
        }
        for (int i = 0; i < facts.size(); i++) {
            if (facts.get(i).has("move") && !moves.containsKey(i)) throw rejected();
        }
        return moves;
    }

    private static Map<String, FileFact> bindEntities(JsonNode entityNodes, JsonNode facts,
                                                       Map<String, FileFact> files) {
        Map<String, FileFact> entities = new HashMap<>();
        for (JsonNode entity : entityNodes) {
            JsonNode sourceFacts = entity.path("sourceFacts");
            if (sourceFacts.size() != 1) throw rejected();
            FileFact file = files.get(sourceFacts.get(0).asText());
            if (file == null || entities.putIfAbsent(entity.path("name").asText(), file) != null)
                throw rejected();
            for (JsonNode field : entity.path("fields")) {
                if (!contains(facts.get(file.factIndex()).path("fields"), field.asText())) throw rejected();
            }
        }
        return entities;
    }

    private static boolean contains(JsonNode values, String expected) {
        if (!values.isArray()) return false;
        for (JsonNode value : values) if (expected.equals(value.asText())) return true;
        return false;
    }

    private static boolean uniqueOwner(JsonNode facts, String field, int expectedIndex) {
        for (int i = 0; i < facts.size(); i++) {
            if (i != expectedIndex && facts.get(i).has("fd") && contains(facts.get(i).path("fields"), field))
                return false;
        }
        return true;
    }

    private static List<MoveFact> path(String source, String target, java.util.Collection<MoveFact> moves) {
        Map<String, List<MoveFact>> outgoing = new HashMap<>();
        moves.stream().sorted(java.util.Comparator.comparingInt(MoveFact::factIndex))
                .forEach(move -> outgoing.computeIfAbsent(move.source(), ignored -> new ArrayList<>()).add(move));
        ArrayDeque<String> queue = new ArrayDeque<>();
        Map<String, MoveFact> previous = new HashMap<>();
        queue.add(source);
        while (!queue.isEmpty() && !previous.containsKey(target)) {
            String current = queue.removeFirst();
            for (MoveFact move : outgoing.getOrDefault(current, List.of())) {
                if (move.target().equals(source) || previous.containsKey(move.target())) continue;
                previous.put(move.target(), move);
                queue.addLast(move.target());
            }
        }
        if (!previous.containsKey(target)) return List.of();
        List<MoveFact> result = new ArrayList<>();
        for (String current = target; !current.equals(source); ) {
            MoveFact move = previous.get(current);
            result.add(move);
            current = move.source();
        }
        java.util.Collections.reverse(result);
        return List.copyOf(result);
    }

    private static String sha256(String value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException(exception);
        }
    }

    private static OutputValidationException rejected() {
        return new OutputValidationException(ProviderFailure.VALIDATOR_REJECTED);
    }

    public record Proposal(String id, String fromNodeId, String toNodeId, String evidenceField,
                           String cardinality, double confidence, String rationale, List<SourceSpan> sourceSpans,
                           String sourceHash, String promptId, String schemaHash, String model, String modelRevision) {
        public Proposal {
            sourceSpans = List.copyOf(sourceSpans);
        }
    }
}
