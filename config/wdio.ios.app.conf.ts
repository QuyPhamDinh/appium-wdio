import { createMobileConfig } from './providers.js';

/**
 * Backwards-compatible entry point for local iOS app runs.
 * `WDIO_SUITE` can still be used to pick a suite; it defaults to `app`.
 */
export const config: WebdriverIO.Config = createMobileConfig({
    type: 'app',
    target: 'local',
    platform: 'ios',
});
