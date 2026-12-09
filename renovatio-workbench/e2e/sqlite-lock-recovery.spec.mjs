import { expect, test } from '@playwright/test';
import { mockCobolModernizationFlow } from './fixtures/cobol-modernization-flow.mjs';

test('Analysis distinguishes a SQLite lock and retries without creating a duplicate job', async ({ page }) => {
    await mockCobolModernizationFlow(page);
    let reads = 0;
    let creates = 0;
    const json = (route, status, body) => route.fulfill({
        status, contentType: 'application/json',
        headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body)
    });
    await page.route('**/api/projects/*/workbench/analysis', route => {
        reads++;
        return reads === 1
            ? json(route, 503, { code: 'SQLITE_BUSY', message: 'The project database is temporarily busy.' })
            : json(route, 200, { inventory: { cobol: 1, copybooks: 0, jcl: 0 }, runs: [] });
    });
    await page.route('**/api/workbench/projects/*/jobs', route => {
        if (route.request().method() === 'GET') return json(route, 200, []);
        creates++;
        return json(route, 202, { id: 'analysis-once', projectId: 'payroll-modernization', operation: 'analyze', status: 'PENDING', progress: 0 });
    });
    await page.route('**/api/workbench/projects/payroll-modernization', route =>
        json(route, 200, { id: 'payroll-modernization', name: 'PAYROLL', workspacePath: '/tmp/mock-payroll', cobolScanRoot: '/tmp/mock-payroll' }));
    await page.route('**/api/workbench/jobs/analysis-once', route =>
        json(route, 200, { id: 'analysis-once', projectId: 'payroll-modernization', operation: 'analyze', status: 'COMPLETED', progress: 1 }));

    await page.goto('/');
    await page.getByRole('navigation', { name: 'Renovatio activity areas' }).getByRole('button', { name: /Analysis/ }).click();
    const panel = page.getByLabel('Analysis inventory');
    await expect(panel).toContainText('temporarily busy in another process');
    await expect(panel.getByRole('button', { name: 'Analyze', exact: true })).toBeDisabled();
    await panel.getByRole('button', { name: 'Retry loading analysis' }).click();
    await expect(panel).toContainText('cobol: 1');
    await expect(panel.getByRole('button', { name: 'Analyze', exact: true })).toBeEnabled();
    expect(creates).toBe(0);
    await panel.getByRole('button', { name: 'Analyze', exact: true }).click();
    await expect(panel).toContainText('Analysis queued.');
    expect(creates).toBe(1);
});

test('recovery discovers a previously accepted Analyze job before enabling a new one', async ({ page }) => {
    await mockCobolModernizationFlow(page);
    let reads = 0;
    let creates = 0;
    const json = (route, status, body) => route.fulfill({
        status, contentType: 'application/json',
        headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body)
    });
    await page.route('**/api/projects/*/workbench/analysis', route =>
        json(route, ++reads === 1 ? 503 : 200, reads === 1
            ? { code: 'SQLITE_BUSY', message: 'The project database is temporarily busy.' }
            : { inventory: { cobol: 1 }, runs: [] }));
    await page.route('**/api/workbench/projects/*/jobs', route => {
        if (route.request().method() === 'POST') creates++;
        return json(route, 200, [{ id: 'already-running', projectId: 'payroll-modernization', operation: 'analyze', status: 'RUNNING', progress: 0.4 }]);
    });
    await page.route('**/api/workbench/jobs/already-running', route =>
        json(route, 200, { id: 'already-running', projectId: 'payroll-modernization', operation: 'analyze', status: 'RUNNING', progress: 0.4 }));

    await page.goto('/');
    await page.getByRole('navigation', { name: 'Renovatio activity areas' }).getByRole('button', { name: /Analysis/ }).click();
    const panel = page.getByLabel('Analysis inventory');
    await panel.getByRole('button', { name: 'Retry loading analysis' }).click();
    await expect(panel).toContainText('Last run');
    await expect(panel).toContainText('RUNNING · 40%');
    await expect(panel.getByRole('button', { name: 'Analyze', exact: true })).toBeDisabled();
    expect(creates).toBe(0);
});

test('project startup offers a specific retry while the database is locked', async ({ page }) => {
    await mockCobolModernizationFlow(page);
    let reads = 0;
    await page.route('**/api/workbench/projects', route => route.fulfill({
        status: ++reads === 1 ? 503 : 200,
        contentType: 'application/json',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify(reads === 1
            ? { code: 'SQLITE_BUSY', message: 'The project database is temporarily busy.' }
            : [{ id: 'payroll-modernization', name: 'PAYROLL' }])
    }));

    await page.goto('/');
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('temporarily busy in another process');
    await alert.getByRole('button', { name: 'Retry loading projects' }).click();
    await expect(alert).toHaveCount(0);
    await expect(page.getByLabel('Workbench status panel')).toContainText('READY');
    expect(reads).toBe(2);
});
