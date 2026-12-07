import { createMobileConfig } from './providers.js';

/**
 * Backwards-compatible entry point for local Android app runs.
 * `WDIO_TARGET` is honored; it defaults to `local`. `WDIO_SUITE` can still be
 * used to pick a suite; it defaults to `app`.
 */
export const config: WebdriverIO.Config = createMobileConfig({
    type: 'app',
    platform: 'android',
});
