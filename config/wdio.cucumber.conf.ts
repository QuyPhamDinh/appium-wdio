import { createMobileConfig } from './providers.js';

/**
 * Universal Cucumber entry point. The active platform tag (@android/@ios) is
 * derived from PLATFORM.
 */
export const config: WebdriverIO.Config = createMobileConfig({
    type: 'app',
    suite: 'cucumber',
    framework: 'cucumber',
});
