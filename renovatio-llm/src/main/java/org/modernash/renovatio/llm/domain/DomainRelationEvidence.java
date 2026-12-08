package org.modernash.renovatio.llm.domain;

import java.nio.file.Path;
import java.util.List;
import java.util.Objects;

/** Parser-owned coordinates accompanying a COBOL entity/relation prompt. */
public record DomainRelationEvidence(String sourceHash, List<FileFact> files, List<MoveFact> moves,
                                     List<SourceSpan> dependencies) {
    public DomainRelationEvidence(String sourceHash, List<FileFact> files, List<MoveFact> moves) {
        this(sourceHash, files, moves, List.of());
    }

    public DomainRelationEvidence {
        if (sourceHash == null || !sourceHash.matches("[0-9a-f]{64}"))
            throw new IllegalArgumentException("sourceHash must be lowercase SHA-256");
        files = List.copyOf(Objects.requireNonNull(files, "files"));
        moves = List.copyOf(Objects.requireNonNull(moves, "moves"));
        dependencies = List.copyOf(Objects.requireNonNull(dependencies, "dependencies"));
    }

    public record SourceSpan(String path, int startLine, int endLine) {
        public SourceSpan {
            if (path == null || path.isBlank() || Path.of(path).isAbsolute()
                    || path.replace('\\', '/').startsWith("../")
                    || path.replace('\\', '/').contains("/../")
                    || startLine < 1 || endLine < startLine)
                throw new IllegalArgumentException("invalid source span");
        }

        public String sourceRef() {
            return path + ":" + startLine;
        }
    }

    public record FileFact(int factIndex, String fd, String nodeId, SourceSpan span) {
        public FileFact {
            if (factIndex < 0 || fd == null || fd.isBlank() || nodeId == null || nodeId.isBlank())
                throw new IllegalArgumentException("invalid file fact");
            Objects.requireNonNull(span, "span");
        }
    }

    public record MoveFact(int factIndex, String source, String target, SourceSpan span) {
        public MoveFact {
            if (factIndex < 0 || source == null || source.isBlank()
                    || target == null || target.isBlank())
                throw new IllegalArgumentException("invalid move fact");
            Objects.requireNonNull(span, "span");
        }
    }
}
