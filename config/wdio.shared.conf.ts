/**
 * Configuration shared by every target and platform.
 *
 * Target specific behavior (local Appium, Sauce Labs, remote Appium) lives in
 * `providers.ts`, and spec selection lives in `suites.ts`.
 */
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Services } from '@wdio/types';

/**
 * Save a failure screenshot. Shared by the Mocha and Cucumber hooks.
 */
export async function captureFailureScreenshot(title: string): Promise<void> {
    if (typeof driver === 'undefined') {
        return;
    }

    const directory = join('logs', 'screenshots');
    const safeTitle = title
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .slice(0, 100) || 'failure';
    try {
        await mkdir(directory, { recursive: true });
        await driver.saveScreenshot(join(directory, `${safeTitle}-${randomUUID()}.png`));
    } catch (captureError) {
        console.warn(`Could not save a screenshot for ${safeTitle}`, captureError);
    }
}

const captureTestFailure: NonNullable<Services.HookFunctions['afterTest']> = async (
    test,
    _context,
    { error },
) => {
    if (!error) {
        return;
    }
    await captureFailureScreenshot(test?.title || 'failure');
};

export const config: WebdriverIO.Config = {
    //
    // ==================
    // Specify Test Files
    // ==================
    // Suites are selected in `suites.ts`; each entry point fills this in.
    specs: [],
    //
    // ============
    // Capabilities
    // ============
    // Capabilities are built by `providers.ts`; each entry point fills this in.
    capabilities: [],
    //
    // ===================
    // Test Configurations
    // ===================
    logLevel: (
        process.env.WDIO_LOG_LEVEL
        || (process.env.GITHUB_ACTIONS === 'true' ? 'warn' : 'info')
    ) as NonNullable<WebdriverIO.Config['logLevel']>,
    logLevels: {
        webdriver: (process.env.WDIO_LOG_LEVEL || 'warn') as NonNullable<WebdriverIO.Config['logLevel']>,
        '@wdio/appium-service': 'error',
        '@wdio/utils': 'error',
    },
    bail: 0,
    baseUrl: 'http://the-internet.herokuapp.com',
    waitforTimeout: 45000,
    connectionRetryTimeout: 120000,
    connectionRetryCount: 3,
    services: [],
    framework: 'mocha',
    //
    // Test reporter for stdout.
    // Allure and JUnit are shared so every target produces the same artifacts.
    reporters: [
        'spec',
        [
            'allure',
            {
                outputDir: 'allure-results',
                disableMochaHooks: false,
                disableWebdriverStepsReporting: false,
                disableWebdriverScreenshotsReporting: false,
            },
        ],
        [
            'junit',
            {
                outputDir: 'junit-results',
                outputFileFormat: ({ cid }: { cid: string }) => `wdio-${cid}.xml`,
            },
        ],
    ],
    mochaOpts: {
        ui: 'bdd',
        timeout: 3 * 60 * 1000, // 3min
    },
    //
    // =====
    // Hooks
    // =====
    // Keep a screenshot for every failed test/hook so CI failures are easier
    // to diagnose without reproducing locally.
    afterTest: captureTestFailure,
    afterHook: captureTestFailure,
};
