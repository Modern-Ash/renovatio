import type { DomainModel } from './renovatio-shell-widget';

export const DOMAIN_DIAGRAM_NODE_LIMIT = 80;
export const DOMAIN_DIAGRAM_EDGE_LIMIT = 160;
export const DOMAIN_CATALOG_PAGE_SIZE = 50;

/** Keep the complete draft intact; only the diagram projection is bounded. */
export function domainDiagramViewport(
    model: DomainModel,
    selectedId: string | null,
    selectedType: 'node' | 'relation' | 'invariant',
    query: string,
    suggestionIds: ReadonlySet<string> = new Set()
): DomainModel {
    if (model.nodes.length <= DOMAIN_DIAGRAM_NODE_LIMIT
            && model.relations.length <= DOMAIN_DIAGRAM_EDGE_LIMIT
            && !query.trim() && suggestionIds.size === 0) return model;

    const nodesById = new Map(model.nodes.map(node => [node.id, node]));
    const chosen = new Set<string>();
    const add = (id: string): void => {
        if (chosen.size < DOMAIN_DIAGRAM_NODE_LIMIT && nodesById.has(id)) chosen.add(id);
    };
    const term = query.trim().toLowerCase();
    if (suggestionIds.size) {
        for (const node of model.nodes) if (suggestionIds.has(node.id)) add(node.id);
    } else if (term) {
        for (const node of model.nodes) {
            if (`${node.id} ${node.name} ${node.kind}`.toLowerCase().includes(term)) add(node.id);
            if (chosen.size === DOMAIN_DIAGRAM_NODE_LIMIT) break;
        }
        for (const relation of model.relations) {
            if (`${relation.id} ${relation.kind}`.toLowerCase().includes(term)) {
                add(relation.fromId);
                add(relation.toId);
            }
            if (chosen.size === DOMAIN_DIAGRAM_NODE_LIMIT) break;
        }
    } else {
        const selectedRelation = selectedType === 'relation'
            ? model.relations.find(relation => relation.id === selectedId) : undefined;
        const selectedInvariant = selectedType === 'invariant'
            ? model.invariants.find(invariant => invariant.id === selectedId) : undefined;
        const focus = selectedType === 'node' ? selectedId
            : selectedRelation?.fromId ?? selectedInvariant?.subjectId ?? model.nodes[0]?.id;
        if (focus) add(focus);
        if (selectedRelation) add(selectedRelation.toId);
        for (const relation of model.relations) {
            if (relation.fromId === focus) add(relation.toId);
            else if (relation.toId === focus) add(relation.fromId);
            if (chosen.size === DOMAIN_DIAGRAM_NODE_LIMIT) break;
        }
    }

    const nodes = model.nodes.filter(node => chosen.has(node.id));
    const relations = model.relations
        .filter(relation => chosen.has(relation.fromId) && chosen.has(relation.toId))
        .slice(0, DOMAIN_DIAGRAM_EDGE_LIMIT);
    return { ...model, nodes, relations };
}
