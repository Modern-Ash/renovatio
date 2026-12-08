package org.modernash.renovatio.provider.cobol.translation;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.modernash.renovatio.cobol.ir.annotated.AnnotatedCobolContext;
import org.modernash.renovatio.cobol.ir.annotated.AnnotatedCobolModel;
import org.modernash.renovatio.cobol.ir.annotated.AnnotatedIdentity;
import org.modernash.renovatio.cobol.ir.annotated.AnnotationProvenance;
import org.modernash.renovatio.cobol.ir.annotated.AnnotationReview;
import org.modernash.renovatio.cobol.ir.annotated.CobolAnnotation;
import org.modernash.renovatio.cobol.ir.annotated.DataIntentPayload;
import org.modernash.renovatio.semantic.ir.SemanticProgram;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.*;

class CobolSemanticProjectorTest {
    private final CobolIntermediateModelService models = new CobolIntermediateModelService();
    private final CobolSemanticProjector projector = new CobolSemanticProjector();

    @Test
    void projectsAcceptedDataIntentAndNeutralTypesDeterministically() throws Exception {
        Path fixture = fixture("data-intent-redefines");
        Path source = fixture.resolve("input.cob");
        byte[] bytes = Files.readAllBytes(source);
        var model = models.parse(Files.readString(source));
        var resolution = new AnnotatedContextResolver(new ObjectMapper()).resolve(
                new AnnotatedContextResolver.Request(Optional.empty(),
                        Optional.of(fixture.resolve("data-intent-redefines.annotated.json")), source), model);
        assertTrue(resolution.context().isPresent());

        SemanticProgram first = projector.project(model, "fixtures/data-intent-redefines/input.cob", bytes,
                Optional.of("IBM"), resolution.context());
        SemanticProgram second = projector.project(model, "fixtures/data-intent-redefines/input.cob", bytes,
                Optional.of("IBM"), resolution.context());

        assertEquals(first, second);
        assertFalse(first.types().isEmpty());
        assertEquals(1, first.dataIntents().size());
        assertEquals(SemanticProgram.IntentKind.OVERLAPPING_STORAGE,
                first.dataIntents().get(0).intentKind());
        assertTrue(first.types().stream().map(type -> type.header().id()).toList()
                .contains(first.dataIntents().get(0).subjectNodeId()));
        assertNotEquals(resolution.context().orElseThrow().sidecar().annotations().get(0).nodeId(),
                first.dataIntents().get(0).subjectNodeId());
        assertEquals(first.dataIntents().get(0).evidenceId(),
                first.dataIntents().get(0).header().semanticRole().substring("data-intent:".length()));
    }

    @Test
    void projectsControlFlowWithoutTargetNames() throws Exception {
        Path source = fixture("move-numeric").resolve("input.cob");
        byte[] bytes = Files.readAllBytes(source);
        var model = models.parse(Files.readString(source));
        SemanticProgram program = projector.project(model, "fixtures/move-numeric/input.cob", bytes,
                Optional.empty(), Optional.empty());
        assertEquals("1", program.schemaVersion());
        assertTrue(program.sourceProvenance().parentEvidenceHashes().size() >= 1);
        assertTrue(program.types().stream().noneMatch(type -> type.symbol().contains("java")));
    }

    @Test
    void projectsCicsCommandsAsTransactionIo() {
        String source = """
                IDENTIFICATION DIVISION.
                PROGRAM-ID. CICSAPP.
                PROCEDURE DIVISION.
                MAIN.
                    EXEC CICS LINK PROGRAM('BACKEND') END-EXEC.
                """;
        SemanticProgram program = projector.project(models.parse(source), "cicsapp.cob", source.getBytes(),
                Optional.empty(), Optional.empty());

        assertTrue(program.ioOperations().stream().anyMatch(operation ->
                operation.ioKind() == SemanticProgram.IoKind.TRANSACTION
                        && operation.operation().equals("LINK")));
    }

