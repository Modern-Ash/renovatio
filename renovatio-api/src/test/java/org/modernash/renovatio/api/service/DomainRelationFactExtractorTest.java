package org.modernash.renovatio.api.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.modernash.renovatio.domain.model.DomainModel;
import org.modernash.renovatio.semantic.ir.SemanticProgram;
import org.modernash.renovatio.semantic.ir.SourceProvenance;
import org.modernash.renovatio.semantic.ir.SourceSpan;
import org.modernash.renovatio.llm.cache.CacheKey;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Optional;
import java.util.OptionalInt;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class DomainRelationFactExtractorTest {
    @TempDir Path root;

    @Test
    void buildsPairScopedFactsAndInvalidatesHashWhenCopybookChanges() throws Exception {
        Files.writeString(root.resolve("PROGRAM.cbl"), "       MOVE XREF-ACCT-ID TO ACCT-ID.\n");
        Files.writeString(root.resolve("RECORDS.cpy"), "       05 XREF-ACCT-ID PIC X.\n");
        var xrefField = type("XREF-ACCT-ID", "RECORDS.cpy", List.of());
        var xrefRecord = type("XREF-RECORD", "PROGRAM.cbl", List.of(xrefField.header().id()));
        var accountKey = type("ACCT-ID", "PROGRAM.cbl", List.of());
        var accountRecord = type("ACCOUNT-RECORD", "PROGRAM.cbl", List.of(accountKey.header().id()));
        var xref = file("XREF-FILE", "XREF-RECORD", "XREF-ACCT-ID");
        var account = file("ACCOUNT-FILE", "ACCOUNT-RECORD", "ACCT-ID");
        var flow = new SemanticProgram.FieldFlow(header(SemanticProgram.NodeKind.FIELD_FLOW, "move", "PROGRAM.cbl"),
                xrefField.header().id(), accountKey.header().id());
        var program = new SemanticProgram("1", header(SemanticProgram.NodeKind.PROGRAM, "program", "PROGRAM.cbl"),
                "TEST", new SourceProvenance("PROGRAM.cbl", CacheKey.sha256(Files.readAllBytes(root.resolve("PROGRAM.cbl"))), "COBOL", Optional.empty(), List.of()),
                List.of(xrefField, xrefRecord, accountKey, accountRecord), List.of(), List.of(),
                List.of(xref, account), new SemanticProgram.ControlFlow(Optional.empty(), List.of(), List.of()),
                List.of(), List.of(flow));
        var model = new DomainModel("1", "project", List.of(
                new DomainModel.DomainNode("xref", DomainModel.Kind.REPOSITORY, "XREF-FILE", List.of(), DomainModel.Origin.DETERMINISTIC, 1),
                new DomainModel.DomainNode("account", DomainModel.Kind.REPOSITORY, "ACCOUNT-FILE", List.of(), DomainModel.Origin.DETERMINISTIC, 1)), List.of(), List.of());
        var extractor = new DomainRelationFactExtractor(new ObjectMapper());
        var first = extractor.extract(root, List.of(program), model);
        assertThat(first).hasSize(1);
        assertThat(first.get(0).input().path("facts")).hasSize(3);
        assertThat(first.get(0).evidence().dependencies()).extracting(value -> value.path()).contains("RECORDS.cpy");
        String sourceHash = first.get(0).evidence().sourceHash();
        Files.writeString(root.resolve("RECORDS.cpy"), "       05 XREF-ACCT-ID PIC X(2).\n");
        assertThat(extractor.extract(root, List.of(program), model).get(0).evidence().sourceHash()).isNotEqualTo(sourceHash);
        var linked = new DomainModel("1", "project", model.nodes(), List.of(new DomainModel.DomainRelation(
                "existing", "xref", "account", DomainModel.RelationKind.ASSOCIATES_WITH,
                DomainModel.Cardinality.ONE, DomainModel.Cardinality.ONE)), List.of());
        assertThat(extractor.extract(root, List.of(program), linked)).isEmpty();
        var shadowField = new SemanticProgram.SemanticType(
                header(SemanticProgram.NodeKind.TYPE, "working-storage-XREF-ACCT-ID", "PROGRAM.cbl"),
                "XREF-ACCT-ID", SemanticProgram.TypeKind.TEXT, SemanticProgram.Signedness.UNKNOWN,
                OptionalInt.empty(), OptionalInt.empty(), OptionalInt.empty(), OptionalInt.empty(), List.of());
        var unrelatedFlow = new SemanticProgram.FieldFlow(
                header(SemanticProgram.NodeKind.FIELD_FLOW, "unrelated-move", "PROGRAM.cbl"),
                shadowField.header().id(), accountKey.header().id());
        var unrelatedProgram = new SemanticProgram("1", program.header(), "TEST", program.sourceProvenance(),
                List.of(xrefField, xrefRecord, accountKey, accountRecord, shadowField), List.of(), List.of(),
                List.of(xref, account), program.controlFlow(), List.of(), List.of(unrelatedFlow));
        assertThat(extractor.extract(root, List.of(unrelatedProgram), model)).isEmpty();
        var samePhysicalAccount = new SemanticProgram.IoOperation(account.header(), account.ioKind(),
                account.operation(), account.resourceReference(), account.direction(), account.sideEffectIds(),
                account.boundRecordSymbol(), account.keyFieldSymbols(), Optional.of("XREF-FILE"));
        var samePhysicalProgram = new SemanticProgram("1", program.header(), "TEST", program.sourceProvenance(),
                program.types(), List.of(), List.of(), List.of(xref, samePhysicalAccount),
                program.controlFlow(), List.of(), List.of(flow));
        assertThat(extractor.extract(root, List.of(samePhysicalProgram), model)).isEmpty();
        Files.writeString(root.resolve("PROGRAM.cbl"), "       MOVE OTHER TO ACCT-ID.\n");
        assertThatThrownBy(() -> extractor.extract(root, List.of(program), model))
                .isInstanceOf(java.io.IOException.class);
    }

    private SemanticProgram.SemanticType type(String symbol, String path, List<String> members) {
        return new SemanticProgram.SemanticType(header(SemanticProgram.NodeKind.TYPE, symbol, path), symbol,
                members.isEmpty() ? SemanticProgram.TypeKind.TEXT : SemanticProgram.TypeKind.GROUP,
                SemanticProgram.Signedness.UNKNOWN, OptionalInt.empty(), OptionalInt.empty(),
                OptionalInt.empty(), OptionalInt.empty(), members);
    }

    private SemanticProgram.IoOperation file(String name, String record, String key) {
        return new SemanticProgram.IoOperation(header(SemanticProgram.NodeKind.IO_OPERATION, name, "PROGRAM.cbl"),
                SemanticProgram.IoKind.FILE, "READ", Optional.of(name), SemanticProgram.Direction.READ,
                List.of(), Optional.of(record), List.of(key), Optional.of(name));
    }

    private SemanticProgram.Header header(SemanticProgram.NodeKind kind, String role, String path) {
        return SemanticProgram.Header.create("TEST", kind, role, new SourceSpan(path, 1, 1, 1, 40));
    }
}
