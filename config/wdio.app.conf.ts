import { createMobileConfig } from './providers.js';

/**
 * Universal native app entry point. Select the target and platform with
 * environment variables, for example:
 *
 *   WDIO_TARGET=saucelabs PLATFORM=android IS_REAL_DEVICE=true \
 *     wdio run config/wdio.app.conf.ts
 */
export const config: WebdriverIO.Config = createMobileConfig({ type: 'app' });