    @Test
    void projectsMoveAndComputeDataAccessesAndKeepsUnknownReferencesResidual() {
        String source = """
                IDENTIFICATION DIVISION.
                PROGRAM-ID. ACCESS.
                DATA DIVISION.
                WORKING-STORAGE SECTION.
                01 SOURCE PIC 9(4).
                01 TARGET PIC 9(4).
                PROCEDURE DIVISION.
                MAIN.
                    MOVE SOURCE TO TARGET.
                    COMPUTE TARGET = SOURCE + UNKNOWN-VALUE.
                """;
        var model = models.parse(source);

        SemanticProgram program = projector.project(model, "access.cob", source.getBytes(),
                Optional.empty(), Optional.empty());

        assertTrue(program.sideEffects().stream().anyMatch(effect ->
                effect.effectKind() == SemanticProgram.EffectKind.STATE_READ
                        && effect.description().equals("READ SOURCE")));
        assertTrue(program.sideEffects().stream().anyMatch(effect ->
                effect.effectKind() == SemanticProgram.EffectKind.STATE_WRITE
                        && effect.description().equals("WRITE TARGET")));
        assertTrue(program.unclassifiedDataAccesses().stream().anyMatch(access ->
                access.subject().equals("UNKNOWN-VALUE") && access.observedOperation().equals("READ")));
        assertTrue(program.fieldFlows().isEmpty());
        var relationProgram = projector.projectForRelationSuggestions(model, "access.cob", source.getBytes(),
                Optional.empty(), Optional.empty());
        assertEquals(1, relationProgram.fieldFlows().size());
        var flow = relationProgram.fieldFlows().get(0);
        assertEquals(9, flow.header().sourceSpan().startLine());
        assertEquals("SOURCE", program.types().stream().filter(type -> type.header().id().equals(flow.sourceTypeId()))
                .findFirst().orElseThrow().symbol());
        assertEquals("TARGET", program.types().stream().filter(type -> type.header().id().equals(flow.targetTypeId()))
                .findFirst().orElseThrow().symbol());
    }

    @Test
    void provenanceIncludesOnlyAnnotationsThatProducedAcceptedSemanticIntent() throws Exception {
        Path fixture = fixture("data-intent-redefines");
        Path source = fixture.resolve("input.cob");
        byte[] bytes = Files.readAllBytes(source);
        var model = models.parse(Files.readString(source));
        var resolution = new AnnotatedContextResolver(new ObjectMapper()).resolve(
                new AnnotatedContextResolver.Request(Optional.empty(),
                        Optional.of(fixture.resolve("data-intent-redefines.annotated.json")), source), model);
        AnnotatedCobolContext acceptedContext = resolution.context().orElseThrow();
        CobolAnnotation accepted = acceptedContext.sidecar().annotations().get(0);
        String proposedId = "0".repeat(64);
        CobolAnnotation proposed = new CobolAnnotation(proposedId, accepted.nodeId(), accepted.nodeKind(),
                accepted.annotationFamily(), accepted.payload(), accepted.confidence(), accepted.provenance(),
                new AnnotationReview(AnnotationReview.ReviewState.PROPOSED, null, null, null));
        List<CobolAnnotation> annotations = new ArrayList<>(acceptedContext.sidecar().annotations());
        annotations.add(proposed);
        AnnotatedCobolModel sidecar = new AnnotatedCobolModel(acceptedContext.sidecar().schemaVersion(),
                acceptedContext.sidecar().baseIrVersion(), acceptedContext.sidecar().baseIrHash(), annotations);

        SemanticProgram program = projector.project(model, "fixtures/data-intent-redefines/input.cob", bytes,
                Optional.of("IBM"), Optional.of(new AnnotatedCobolContext(model, sidecar)));

        assertTrue(program.sourceProvenance().parentEvidenceHashes().contains(accepted.annotationId()));
        assertTrue(program.sourceProvenance().parentEvidenceHashes().contains(accepted.provenance().outputHash()));
        assertFalse(program.sourceProvenance().parentEvidenceHashes().contains(proposedId));
        assertEquals(3, program.sourceProvenance().parentEvidenceHashes().size());
    }

