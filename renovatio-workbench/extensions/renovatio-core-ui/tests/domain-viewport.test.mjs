import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { Module } = require('node:module');
const ts = require('typescript');
const sourcePath = fileURLToPath(new URL('../src/browser/domain-viewport.ts', import.meta.url));
const compiled = ts.transpileModule(readFileSync(sourcePath, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const sourceModule = new Module(sourcePath);
sourceModule.filename = sourcePath;
sourceModule.paths = Module._nodeModulePaths(fileURLToPath(new URL('../', import.meta.url)));
sourceModule._compile(compiled, sourcePath);
const { domainDiagramViewport, DOMAIN_DIAGRAM_NODE_LIMIT, DOMAIN_DIAGRAM_EDGE_LIMIT } = sourceModule.exports;

const nodes = Array.from({ length: 12612 }, (_, index) => ({ id: `node-${index}`, name: `Node ${index}`, kind: 'ENTITY' }));
const relations = Array.from({ length: 12611 }, (_, index) => ({ id: `relation-${index}`, fromId: `node-${index}`, toId: `node-${index + 1}`, kind: 'USES' }));
const model = { schemaVersion: '1', projectId: 'carddemo', nodes, relations, invariants: [], layout: {}, excludedNodeIds: [] };

test('large diagram is bounded while the source model remains complete', () => {
    const viewport = domainDiagramViewport(model, 'node-0', 'node', '');
    assert.ok(viewport.nodes.length <= DOMAIN_DIAGRAM_NODE_LIMIT);
    assert.ok(viewport.relations.length <= DOMAIN_DIAGRAM_EDGE_LIMIT);
    assert.equal(model.nodes.length, 12612);
    assert.equal(model.relations.length, 12611);
    assert.ok(viewport.nodes.some(node => node.id === 'node-0'));
});

test('search and relation selection can focus elements at the end of CardDemo scale', () => {
    const searched = domainDiagramViewport(model, null, 'node', 'node-12611');
    assert.ok(searched.nodes.some(node => node.id === 'node-12611'));
    const selected = domainDiagramViewport(model, 'relation-12610', 'relation', '');
    assert.ok(selected.nodes.some(node => node.id === 'node-12610'));
    assert.ok(selected.nodes.some(node => node.id === 'node-12611'));
    assert.ok(selected.relations.some(relation => relation.id === 'relation-12610'));
});

test('small models retain their full diagram', () => {
    const small = { ...model, nodes: nodes.slice(0, 8), relations: relations.slice(0, 7) };
    assert.equal(domainDiagramViewport(small, 'node-0', 'node', ''), small);
});
