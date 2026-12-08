package org.modernash.renovatio.api.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.LocalDateTime;

/** Immutable, review-only relation proposal accepted from the governed LLM boundary. */
@Entity
@Table(name = "domain_relation_proposals")
public class DomainRelationProposalEntity {
    @Id
    @Column(nullable = false, length = 768)
    private String id;

    @Column(name = "project_id", nullable = false)
    private String projectId;

    @Column(name = "suggestion_id", nullable = false, length = 512)
    private String suggestionId;

    @Column(name = "proposal_json", nullable = false, columnDefinition = "TEXT")
    private String proposalJson;

    @Column(name = "source_fingerprint", nullable = false, length = 64)
    private String sourceFingerprint;

    @Column(name = "base_revision", nullable = false)
    private long baseRevision;

    @Column(name = "created_at", nullable = false)
    private LocalDateTime createdAt;

    protected DomainRelationProposalEntity() { }

    public DomainRelationProposalEntity(String projectId, String suggestionId, String proposalJson,
                                        String sourceFingerprint, long baseRevision, LocalDateTime createdAt) {
        this.id = projectId + "::" + suggestionId;
        this.projectId = projectId;
        this.suggestionId = suggestionId;
        this.proposalJson = proposalJson;
        this.sourceFingerprint = sourceFingerprint;
        this.baseRevision = baseRevision;
        this.createdAt = createdAt;
    }

    public String getSuggestionId() { return suggestionId; }
    public String getProposalJson() { return proposalJson; }
    public String getSourceFingerprint() { return sourceFingerprint; }
    public long getBaseRevision() { return baseRevision; }
    public LocalDateTime getCreatedAt() { return createdAt; }
}
