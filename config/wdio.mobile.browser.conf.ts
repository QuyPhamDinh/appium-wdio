import { createMobileConfig } from './providers.js';

/**
 * Universal mobile browser entry point. Select the target and platform with
 * environment variables, for example:
 *
 *   WDIO_TARGET=local PLATFORM=ios wdio run config/wdio.mobile.browser.conf.ts
 */
export const config: WebdriverIO.Config = createMobileConfig({ type: 'browser' });
