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
        Map<String, List<Path>> copybookIndex = copybookIndex(root);
        for (SemanticProgram program : programs) {
            Path analyzedFile = root.resolve(program.sourceProvenance().sourcePath()).normalize();
            if (!analyzedFile.startsWith(root) || !Files.isRegularFile(analyzedFile)
                    || !analyzedFile.toRealPath().startsWith(root.toRealPath())
                    || !sha256(Files.readAllBytes(analyzedFile)).equals(program.sourceProvenance().contentSha256()))
                throw new IOException("COBOL source changed after semantic analysis");
            List<SourceSpan> copybooks = copybookDependencies(root, program.sourceProvenance().sourcePath(), copybookIndex);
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
                files.add(new FileSource(io, node.id(), fields, key,
                        fdSpan(root, program.sourceProvenance().sourcePath(), io.resourceReference().orElseThrow())));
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
                path.forEach(flow -> {
                    for (String typeId : List.of(flow.sourceId, flow.targetId)) {
                        SemanticProgram.SemanticType type = types.get(typeId);
                        SourceSpan location = span(root, type.header().sourceSpan());
                        dependencyFiles.merge(location.path(), location,
                                (left, right) -> left.startLine() <= right.startLine() ? left : right);
                    }
                });
                for (SourceSpan copybook : copybooks)
                    dependencyFiles.putIfAbsent(copybook.path(), copybook);
                dependencyFiles.remove(from.span.path());
                dependencyFiles.remove(to.span.path());
                List<SourceSpan> dependencies = List.copyOf(dependencyFiles.values());
                List<SourceSpan> spans = new ArrayList<>(dependencies);
                spans.add(from.span);
                spans.add(to.span);
                path.forEach(flow -> spans.add(span(root, flow.flow.header().sourceSpan())));
                String fingerprint = fingerprint(root, spans);
                DomainRelationEvidence evidence = new DomainRelationEvidence(fingerprint,
                        List.of(new FileFact(0, from.io.resourceReference().orElseThrow(), from.nodeId,
                                        from.span),
                                new FileFact(1, to.io.resourceReference().orElseThrow(), to.nodeId,
                                        to.span)),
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

    private SourceSpan fdSpan(Path root, String programPath, String fd) throws IOException {
        Path source = root.resolve(programPath).normalize();
        java.util.regex.Pattern declaration = java.util.regex.Pattern.compile(
                "(?i)^\\s*FD\\s+" + java.util.regex.Pattern.quote(fd) + "\\b");
        List<String> lines = Files.readAllLines(source, StandardCharsets.UTF_8);
        int found = -1;
        for (int index = 0; index < lines.size(); index++) {
            String line = lines.get(index);
            if (line.length() > 6 && (line.charAt(6) == '*' || line.charAt(6) == '/')) continue;
            if (!declaration.matcher(line).find()) continue;
            if (found >= 0) throw new IOException("Ambiguous FD declaration");
            found = index + 1;
        }
        if (found < 0) throw new IOException("FD declaration missing from COBOL source");
        return new SourceSpan(programPath, found, found);
    }

    private Map<String, List<Path>> copybookIndex(Path root) throws IOException {
        Map<String, List<Path>> byName = new HashMap<>();
        try (var paths = Files.walk(root, 16)) {
            for (Path path : paths.filter(Files::isRegularFile).toList()) {
                String filename = path.getFileName().toString();
                if (!filename.toLowerCase(Locale.ROOT).endsWith(".cpy")) continue;
                String name = filename.substring(0, filename.length() - 4).toUpperCase(Locale.ROOT);
                byName.computeIfAbsent(name, ignored -> new ArrayList<>()).add(path);
            }
        }
        return byName;
    }

    private List<SourceSpan> copybookDependencies(Path root, String programPath,
                                                   Map<String, List<Path>> byName) throws IOException {
        Map<String, SourceSpan> found = new LinkedHashMap<>();
        collectCopybooks(root, root.resolve(programPath), byName, found, new HashSet<>(), 0);
        return List.copyOf(found.values());
    }

    private void collectCopybooks(Path root, Path source, Map<String, List<Path>> byName,
                                  Map<String, SourceSpan> found, Set<Path> visited, int depth) throws IOException {
        if (depth > 8) throw new IOException("Copybook expansion is too deep");
        Path realRoot = root.toRealPath();
        if (!source.normalize().startsWith(root) || !Files.isRegularFile(source)
                || !source.toRealPath().startsWith(realRoot)) throw new IOException("Copybook outside project");
        if (!visited.add(source.toRealPath())) return;
        java.util.regex.Pattern copy = java.util.regex.Pattern.compile("(?i)\\bCOPY\\s+['\"]?([A-Z0-9-]+)");
        StringBuilder activeSource = new StringBuilder();
        for (String line : Files.readAllLines(source, StandardCharsets.UTF_8)) {
            if (line.length() > 6 && (line.charAt(6) == '*' || line.charAt(6) == '/')) continue;
            activeSource.append(line.split("\\*>", 2)[0]).append('\n');
        }
        var matcher = copy.matcher(activeSource);
        while (matcher.find()) {
                List<Path> matches = byName.getOrDefault(matcher.group(1).toUpperCase(Locale.ROOT), List.of());
                if (matches.size() != 1) throw new IOException("Copybook is missing or ambiguous");
                Path selected = matches.get(0);
                String relative = root.relativize(selected).toString().replace('\\', '/');
                found.putIfAbsent(relative, new SourceSpan(relative, 1, 1));
                collectCopybooks(root, selected, byName, found, visited, depth + 1);
        }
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
                              List<SemanticProgram.SemanticType> fields, String key, SourceSpan span) { }
    private record Flow(String sourceId, String targetId, String source, String target,
                        SemanticProgram.FieldFlow flow) { }
}
