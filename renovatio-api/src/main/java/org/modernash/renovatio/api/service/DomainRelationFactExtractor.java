package org.modernash.renovatio.api.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.modernash.renovatio.domain.model.DomainModel;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence.FileFact;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence.MoveFact;
import org.modernash.renovatio.llm.domain.DomainRelationEvidence.SourceSpan;
import org.modernash.renovatio.semantic.ir.SemanticProgram;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/** Builds parser-owned, pair-scoped facts for the optional relation prompt. */
final class DomainRelationFactExtractor {
    private final ObjectMapper json;

    DomainRelationFactExtractor(ObjectMapper json) { this.json = json; }

    List<Candidate> extract(Path root, List<SemanticProgram> programs, DomainModel model) throws IOException {
        Map<String, DomainModel.DomainNode> nodesByName = new HashMap<>();
        Set<String> ambiguousNames = new HashSet<>();
        model.nodes().forEach(node -> {
            String name = node.name().toUpperCase(Locale.ROOT);
            if (nodesByName.putIfAbsent(name, node) != null) ambiguousNames.add(name);
        });
        List<Candidate> candidates = new ArrayList<>();
        Set<String> seenPairs = new HashSet<>();
        for (SemanticProgram program : programs) {
            Path analyzedFile = root.resolve(program.sourceProvenance().sourcePath()).normalize();
            if (!analyzedFile.startsWith(root) || !Files.isRegularFile(analyzedFile)
                    || !analyzedFile.toRealPath().startsWith(root.toRealPath())
                    || !sha256(Files.readAllBytes(analyzedFile)).equals(program.sourceProvenance().contentSha256()))
                throw new IOException("COBOL source changed after semantic analysis");
            Map<String, SemanticProgram.SemanticType> types = new HashMap<>();
            program.types().forEach(type -> types.put(type.header().id(), type));
            List<FileSource> files = new ArrayList<>();
            for (SemanticProgram.IoOperation io : program.ioOperations()) {
                if (io.ioKind() != SemanticProgram.IoKind.FILE || io.resourceReference().isEmpty()
                        || io.boundRecordSymbol().isEmpty()) continue;
                String name = io.resourceReference().orElseThrow().toUpperCase(Locale.ROOT);
                if (ambiguousNames.contains(name)) continue;
                DomainModel.DomainNode node = nodesByName.get(name);
                if (node == null) continue;
                List<SemanticProgram.SemanticType> fields = new ArrayList<>(recordFields(types, io.boundRecordSymbol().orElseThrow()));
                if (fields.isEmpty()) continue;
                String key = io.keyFieldSymbols().isEmpty() ? "" : io.keyFieldSymbols().get(0);
                if (!key.isBlank() && fields.stream().noneMatch(type -> type.symbol().equalsIgnoreCase(key))) {
                    List<SemanticProgram.SemanticType> keyTypes = types.values().stream()
                            .filter(type -> type.symbol().equalsIgnoreCase(key)).toList();
                    if (keyTypes.size() == 1) fields.add(keyTypes.get(0));
                }
                files.add(new FileSource(io, node.id(), fields, key));
            }
            for (FileSource from : files) for (FileSource to : files) {
                if (from == to || from.nodeId.equals(to.nodeId) || to.key.isBlank()
                        || (from.io.assignTarget().isPresent() && to.io.assignTarget().isPresent()
                            && from.io.assignTarget().orElseThrow().equalsIgnoreCase(to.io.assignTarget().orElseThrow()))
                        || to.fields.stream().noneMatch(type -> type.symbol().equalsIgnoreCase(to.key))) continue;
                String pair = from.nodeId + "->" + to.nodeId;
                if (model.relations().stream().anyMatch(relation -> relation.fromId().equals(from.nodeId)
                        && relation.toId().equals(to.nodeId)) || seenPairs.contains(pair)) continue;
                List<Flow> path = shortestPath(program, types, from, to);
                if (path.isEmpty()) continue;
                seenPairs.add(pair);
                Map<String, SourceSpan> dependencyFiles = new LinkedHashMap<>();
                java.util.stream.Stream.concat(from.fields.stream(), to.fields.stream()).forEach(type -> {
                    SourceSpan location = span(root, type.header().sourceSpan());
                    dependencyFiles.merge(location.path(), location,
                            (left, right) -> left.startLine() <= right.startLine() ? left : right);
                });
                dependencyFiles.remove(span(root, from.io.header().sourceSpan()).path());
                dependencyFiles.remove(span(root, to.io.header().sourceSpan()).path());
                List<SourceSpan> dependencies = List.copyOf(dependencyFiles.values());
                List<SourceSpan> spans = new ArrayList<>(dependencies);
                spans.add(span(root, from.io.header().sourceSpan()));
                spans.add(span(root, to.io.header().sourceSpan()));
                path.forEach(flow -> spans.add(span(root, flow.flow.header().sourceSpan())));
                String fingerprint = fingerprint(root, spans);
                DomainRelationEvidence evidence = new DomainRelationEvidence(fingerprint,
                        List.of(new FileFact(0, from.io.resourceReference().orElseThrow(), from.nodeId,
                                        span(root, from.io.header().sourceSpan())),
                                new FileFact(1, to.io.resourceReference().orElseThrow(), to.nodeId,
                                        span(root, to.io.header().sourceSpan()))),
                        java.util.stream.IntStream.range(0, path.size()).mapToObj(index -> {
                            Flow flow = path.get(index);
                            return new MoveFact(index + 2, flow.source, flow.target,
                                    span(root, flow.flow.header().sourceSpan()));
                        }).toList(), dependencies);
                ArrayNode facts = json.createArrayNode();
                facts.add(fileFact(from)); facts.add(fileFact(to));
                path.forEach(flow -> facts.addObject().putObject("move")
                        .put("source", flow.source).put("target", flow.target));
                candidates.add(new Candidate(json.createObjectNode().set("facts", facts), evidence, pair));
            }
        }
        return List.copyOf(candidates);
    }