    @Test
    void provenanceChangesWhenAcceptedAnnotationOutputChanges() throws Exception {
        Path fixture = fixture("data-intent-redefines");
        Path source = fixture.resolve("input.cob");
        byte[] bytes = Files.readAllBytes(source);
        var model = models.parse(Files.readString(source));
        var resolution = new AnnotatedContextResolver(new ObjectMapper()).resolve(
                new AnnotatedContextResolver.Request(Optional.empty(),
                        Optional.of(fixture.resolve("data-intent-redefines.annotated.json")), source), model);
        AnnotatedCobolContext originalContext = resolution.context().orElseThrow();
        CobolAnnotation original = originalContext.sidecar().annotations().get(0);
        DataIntentPayload originalPayload = (DataIntentPayload) original.payload();
        DataIntentPayload revisedPayload = new DataIntentPayload(originalPayload.construction(),
                originalPayload.interpretation() + " revised", originalPayload.assumptions());
        AnnotationProvenance provenance = original.provenance();
        AnnotationProvenance revisedProvenance = new AnnotationProvenance(provenance.provider(), provenance.model(),
                provenance.promptId(), provenance.promptVersion(), provenance.outputSchemaVersion(),
                provenance.inputHash(), AnnotatedIdentity.outputHash(original.annotationFamily(), revisedPayload,
                        original.confidence()), provenance.toolRunRef(), provenance.cacheDisposition());
        CobolAnnotation revised = new CobolAnnotation(original.annotationId(), original.nodeId(), original.nodeKind(),
                original.annotationFamily(), revisedPayload, original.confidence(), revisedProvenance,
                original.review());
        assertEquals(original.annotationId(),
                AnnotatedIdentity.annotationId(revised.nodeId(), revised.annotationFamily(), revised.provenance()));
        AnnotatedCobolModel revisedSidecar = new AnnotatedCobolModel(originalContext.sidecar().schemaVersion(),
                originalContext.sidecar().baseIrVersion(), originalContext.sidecar().baseIrHash(), List.of(revised));

        SemanticProgram originalProgram = projector.project(model, "fixtures/data-intent-redefines/input.cob", bytes,
                Optional.of("IBM"), Optional.of(originalContext));
        SemanticProgram revisedProgram = projector.project(model, "fixtures/data-intent-redefines/input.cob", bytes,
                Optional.of("IBM"), Optional.of(new AnnotatedCobolContext(model, revisedSidecar)));

        assertEquals(originalProgram.dataIntents().get(0).evidenceId(),
                revisedProgram.dataIntents().get(0).evidenceId());
        assertNotEquals(originalProgram.dataIntents(), revisedProgram.dataIntents());
        assertNotEquals(originalProgram.sourceProvenance().parentEvidenceHashes(),
                revisedProgram.sourceProvenance().parentEvidenceHashes());
        assertTrue(originalProgram.sourceProvenance().parentEvidenceHashes()
                .contains(original.provenance().outputHash()));
        assertTrue(revisedProgram.sourceProvenance().parentEvidenceHashes()
                .contains(revised.provenance().outputHash()));
    }

    @Test
    void classifiesDb2DirectionsWithoutTreatingCursorOperationsAsWrites() {
        String source = """
                IDENTIFICATION DIVISION.
                PROGRAM-ID. SQLDIRECTION.
                PROCEDURE DIVISION.
                MAIN.
                    EXEC SQL SELECT COL FROM TAB END-EXEC.
                    EXEC SQL FETCH CURSOR-A INTO :VALUE-A END-EXEC.
                    EXEC SQL DECLARE CURSOR-A CURSOR FOR SELECT COL FROM TAB END-EXEC.
                    EXEC SQL OPEN CURSOR-A END-EXEC.
                    EXEC SQL CLOSE CURSOR-A END-EXEC.
                    EXEC SQL UPDATE TAB SET COL = 1 END-EXEC.
                """;
        var model = models.parse(source);

        SemanticProgram program = projector.project(model, "sql-direction.cob", source.getBytes(),
                Optional.empty(), Optional.empty());
        Map<String, SemanticProgram.Direction> directions = program.ioOperations().stream()
                .collect(Collectors.toMap(SemanticProgram.IoOperation::operation,
                        SemanticProgram.IoOperation::direction));

        assertEquals(SemanticProgram.Direction.READ, directions.get("SELECT"));
        assertEquals(SemanticProgram.Direction.READ, directions.get("FETCH"));
        assertEquals(SemanticProgram.Direction.UNKNOWN, directions.get("DECLARE"));
        assertEquals(SemanticProgram.Direction.UNKNOWN, directions.get("OPEN"));
        assertEquals(SemanticProgram.Direction.UNKNOWN, directions.get("CLOSE"));
        assertEquals(SemanticProgram.Direction.WRITE, directions.get("UPDATE"));
    }

