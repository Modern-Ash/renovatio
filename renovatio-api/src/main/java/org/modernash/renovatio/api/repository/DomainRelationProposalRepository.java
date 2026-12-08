package org.modernash.renovatio.api.repository;

import java.util.List;
import java.util.Optional;
import org.modernash.renovatio.api.entity.DomainRelationProposalEntity;
import org.springframework.data.jpa.repository.JpaRepository;

public interface DomainRelationProposalRepository extends JpaRepository<DomainRelationProposalEntity, String> {
    List<DomainRelationProposalEntity> findByProjectId(String projectId);
    Optional<DomainRelationProposalEntity> findByProjectIdAndSuggestionId(String projectId, String suggestionId);
}
