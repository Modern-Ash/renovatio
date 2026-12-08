import { chromium } from '@playwright/test';
import { mkdir, copyFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const baseURL = process.env.RENOVATIO_TOUR_URL ?? 'http://127.0.0.1:32123/';
const projectName = process.env.RENOVATIO_TOUR_PROJECT ?? 'Orders lookup · live demo';
const output = resolve(process.env.RENOVATIO_TOUR_OUTPUT ?? 'studio-live-tour.webm');
const videoDir = resolve(process.env.RENOVATIO_TOUR_VIDEO_DIR ?? 'target/studio-tour-video');
await mkdir(dirname(output), { recursive: true });
await mkdir(videoDir, { recursive: true });

const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox']
});
const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
    recordVideo: { dir: videoDir, size: { width: 1920, height: 1080 } }
});
const page = await context.newPage();
const rail = page.getByRole('navigation', { name: 'Renovatio activity areas' });
const hold = async (milliseconds = 2200) => page.waitForTimeout(milliseconds);
const section = async name => {
    await rail.getByRole('button', { name: new RegExp(name) }).click();
    await hold();
    console.log(`Viewed ${name}`);
};

try {
    await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
    await rail.getByRole('button', { name: /Project/ }).waitFor({ timeout: 30000 });
    await section('Project');
    await page.getByRole('button', { name: projectName }).waitFor({ timeout: 30000 });
    await hold(3000);
    const source = page.getByRole('button', { name: 'ORDERS.cbl', exact: true }).first();
    if (await source.count()) {
        await source.click();
        await hold(2600);
        await page.evaluate(() => window.scrollTo(0, 420));
        await hold(1800);
    }
    await section('Analysis');
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    await page.getByText('Analysis completed.').waitFor({ timeout: 30000 });
    await hold(3000);
    await section('Domain');
    await page.getByText('DomainModel is ready.').waitFor({ timeout: 30000 });
    await hold(3000);
    await page.evaluate(() => window.scrollTo(0, 390));
    await hold(2500);
    await page.getByRole('button', { name: 'DER', exact: true }).click();
    await hold(2400);
    await page.getByRole('button', { name: 'List', exact: true }).click();
    await hold(2400);
    await page.getByRole('button', { name: 'UML', exact: true }).click();
    await hold(1800);
    await section('Architecture');
    await section('AI');
    await section('Changes');
    await section('Equivalence');
    await section('Domain');
    await hold(3000);
} finally {
    const video = page.video();
    await context.close();
    if (video) await copyFile(await video.path(), output);
    await browser.close();
}

console.log(`Recorded ${output}`);
