package org.modernash.renovatio.api.dto;

import java.time.LocalDateTime;
import java.util.List;
import org.modernash.renovatio.domain.model.DomainModel;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence.SourceSpan;

public record WorkbenchDomainModelDto(long revision, String canonicalHash, LocalDateTime savedAt,
                                      DomainModel model, List<Diagnostic> diagnostics,
                                      List<Suggestion> suggestions, List<RelationSuggestion> relationSuggestions) {
    public record Diagnostic(String severity, String code, String targetId, String message) { }
    public record Suggestion(String id, String targetType, String targetId, String name,
                             String status, Long decidedRevision, LocalDateTime decidedAt) { }
    public record RelationSuggestion(String id, String fromNodeId, String toNodeId, String evidenceField, String cardinality,
                                     String rationale, double confidence, List<SourceSpan> sourceSpans,
                                     String sourceHash, String promptId, String schemaHash,
                                     String model, String modelRevision, String status,
                                     Long decidedRevision, LocalDateTime decidedAt) { }
    public record SaveRequest(long expectedRevision, DomainModel model) { }
    public record RestoreRequest(long expectedRevision) { }
    public record Version(long revision, String canonicalHash, LocalDateTime savedAt) { }
    public record Comparison(List<Change> added, List<Change> removed, List<Change> changed) { }
    public record Change(String targetType, String targetId, Object beforeValue, Object afterValue) { }
    public record SuggestionRequest(String action, long expectedRevision,
                                    DomainModel.DomainNode editedNode,
                                    DomainModel.BusinessInvariant editedInvariant,
                                    DomainModel.DomainRelation editedRelation) {
        public SuggestionRequest(String action, long expectedRevision, DomainModel.DomainNode editedNode,
                                 DomainModel.BusinessInvariant editedInvariant) {
            this(action, expectedRevision, editedNode, editedInvariant, null);
        }
    }
    public record ErrorResponse(String code, String message, List<Diagnostic> diagnostics) { }
}