    @Test
    void projectsDb2ResourceReferencesOnlyWhenStatementNamesPhysicalTable() {
        String source = """
                IDENTIFICATION DIVISION.
                PROGRAM-ID. SQLRESOURCE.
                PROCEDURE DIVISION.
                MAIN.
                    EXEC SQL SELECT COL FROM CUSTOMER_TABLE END-EXEC.
                    EXEC SQL SELECT COL INTO :HOST-VALUE FROM ACCOUNT_TABLE WHERE ID = :HOST-ID END-EXEC.
                    EXEC SQL INSERT INTO POLICY_TABLE (COL) VALUES (1) END-EXEC.
                    EXEC SQL UPDATE CLAIM_TABLE SET COL = 1 END-EXEC.
                    EXEC SQL DELETE FROM PAYMENT_TABLE WHERE COL = 1 END-EXEC.
                    EXEC SQL DECLARE CURSOR-A CURSOR FOR SELECT COL FROM CURSOR_TABLE END-EXEC.
                    EXEC SQL FETCH CURSOR-A INTO :VALUE-A END-EXEC.
                    EXEC SQL OPEN CURSOR-A END-EXEC.
                    EXEC SQL CLOSE CURSOR-A END-EXEC.
                """;
        var model = models.parse(source);

        SemanticProgram program = projector.project(model, "sql-resource.cob", source.getBytes(),
                Optional.empty(), Optional.empty());
        Map<String, List<Optional<String>>> resources = program.ioOperations().stream()
                .collect(Collectors.groupingBy(SemanticProgram.IoOperation::operation,
                        Collectors.mapping(SemanticProgram.IoOperation::resourceReference, Collectors.toList())));

        assertTrue(resources.get("SELECT").contains(Optional.of("CUSTOMER_TABLE")));
        assertTrue(resources.get("SELECT").contains(Optional.of("ACCOUNT_TABLE")));
        assertTrue(resources.get("INSERT").contains(Optional.of("POLICY_TABLE")));
        assertTrue(resources.get("UPDATE").contains(Optional.of("CLAIM_TABLE")));
        assertTrue(resources.get("DELETE").contains(Optional.of("PAYMENT_TABLE")));
        assertTrue(resources.get("DECLARE").contains(Optional.of("CURSOR_TABLE")));
        assertEquals(List.of(Optional.empty()), resources.get("FETCH"));
        assertEquals(List.of(Optional.empty()), resources.get("OPEN"));
        assertEquals(List.of(Optional.empty()), resources.get("CLOSE"));
    }

    @Test
    void projectsOpenAndCloseWithoutInventingReadDirectionOrResource() {
        String source = """
                IDENTIFICATION DIVISION.
                PROGRAM-ID. FILEDIRECTION.
                PROCEDURE DIVISION.
                MAIN.
                    OPEN OUTPUT REPORT-FILE.
                    CLOSE REPORT-FILE.
                    READ INPUT-FILE.
                    WRITE REPORT-FILE.
                """;
        var model = models.parse(source);

        SemanticProgram program = projector.project(model, "file-direction.cob", source.getBytes(),
                Optional.empty(), Optional.empty());
        Map<String, SemanticProgram.IoOperation> operations = program.ioOperations().stream()
                .collect(Collectors.toMap(SemanticProgram.IoOperation::operation, operation -> operation));

        assertEquals(SemanticProgram.Direction.UNKNOWN, operations.get("OPEN").direction());
        assertEquals(Optional.of("REPORT-FILE"), operations.get("OPEN").resourceReference());
        assertEquals(SemanticProgram.Direction.UNKNOWN, operations.get("CLOSE").direction());
        assertEquals(Optional.of("REPORT-FILE"), operations.get("CLOSE").resourceReference());
        assertEquals(SemanticProgram.Direction.READ, operations.get("READ").direction());
        assertEquals(SemanticProgram.Direction.WRITE, operations.get("WRITE").direction());
    }

    private static Path fixture(String id) throws Exception {
        return Path.of(CobolSemanticProjectorTest.class.getResource("/characterization/" + id).toURI());
    }
}
