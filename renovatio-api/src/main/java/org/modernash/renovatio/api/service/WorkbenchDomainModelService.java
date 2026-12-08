package org.modernash.renovatio.api.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.HexFormat;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.modernash.renovatio.api.dto.WorkbenchDomainModelDto;
import org.modernash.renovatio.api.dto.WorkbenchDomainModelDto.Change;
import org.modernash.renovatio.api.dto.WorkbenchDomainModelDto.Comparison;
import org.modernash.renovatio.api.dto.WorkbenchDomainModelDto.Diagnostic;
import org.modernash.renovatio.api.dto.WorkbenchDomainModelDto.Suggestion;
import org.modernash.renovatio.api.dto.WorkbenchDomainModelDto.RelationSuggestion;
import org.modernash.renovatio.api.dto.WorkbenchDomainModelDto.SuggestionRequest;
import org.modernash.renovatio.api.dto.WorkbenchDomainModelDto.Version;
import org.modernash.renovatio.api.entity.DomainSuggestionDecisionEntity;
import org.modernash.renovatio.api.entity.DomainRelationProposalEntity;
import org.modernash.renovatio.api.entity.ProjectDomainModelVersionEntity;
import org.modernash.renovatio.api.repository.DomainSuggestionDecisionRepository;
import org.modernash.renovatio.api.repository.DomainRelationProposalRepository;
import org.modernash.renovatio.api.repository.ProjectDomainModelVersionRepository;
import org.modernash.renovatio.api.repository.ProjectRepository;
import org.modernash.renovatio.domain.model.DomainModel;
import org.modernash.renovatio.domain.model.DomainModel.BusinessInvariant;
import org.modernash.renovatio.domain.model.DomainModel.DomainNode;
import org.modernash.renovatio.domain.model.DomainModel.DomainRelation;
import org.modernash.renovatio.domain.model.DomainModel.Origin;
import org.modernash.renovatio.domain.model.DomainModel.Cardinality;
import org.modernash.renovatio.domain.model.DomainModel.RelationKind;
import org.modernash.renovatio.llm.domain.DomainRelationSuggestionAdapter.Proposal;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence.SourceSpan;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class WorkbenchDomainModelService {
    private final ProjectRepository projects;
    private final ProjectDomainModelVersionRepository versions;
    private final DomainSuggestionDecisionRepository decisions;
    private final DomainRelationProposalRepository relationProposals;
    private final ObjectMapper json;

    public WorkbenchDomainModelService(ProjectRepository projects,
                                       ProjectDomainModelVersionRepository versions,
                                       DomainSuggestionDecisionRepository decisions,
                                       DomainRelationProposalRepository relationProposals,
                                       ObjectMapper json) {
        this.projects = projects;
        this.versions = versions;
        this.decisions = decisions;
        this.relationProposals = relationProposals;
        this.json = json;
    }

    @Transactional(readOnly = true)
    public WorkbenchDomainModelDto read(String projectId) {
        requireProject(projectId);
        return view(projectId, latest(projectId));
    }

    @Transactional
    public WorkbenchDomainModelDto save(String projectId, long expectedRevision, DomainModel candidate) {
        requireProject(projectId);
        return saveInternal(projectId, expectedRevision, candidate);
    }

    /** Internal ingestion seam for a validated, committed LLM proposal; never exposed as a browser write. */
    @Transactional
    public WorkbenchDomainModelDto queueRelationProposal(String projectId, long expectedRevision, Proposal proposal) {
        requireProject(projectId);
        if (proposal == null || !proposal.id().startsWith("suggestion:relation:")
                || proposal.fromNodeId().equals(proposal.toNodeId()) || proposal.sourceSpans().isEmpty())
            throw validation("INVALID_RELATION_PROPOSAL", projectId, "Proposal is incomplete");
        ProjectDomainModelVersionEntity current = latest(projectId);
        long revision = current == null ? 0 : current.getRevision();
        if (revision != expectedRevision) throw new RevisionConflictException(revision);
        DomainModel model = current == null ? empty(projectId) : deserialize(current);
        if (!hasNode(model, proposal.fromNodeId()) || !hasNode(model, proposal.toNodeId())
                || hasPair(model, proposal.fromNodeId(), proposal.toNodeId()))
            throw validation("INVALID_RELATION_TARGET", proposal.id(), "Relation endpoints must be distinct existing nodes without an existing directed relation");
        String fingerprint = sourceFingerprint(projectId, proposal.sourceSpans());
        if (!fingerprint.equals(proposal.sourceHash()))
            throw validation("STALE_RELATION_EVIDENCE", proposal.id(),
                    "COBOL source no longer matches the evidence used to produce the proposal");
        String serialized;
        try { serialized = json.writeValueAsString(proposal); }
        catch (JsonProcessingException error) { throw new IllegalStateException("Unable to serialize relation proposal", error); }
        var existing = relationProposals.findByProjectIdAndSuggestionId(projectId, proposal.id());
        if (existing.isPresent()) {
            if (existing.get().getProposalJson().equals(serialized)
                    && existing.get().getSourceFingerprint().equals(fingerprint)) return view(projectId, current);
            throw validation("RELATION_PROPOSAL_CONFLICT", proposal.id(), "Proposal identity is already used for different evidence");
        }
        relationProposals.save(new DomainRelationProposalEntity(projectId, proposal.id(), serialized,
                fingerprint, revision, LocalDateTime.now()));
        return view(projectId, current);
    }

    @Transactional(readOnly = true)
    public List<Version> versions(String projectId) {
        requireProject(projectId);
        return versions.findByProjectIdOrderByRevisionDesc(projectId).stream()
                .map(value -> new Version(value.getRevision(), hash(value.getCanonicalHash()), value.getSavedAt()))
                .toList();
    }

    @Transactional
    public WorkbenchDomainModelDto restore(String projectId, long revision, long expectedRevision) {
        requireProject(projectId);
        ProjectDomainModelVersionEntity selected = versions.findByProjectIdAndRevision(projectId, revision)
                .orElseThrow(() -> new NotFoundException("DomainModel revision " + revision + " was not found"));
        return saveInternal(projectId, expectedRevision, deserialize(selected));
    }

    @Transactional(readOnly = true)
    public Comparison compare(String projectId, long from, long to) {
        requireProject(projectId);
        DomainModel before = deserialize(versions.findByProjectIdAndRevision(projectId, from)
                .orElseThrow(() -> new NotFoundException("DomainModel revision " + from + " was not found")));
        DomainModel after = deserialize(versions.findByProjectIdAndRevision(projectId, to)
                .orElseThrow(() -> new NotFoundException("DomainModel revision " + to + " was not found")));
        List<Change> added = new ArrayList<>();
        List<Change> removed = new ArrayList<>();
        List<Change> changed = new ArrayList<>();
        compare("node", before.nodes(), after.nodes(), DomainNode::id, added, removed, changed);
        compare("relation", before.relations(), after.relations(), DomainRelation::id, added, removed, changed);
        compare("invariant", before.invariants(), after.invariants(), BusinessInvariant::id, added, removed, changed);
        compare("layout", new ArrayList<>(before.layout().entrySet()), new ArrayList<>(after.layout().entrySet()),
                Map.Entry::getKey, added, removed, changed);
        compare("excludedNode", before.excludedNodeIds(), after.excludedNodeIds(), DomainModel.ExcludedNode::id,
                added, removed, changed);
        Comparator<Change> order = Comparator.comparing(Change::targetType).thenComparing(Change::targetId);
        added.sort(order); removed.sort(order); changed.sort(order);
        return new Comparison(List.copyOf(added), List.copyOf(removed), List.copyOf(changed));
    }

    @Transactional
    public WorkbenchDomainModelDto decide(String projectId, String suggestionId, SuggestionRequest request) {
        requireProject(projectId);
        String action = request.action() == null ? "" : request.action().toLowerCase(Locale.ROOT);
        if (!List.of("accepted", "edited", "rejected").contains(action)) {
            throw validation("INVALID_SUGGESTION_ACTION", suggestionId,
                    "Suggestion action must be accepted, edited or rejected");
        }
        ProjectDomainModelVersionEntity current = latest(projectId);
        long revision = current == null ? 0 : current.getRevision();
        if (request.expectedRevision() != revision) throw new RevisionConflictException(revision);

        var existing = decisions.findByProjectIdAndSuggestionId(projectId, suggestionId);
        if (existing.isPresent()) {
            if (existing.get().getAction().equals(action)) return view(projectId, current);
            throw new RevisionConflictException(revision);
        }

        DomainModel model = current == null ? empty(projectId) : deserialize(current);
        WorkbenchDomainModelDto result;
        if (suggestionId.startsWith("node:")) {
            result = decideNode(projectId, suggestionId, action, request, model, revision);
        } else if (suggestionId.startsWith("invariant:")) {
            result = decideInvariant(projectId, suggestionId, action, request, model, revision);
        } else if (suggestionId.startsWith("suggestion:relation:")) {
            result = decideRelation(projectId, suggestionId, action, request, model, revision);
        } else {
            throw new NotFoundException("Suggestion was not found");
        }
        long decidedRevision = result.revision();
        decisions.save(new DomainSuggestionDecisionEntity(projectId, suggestionId, action,
                decidedRevision, LocalDateTime.now()));
        return read(projectId);
    }

    private WorkbenchDomainModelDto decideNode(String projectId, String suggestionId, String action,
                                                SuggestionRequest request, DomainModel model, long revision) {
        String nodeId = suggestionId.substring("node:".length());
        DomainNode selected = model.nodes().stream().filter(node -> node.id().equals(nodeId)
                && node.origin() == Origin.LLM).findFirst()
                .orElseThrow(() -> new NotFoundException("Suggestion was not found"));
        if (action.equals("accepted")) return view(projectId, latest(projectId));

        List<DomainNode> nodes = new ArrayList<>(model.nodes());
        if (action.equals("edited")) {
            DomainNode edited = request.editedNode();
            if (edited == null || !selected.id().equals(edited.id())) {
                throw validation("INVALID_EDIT", nodeId, "Edited node must preserve the suggestion id");
            }
            nodes.replaceAll(node -> node.id().equals(nodeId)
                    ? new DomainNode(edited.id(), edited.kind(), edited.name(), edited.properties(),
                    edited.evidence(), Origin.HUMAN, edited.confidence(), edited.tableName(),
                    edited.sourceDataset()) : node);
        } else {
            boolean referenced = model.relations().stream().anyMatch(relation -> relation.fromId().equals(nodeId)
                    || relation.toId().equals(nodeId))
                    || model.invariants().stream().anyMatch(invariant -> invariant.subjectId().equals(nodeId));
            if (referenced) throw validation("REFERENCED_NODE", nodeId,
                    "A referenced suggestion cannot be rejected until its relations and invariants are removed");
            nodes.removeIf(node -> node.id().equals(nodeId));
        }
        return saveInternal(projectId, revision, new DomainModel(model.schemaVersion(), model.projectId(),
                nodes, model.relations(), model.invariants(), retainLayout(model, nodes), retainExcluded(model, nodes)));
    }

    private WorkbenchDomainModelDto decideInvariant(String projectId, String suggestionId, String action,
                                                     SuggestionRequest request, DomainModel model, long revision) {
        String invariantId = suggestionId.substring("invariant:".length());
        BusinessInvariant selected = model.invariants().stream().filter(invariant -> invariant.id().equals(invariantId)
                && invariant.origin() == Origin.LLM).findFirst()
                .orElseThrow(() -> new NotFoundException("Suggestion was not found"));
        if (action.equals("accepted")) return view(projectId, latest(projectId));

        List<BusinessInvariant> invariants = new ArrayList<>(model.invariants());
        if (action.equals("edited")) {
            BusinessInvariant edited = request.editedInvariant();
            if (edited == null || !selected.id().equals(edited.id())) {
                throw validation("INVALID_EDIT", invariantId, "Edited invariant must preserve the suggestion id");
            }
            invariants.replaceAll(invariant -> invariant.id().equals(invariantId)
                    ? new BusinessInvariant(edited.id(), edited.subjectId(), edited.expression(), edited.evidence(),
                    Origin.HUMAN, edited.confidence()) : invariant);
        } else {
            invariants.removeIf(invariant -> invariant.id().equals(invariantId));
        }
        return saveInternal(projectId, revision, new DomainModel(model.schemaVersion(), model.projectId(),
                model.nodes(), model.relations(), invariants, model.layout(), model.excludedNodeIds()));
    }

    private WorkbenchDomainModelDto decideRelation(String projectId, String suggestionId, String action,
                                                    SuggestionRequest request, DomainModel model, long revision) {
        DomainRelationProposalEntity stored = relationProposals.findByProjectIdAndSuggestionId(projectId, suggestionId)
                .orElseThrow(() -> new NotFoundException("Relation suggestion was not found"));
        Proposal proposal = deserializeProposal(stored);
        if (!action.equals("rejected") && !stored.getSourceFingerprint().equals(sourceFingerprint(projectId, proposal.sourceSpans())))
            throw validation("STALE_RELATION_EVIDENCE", suggestionId, "COBOL source changed since the proposal was recorded");
        if (action.equals("rejected")) return view(projectId, latest(projectId));
        if (!hasNode(model, proposal.fromNodeId()) || !hasNode(model, proposal.toNodeId())
                || hasPair(model, proposal.fromNodeId(), proposal.toNodeId()))
            throw validation("INVALID_RELATION_TARGET", suggestionId, "Relation endpoints are missing or already linked");
        String relationId = "relation:llm:" + suggestionId.substring("suggestion:relation:".length());
        DomainRelation relation;
        if (action.equals("edited")) {
            relation = request.editedRelation();
            if (relation == null || !relationId.equals(relation.id())
                    || !proposal.fromNodeId().equals(relation.fromId())
                    || !proposal.toNodeId().equals(relation.toId()) || relation.foreignKey() != null)
                throw validation("INVALID_EDIT", suggestionId, "Edited relation must preserve its evidenced direction and cannot add an unverified foreign key");
        } else {
            relation = new DomainRelation(relationId, proposal.fromNodeId(), proposal.toNodeId(),
                    RelationKind.ASSOCIATES_WITH, sourceCardinality(proposal.cardinality()),
                    targetCardinality(proposal.cardinality()));
        }
        List<DomainRelation> relations = new ArrayList<>(model.relations());
        relations.add(relation);
        return saveInternal(projectId, revision, new DomainModel(model.schemaVersion(), model.projectId(),
                model.nodes(), relations, model.invariants(), model.layout(), model.excludedNodeIds()));
    }

    private Cardinality sourceCardinality(String value) {
        return switch (value) {
            case "MANY_TO_ONE", "MANY_TO_MANY" -> Cardinality.ZERO_OR_MORE;
            default -> Cardinality.ONE;
        };
    }

    private Cardinality targetCardinality(String value) {
        return switch (value) {
            case "ONE_TO_MANY", "MANY_TO_MANY" -> Cardinality.ZERO_OR_MORE;
            default -> Cardinality.ONE;
        };
    }

    private WorkbenchDomainModelDto saveInternal(String projectId, long expectedRevision, DomainModel candidate) {
        ProjectDomainModelVersionEntity current = latest(projectId);
        long currentRevision = current == null ? 0 : current.getRevision();
        if (expectedRevision != currentRevision) throw new RevisionConflictException(currentRevision);
        if (candidate == null || !projectId.equals(candidate.projectId())) {
            throw validation("PROJECT_SCOPE", projectId, "DomainModel projectId must match the request path");
        }
        DomainModel normalized;
        try {
            normalized = new DomainModel(candidate.schemaVersion(), candidate.projectId(), candidate.nodes(),
                    candidate.relations(), candidate.invariants(), candidate.layout(), candidate.excludedNodeIds());
        } catch (IllegalArgumentException | NullPointerException error) {
            throw validation("INVALID_MODEL", projectId, error.getMessage());
        }
        if (current != null && current.getCanonicalHash().equals(normalized.canonicalHash())) return view(projectId, current);
        long nextRevision = currentRevision + 1;
        try {
            ProjectDomainModelVersionEntity saved = versions.saveAndFlush(new ProjectDomainModelVersionEntity(
                    projectId, nextRevision, normalized.canonicalHash(), serialize(normalized), LocalDateTime.now()));
            return view(projectId, saved);
        } catch (DataIntegrityViolationException error) {
            long latestRevision = latest(projectId) == null ? currentRevision : latest(projectId).getRevision();
            throw new RevisionConflictException(latestRevision);
        }
    }

    private WorkbenchDomainModelDto view(String projectId, ProjectDomainModelVersionEntity entity) {
        DomainModel model = entity == null ? empty(projectId) : deserialize(entity);
        Map<String, DomainSuggestionDecisionEntity> decided = decisions.findByProjectId(projectId).stream()
                .collect(Collectors.toMap(DomainSuggestionDecisionEntity::getSuggestionId, Function.identity()));
        List<Suggestion> suggestions = new ArrayList<>();
        model.nodes().stream().filter(node -> node.origin() == Origin.LLM).forEach(node ->
                suggestions.add(suggestion("node:" + node.id(), "node", node.id(), node.name(), decided)));
        model.invariants().stream().filter(invariant -> invariant.origin() == Origin.LLM).forEach(invariant ->
                suggestions.add(suggestion("invariant:" + invariant.id(), "invariant", invariant.id(),
                        invariant.expression(), decided)));
        suggestions.sort(Comparator.comparing(Suggestion::id));
        List<RelationSuggestion> relationSuggestions = relationProposals.findByProjectId(projectId).stream()
                .sorted(Comparator.comparing(DomainRelationProposalEntity::getSuggestionId))
                .map(stored -> relationSuggestion(projectId, stored, decided.get(stored.getSuggestionId())))
                .toList();
        return new WorkbenchDomainModelDto(entity == null ? 0 : entity.getRevision(),
                hash(model.canonicalHash()), entity == null ? null : entity.getSavedAt(), model,
                diagnostics(model), List.copyOf(suggestions), relationSuggestions);
    }

    private RelationSuggestion relationSuggestion(String projectId, DomainRelationProposalEntity stored,
                                                  DomainSuggestionDecisionEntity decision) {
        Proposal proposal = deserializeProposal(stored);
        String status = decision == null ? "pending" : decision.getAction();
        if (decision == null && !isCurrentSource(projectId, stored, proposal)) status = "stale";
        return new RelationSuggestion(proposal.id(), proposal.fromNodeId(), proposal.toNodeId(),
                proposal.evidenceField(), proposal.cardinality(), proposal.rationale(), proposal.confidence(), proposal.sourceSpans(),
                proposal.sourceHash(), proposal.promptId(), proposal.schemaHash(), proposal.model(),
                proposal.modelRevision(), status, decision == null ? null : decision.getModelRevision(),
                decision == null ? null : decision.getDecidedAt());
    }

    private Suggestion suggestion(String id, String targetType, String targetId, String name,
                                  Map<String, DomainSuggestionDecisionEntity> decided) {
        DomainSuggestionDecisionEntity decision = decided.get(id);
        return new Suggestion(id, targetType, targetId, name,
                decision == null ? "pending" : decision.getAction(),
                decision == null ? null : decision.getModelRevision(),
                decision == null ? null : decision.getDecidedAt());
    }

    private List<Diagnostic> diagnostics(DomainModel model) {
        List<Diagnostic> result = new ArrayList<>();
        model.nodes().forEach(node -> {
            if (node.evidence().isEmpty()) result.add(new Diagnostic("warning", "MISSING_EVIDENCE", node.id(),
                    "Domain node has no source evidence"));
            if (node.confidence() < 0.5) result.add(new Diagnostic("warning", "LOW_CONFIDENCE", node.id(),
                    "Domain node confidence is below 50%"));
        });
        model.invariants().forEach(invariant -> {
            if (invariant.evidence().isEmpty()) result.add(new Diagnostic("warning", "MISSING_EVIDENCE", invariant.id(),
                    "Business invariant has no source evidence"));
        });
        return List.copyOf(result);
    }

    private <T> void compare(String type, List<T> beforeValues, List<T> afterValues, Function<T, String> id,
                             List<Change> added, List<Change> removed, List<Change> changed) {
        Map<String, T> before = beforeValues.stream().collect(Collectors.toMap(id, Function.identity(),
                (left, right) -> left, LinkedHashMap::new));
        Map<String, T> after = afterValues.stream().collect(Collectors.toMap(id, Function.identity(),
                (left, right) -> left, LinkedHashMap::new));
        after.forEach((key, value) -> {
            if (!before.containsKey(key)) added.add(new Change(type, key, null, value));
            else if (!value.equals(before.get(key))) changed.add(new Change(type, key, before.get(key), value));
        });
        before.forEach((key, value) -> {
            if (!after.containsKey(key)) removed.add(new Change(type, key, value, null));
        });
    }

    private ProjectDomainModelVersionEntity latest(String projectId) {
        return versions.findFirstByProjectIdOrderByRevisionDesc(projectId).orElse(null);
    }

    private DomainModel empty(String projectId) {
        return new DomainModel(DomainModel.SCHEMA_VERSION, projectId, List.of(), List.of(), List.of());
    }

    private Map<String, DomainModel.LayoutPosition> retainLayout(DomainModel model, List<DomainNode> nodes) {
        var ids = nodes.stream().map(DomainNode::id).collect(Collectors.toSet());
        return model.layout().entrySet().stream().filter(entry -> ids.contains(entry.getKey()))
                .collect(Collectors.toMap(Map.Entry::getKey, Map.Entry::getValue, (left, right) -> left, LinkedHashMap::new));
    }

    private List<DomainModel.ExcludedNode> retainExcluded(DomainModel model, List<DomainNode> nodes) {
        var ids = nodes.stream().map(DomainNode::id).collect(Collectors.toSet());
        return model.excludedNodeIds().stream().filter(entry -> ids.contains(entry.id())).toList();
    }

    private String serialize(DomainModel model) {
        try { return json.writeValueAsString(model); }
        catch (JsonProcessingException error) { throw new IllegalStateException("Unable to serialize DomainModel", error); }
    }

    private DomainModel deserialize(ProjectDomainModelVersionEntity entity) {
        try { return json.readValue(entity.getModelJson(), DomainModel.class); }
        catch (JsonProcessingException error) { throw new IllegalStateException("Unable to read DomainModel", error); }
    }

    private Proposal deserializeProposal(DomainRelationProposalEntity entity) {
        try { return json.readValue(entity.getProposalJson(), Proposal.class); }
        catch (JsonProcessingException error) { throw new IllegalStateException("Unable to read relation proposal", error); }
    }

    private boolean hasNode(DomainModel model, String nodeId) {
        return model.nodes().stream().anyMatch(node -> node.id().equals(nodeId));
    }

    private boolean hasPair(DomainModel model, String fromId, String toId) {
        return model.relations().stream().anyMatch(relation -> relation.fromId().equals(fromId)
                && relation.toId().equals(toId));
    }

    private boolean isCurrentSource(String projectId, DomainRelationProposalEntity stored, Proposal proposal) {
        try { return stored.getSourceFingerprint().equals(sourceFingerprint(projectId, proposal.sourceSpans())); }
        catch (ValidationException error) { return false; }
    }

    private String sourceFingerprint(String projectId, List<SourceSpan> spans) {
        Path root = Path.of(projects.findById(projectId).orElseThrow(
                () -> new NotFoundException("Project was not found")).getWorkspacePath()).toAbsolutePath().normalize();
        StringBuilder content = new StringBuilder();
        for (String sourcePath : spans.stream().map(SourceSpan::path).distinct().sorted().toList()) {
            Path file = root.resolve(sourcePath).normalize();
            if (!file.startsWith(root) || !Files.isRegularFile(file))
                throw validation("MISSING_RELATION_SOURCE", sourcePath, "Source file is missing or outside the project");
            try {
                if (!file.toRealPath().startsWith(root.toRealPath()))
                    throw validation("MISSING_RELATION_SOURCE", sourcePath, "Source file is outside the project");
                content.append(sourcePath).append(':').append(sha256(Files.readAllBytes(file))).append('\n');
            }
            catch (IOException error) { throw validation("UNREADABLE_RELATION_SOURCE", sourcePath, "Source file could not be read"); }
        }
        return sha256(content.toString().getBytes(StandardCharsets.UTF_8));
    }

    private String sha256(byte[] value) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value)); }
        catch (NoSuchAlgorithmException error) { throw new IllegalStateException(error); }
    }

    private String hash(String value) { return "sha256:" + value; }

    private void requireProject(String projectId) {
        if (!projects.existsById(projectId)) throw new NotFoundException("Project was not found");
    }

    private ValidationException validation(String code, String targetId, String message) {
        return new ValidationException(List.of(new Diagnostic("error", code, targetId, message)));
    }

    public static final class RevisionConflictException extends RuntimeException {
        private final long currentRevision;
        public RevisionConflictException(long currentRevision) {
            super("Expected revision does not match the current DomainModel revision");
            this.currentRevision = currentRevision;
        }
        public long currentRevision() { return currentRevision; }
    }

    public static final class ValidationException extends RuntimeException {
        private final List<Diagnostic> diagnostics;
        public ValidationException(List<Diagnostic> diagnostics) {
            super("DomainModel validation failed");
            this.diagnostics = List.copyOf(diagnostics);
        }
        public List<Diagnostic> diagnostics() { return diagnostics; }
    }

    public static final class NotFoundException extends RuntimeException {
        public NotFoundException(String message) { super(message); }
    }
}
