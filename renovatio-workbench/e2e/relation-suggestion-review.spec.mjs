import { expect, test } from '@playwright/test';
import { mockCobolModernizationFlow } from './fixtures/cobol-modernization-flow.mjs';

const projectId = 'carddemo-review';
const sourcePath = 'src/CBTRN01C.cbl';
const source = '       FD XREF-FILE.\n       MOVE XREF-ACCT-ID TO ACCT-ID.\n       FD ACCOUNT-FILE.\n';
const suggestionId = `suggestion:relation:${'1'.repeat(24)}`;
const relationId = `relation:llm:${'1'.repeat(24)}`;
const node = (id, name) => ({ id, kind: 'REPOSITORY', name, properties: [], evidence: [], origin: 'DETERMINISTIC', confidence: 1 });
const initialModel = () => ({ schemaVersion: '1', projectId, nodes: [node('xref', 'Card Xref'), node('account', 'Account')], relations: [], invariants: [], layout: {}, excludedNodeIds: [] });
const proposal = () => ({ id: suggestionId, fromNodeId: 'xref', toNodeId: 'account', evidenceField: 'XREF-ACCT-ID', cardinality: 'MANY_TO_ONE', rationale: 'Card account lookup through MOVE', confidence: 0.9, sourceSpans: [{ path: sourcePath, startLine: 2, endLine: 2 }], sourceHash: 'a'.repeat(64), promptId: 'cobol.domain.entities.v1', schemaHash: 'b'.repeat(64), model: 'xmainframe-7b', modelRevision: 'fixture', status: 'pending', decidedRevision: null, decidedAt: null });

async function mockCardDemoReview(page, decisionStatus = 200, rationale = 'Card account lookup through MOVE') {
    await mockCobolModernizationFlow(page);
    let view = { revision: 1, canonicalHash: `sha256:${'c'.repeat(64)}`, savedAt: '2026-12-08T00:00:00Z', model: initialModel(), diagnostics: [], suggestions: [], relationSuggestions: [{ ...proposal(), rationale }] };
    const decisions = [];
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Expose-Headers': 'X-Can-Modify-Domain-Model' };
    const json = (route, data, status = 200, extraHeaders = {}) => route.fulfill({ status, contentType: 'application/json', headers: { ...headers, ...extraHeaders }, body: JSON.stringify(data) });
    await page.route('**/api/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = decodeURIComponent(url.pathname);
        const method = request.method();
        if (method === 'GET' && path === '/api/workbench/projects') return json(route, [{ id: projectId, name: 'CardDemo' }]);
        if (method === 'GET' && path.endsWith('/workbench/assets')) return json(route, [{ id: sourcePath, name: 'CBTRN01C.cbl', category: 'COBOL sources', writable: false }]);
        if (method === 'GET' && path.endsWith('/workbench/context')) return json(route, { activeArea: 'project', selectedAssetId: sourcePath });
        if (method === 'PUT' && path.endsWith('/workbench/context')) return json(route, { ...request.postDataJSON(), selectedAssetId: sourcePath });
        if (method === 'GET' && path.endsWith(`/workbench/assets/${sourcePath}`)) return route.fulfill({ status: 200, contentType: 'text/plain', headers, body: source });
        if (method === 'GET' && path.endsWith('/workbench/source-explorer')) return json(route, { files: [{ id: sourcePath, name: 'CBTRN01C.cbl', kind: 'COBOL', path: sourcePath, hash: 'a'.repeat(64), encoding: 'UTF-8', analysisStatus: 'parsed', symbols: [{ id: 'ACCOUNT-LOOKUP', kind: 'paragraph', name: 'ACCOUNT-LOOKUP', line: 2, column: 1, parentId: null, irCoordinate: 'ir://carddemo/lookup' }], diagnostics: [] }], datasets: [] });
        if (method === 'GET' && path.endsWith('/workbench/source-explorer/excerpt')) return json(route, { path: sourcePath, focusedLine: Number(url.searchParams.get('line')), lines: source.split('\n').filter(Boolean).map((text, index) => ({ number: index + 1, text })) });
        if (method === 'GET' && path.endsWith('/workbench/analysis')) return json(route, { inventory: { cobol: 1, copybooks: 0, jcl: 0, domainElements: 2 }, runs: [{ runId: 'carddemo-analysis', dryRun: true, startedAt: '2026-12-08T00:00:00Z' }] });
        if (method === 'GET' && path.endsWith('/workbench/ai')) return json(route, { agents: [], slashCommands: [], context: { projectId, canonicalHash: 'fixture', sources: [] }, prompts: [], items: [], auditTrail: [], limits: [], toolPolicy: { directFileWritesAllowed: false, mutationsRequireHumanConfirmation: true, allowedReadTools: [], mutatingTools: [] } });
        if (method === 'GET' && path.endsWith('/workbench/domain-model')) return json(route, view, 200, { 'X-Can-Modify-Domain-Model': 'true' });
        if (method === 'GET' && path.endsWith('/workbench/domain-model/versions')) return json(route, [{ revision: view.revision, canonicalHash: view.canonicalHash, savedAt: view.savedAt }]);
        if (method === 'POST' && path.endsWith(`/workbench/domain-model/suggestions/${suggestionId}`)) {
            const decision = request.postDataJSON();
            decisions.push(decision);
            if (decisionStatus === 403) return json(route, { code: 'FORBIDDEN' }, 403);
            if (decisionStatus === 409) return json(route, { code: 'REVISION_CONFLICT' }, 409);
            if (decision.expectedRevision !== view.revision) return json(route, { code: 'REVISION_CONFLICT' }, 409);
            const relation = decision.action === 'rejected' ? null : decision.action === 'edited' ? decision.editedRelation : { id: relationId, fromId: 'xref', toId: 'account', kind: 'ASSOCIATES_WITH', sourceCardinality: 'ZERO_OR_MORE', targetCardinality: 'ONE' };
            view = { ...view, revision: relation ? 2 : 1, model: { ...view.model, relations: relation ? [relation] : [] }, relationSuggestions: [{ ...view.relationSuggestions[0], status: decision.action, decidedRevision: relation ? 2 : 1, decidedAt: '2026-12-08T00:01:00Z' }] };
            return json(route, view);
        }
        return route.fallback();
    });
    return { decisions, current: () => view };
}