    private ObjectNode fileFact(FileSource file) {
        ObjectNode fact = json.createObjectNode();
        fact.put("fd", file.io.resourceReference().orElseThrow());
        fact.put("assignTo", file.io.assignTarget().orElse(file.io.resourceReference().orElseThrow()));
        fact.put("recordKey", file.key);
        ArrayNode fields = fact.putArray("fields");
        file.fields.stream().map(SemanticProgram.SemanticType::symbol).distinct().sorted().forEach(fields::add);
        return fact;
    }

    private List<SemanticProgram.SemanticType> recordFields(Map<String, SemanticProgram.SemanticType> types, String record) {
        List<SemanticProgram.SemanticType> roots = types.values().stream()
                .filter(type -> type.symbol().equalsIgnoreCase(record)).toList();
        if (roots.size() != 1) return List.of();
        List<SemanticProgram.SemanticType> result = new ArrayList<>();
        ArrayDeque<SemanticProgram.SemanticType> queue = new ArrayDeque<>(roots);
        Set<String> visited = new HashSet<>();
        while (!queue.isEmpty()) {
            SemanticProgram.SemanticType type = queue.removeFirst();
            if (!visited.add(type.header().id())) continue;
            result.add(type);
            type.memberIds().stream().map(types::get).filter(java.util.Objects::nonNull).forEach(queue::add);
        }
        return result;
    }

    private List<Flow> shortestPath(SemanticProgram program, Map<String, SemanticProgram.SemanticType> types,
                                    FileSource from, FileSource to) {
        Set<String> starts = new java.util.TreeSet<>();
        from.fields.forEach(type -> starts.add(type.header().id()));
        List<String> targetIds = to.fields.stream().filter(type -> type.symbol().equalsIgnoreCase(to.key))
                .map(type -> type.header().id()).distinct().toList();
        if (targetIds.size() != 1) return List.of();
        String target = targetIds.get(0);
        List<Flow> flows = program.fieldFlows().stream().map(flow -> {
            SemanticProgram.SemanticType source = types.get(flow.sourceTypeId());
            SemanticProgram.SemanticType destination = types.get(flow.targetTypeId());
            return source == null || destination == null ? null
                    : new Flow(source.header().id(), destination.header().id(), source.symbol(), destination.symbol(), flow);
        }).filter(java.util.Objects::nonNull).toList();
        Map<String, Flow> previous = new LinkedHashMap<>();
        ArrayDeque<String> queue = new ArrayDeque<>(starts);
        Set<String> visited = new HashSet<>(starts);
        while (!queue.isEmpty()) {
            String current = queue.removeFirst();
            for (Flow flow : flows) {
                if (!flow.sourceId.equals(current)) continue;
                String next = flow.targetId;
                if (!visited.add(next)) continue;
                previous.put(next, flow);
                if (next.equals(target)) {
                    List<Flow> path = new ArrayList<>();
                    String cursor = target;
                    while (previous.containsKey(cursor)) {
                        Flow step = previous.get(cursor);
                        path.add(0, step);
                        cursor = step.sourceId;
                    }
                    return path;
                }
                queue.add(next);
            }
        }
        return List.of();
    }

    private SourceSpan span(Path root, org.modernash.renovatio.semantic.ir.SourceSpan source) {
        Path path = Path.of(source.sourcePath());
        if (path.isAbsolute()) path = root.toAbsolutePath().normalize().relativize(path.normalize());
        return new SourceSpan(path.toString().replace('\\', '/'), source.startLine(), source.endLine());
    }

    private String fingerprint(Path root, List<SourceSpan> spans) throws IOException {
        Path realRoot = root.toRealPath();
        StringBuilder content = new StringBuilder();
        for (String name : spans.stream().map(SourceSpan::path).distinct().sorted().toList()) {
            Path file = root.resolve(name).normalize();
            if (!file.startsWith(root) || !Files.isRegularFile(file) || !file.toRealPath().startsWith(realRoot))
                throw new IOException("Source file outside project: " + name);
            content.append(name).append(':').append(sha256(Files.readAllBytes(file))).append('\n');
        }
        return sha256(content.toString().getBytes(StandardCharsets.UTF_8));
    }

    private String sha256(byte[] bytes) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes)); }
        catch (NoSuchAlgorithmException error) { throw new IllegalStateException(error); }
    }

    record Candidate(JsonNode input, DomainRelationEvidence evidence, String pair) { }
    private record FileSource(SemanticProgram.IoOperation io, String nodeId,
                              List<SemanticProgram.SemanticType> fields, String key) { }
    private record Flow(String sourceId, String targetId, String source, String target,
                        SemanticProgram.FieldFlow flow) { }
}