for (const action of ['accepted', 'edited', 'rejected']) {
    test(`CardDemo relation can be ${action} and remains decided after reload`, async ({ page }) => {
        const state = await mockCardDemoReview(page);
        await page.goto('/');
        const rail = page.getByRole('navigation', { name: 'Renovatio activity areas' });
        await rail.getByRole('button', { name: /Analysis/ }).click();
        await expect(page.getByLabel('Analysis inventory')).toContainText('cobol: 1');
        await rail.getByRole('button', { name: /Domain/ }).click();
        const editor = page.getByRole('region', { name: 'Business DomainModel editor' });
        const card = page.getByRole('list', { name: 'Relation suggestions' }).locator('li.renovatio-relation-proposal');
        await expect(card).toContainText('Card Xref → Account');
        await expect(editor.locator('.renovatio-domain-suggestion-badge')).toHaveCount(2);
        await editor.getByRole('button', { name: 'DER' }).click();
        await expect(editor.locator('.renovatio-domain-suggestion-badge')).toHaveCount(2);
        await editor.getByRole('button', { name: 'UML' }).click();
        await card.getByRole('button', { name: /View COBOL/ }).click();
        await expect(page.getByRole('status', { name: '' }).filter({ hasText: 'COBOL evidence: src/CBTRN01C.cbl:2' })).toBeVisible();
        await expect(page.getByLabel('COBOL source around line 2')).toContainText('MOVE XREF-ACCT-ID TO ACCT-ID');
        await rail.getByRole('button', { name: /Domain/ }).click();
        if (action === 'edited') {
            await card.getByRole('button', { name: 'Correct' }).click();
            await card.getByRole('group', { name: 'Correct proposed relation' }).getByRole('combobox').first().selectOption('MAPS_TO');
            await card.getByRole('button', { name: 'Save correction' }).click();
        } else await card.getByRole('button', { name: action === 'accepted' ? 'Accept' : 'Reject' }).click();
        await expect(card).toContainText(action);
        await expect(editor.locator('.renovatio-domain-suggestion-badge')).toHaveCount(0);
        await editor.getByRole('button', { name: 'Reload' }).click();
        await expect(card).toContainText(action);
        await expect(editor.locator('.renovatio-domain-suggestion-badge')).toHaveCount(0);
        await expect.poll(() => state.current().model.relations.length).toBe(action === 'rejected' ? 0 : 1);
        expect(state.decisions).toHaveLength(1);
        expect(state.decisions[0].expectedRevision).toBe(1);
        await rail.getByRole('button', { name: /AI/ }).click();
        await expect(rail.getByRole('button', { name: /AI/ })).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByRole('list', { name: 'Domain relation suggestion history' })).toContainText(`Domain relation · ${action}`);
    });
}

for (const failureStatus of [403, 409]) test(`CardDemo ${failureStatus} keeps a pending relation and deterministic model intact`, async ({ page }) => {
    const state = await mockCardDemoReview(page, failureStatus);
    await page.goto('/');
    await page.getByRole('navigation', { name: 'Renovatio activity areas' }).getByRole('button', { name: /Domain/ }).click();
    const card = page.getByRole('list', { name: 'Relation suggestions' }).locator('li.renovatio-relation-proposal');
    await card.getByRole('button', { name: 'Accept' }).click();
    await expect(page.getByRole('region', { name: 'Business DomainModel editor' })).toContainText(
        failureStatus === 409 ? 'Reload before reviewing this relation' : 'You do not have permission to decide relations');
    expect(state.current().model.relations).toHaveLength(0);
    expect(state.current().relationSuggestions[0].status).toBe('pending');
});

test('untrusted relation rationale is displayed as text without executing markup', async ({ page }) => {
    const untrusted = '<img src=x onerror="window.__relationInjected=1">';
    await mockCardDemoReview(page, 200, untrusted);
    await page.goto('/');
    await page.getByRole('navigation', { name: 'Renovatio activity areas' }).getByRole('button', { name: /Domain/ }).click();
    const card = page.getByRole('list', { name: 'Relation suggestions' }).locator('li.renovatio-relation-proposal');
    await expect(card).toContainText(untrusted);
    await expect(card.locator('img[onerror]')).toHaveCount(0);
    expect(await page.evaluate(() => window.__relationInjected)).toBeUndefined();
});
