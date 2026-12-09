import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import url from 'node:url';
import type { Frameworks, Options } from '@wdio/types';
import {
    captureFailureScreenshot,
    config as sharedConfig,
} from './wdio.shared.conf.js';
import {
    getSuite,
    type Platform,
    type SuiteName,
} from './suites.js';

/**
 * Every mobile run is described by three things:
 *
 * - the target that owns the device (local Appium, Sauce Labs, remote grid),
 * - the platform (Android or iOS),
 * - the suite of specs that should run.
 *
 * The normalized environment contract is:
 *
 *   WDIO_TARGET      local | saucelabs | remote
 *   PLATFORM         android | ios
 *   DEVICE_NAME      device or simulator name
 *   PLATFORM_VERSION OS version
 *   APP              app path, Sauce storage id, or download URL
 *   IS_REAL_DEVICE   true when the device is physical
 *   BUILD_NAME       cloud dashboard build name
 *
 * Legacy variables such as ANDROID_DEVICE_NAME, IOS_PLATFORM_VERSION and
 * ANDROID_UDID are still read so existing scripts and docs keep working.
 */
declare global {
    namespace WebdriverIO {
        interface Capabilities {
            'appium:autoFillPasswords'?: boolean;
            'appium:webDriverAgentUrl'?: string;
        }
    }
}

export type Target = 'local' | 'saucelabs' | 'remote';
export type TestType = 'app' | 'browser';

const TARGETS: Target[] = ['local', 'saucelabs', 'remote'];
const SUITE_NAMES: SuiteName[] = ['app', 'app-ci', 'biometrics', 'browser', 'cucumber'];
const configDirectory = url.fileURLToPath(new URL('.', import.meta.url));
const isGitHubActions = process.env.GITHUB_ACTIONS === 'true';

const androidAppPackage = process.env.APP_ANDROID_PACKAGE || 'com.wdiodemoapp';
const androidAppWaitActivity = process.env.APP_ANDROID_APP_WAIT_ACTIVITY
    || `${androidAppPackage}.MainActivity`;
const iosBundleId = process.env.APP_IOS_BUNDLE_ID || 'org.wdiodemoapp';

interface SimulatorPin {
    device?: string;
    runtime?: string;
}

function readSimulatorPin(): SimulatorPin {
    try {
        const contents = readFileSync(
            join(configDirectory, '..', 'ci', 'simulator.json'),
            'utf8',
        );
        const parsed = JSON.parse(contents) as SimulatorPin;
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

const simulatorPin = readSimulatorPin();

interface RunContext {
    target: Target;
    platform: Platform;
    type: TestType;
    suite: SuiteName;
    isRealDevice: boolean;
    deviceName: string;
    platformVersion?: string;
    appPath?: string;
    buildName: string;
}

export interface CreateMobileConfigOptions {
    type?: TestType;
    target?: Target;
    platform?: Platform;
    suite?: SuiteName;
}

function envFirst(...names: string[]): string | undefined {
    for (const name of names) {
        const value = process.env[name]?.trim();
        if (value) {
            return value;
        }
    }
    return undefined;
}

function readBoolean(name: string, fallback: boolean): boolean {
    const value = process.env[name];
    if (value === undefined || value.trim() === '') {
        return fallback;
    }
    return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

function parseJsonObject(name: string): Record<string, unknown> | undefined {
    const value = process.env[name];
    if (value === undefined || value.trim() === '') {
        return undefined;
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(value);
    } catch (error) {
        throw new Error(
            `${name} must be valid JSON: ${(error as Error).message}`,
        );
    }

    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`${name} must be a JSON object.`);
    }
    return parsed as Record<string, unknown>;
}

function simulatorRuntimeVersion(runtime: string | undefined): string | undefined {
    return runtime?.match(/\d+(?:\.\d+)*/)?.[0];
}

export function resolveTarget(value = process.env.WDIO_TARGET): Target {
    const target = (value?.trim() || 'local').toLowerCase() as Target;
    if (!TARGETS.includes(target)) {
        throw new Error(
            `Unsupported WDIO_TARGET "${value}". Expected one of: ${TARGETS.join(', ')}.`,
        );
    }
    return target;
}

export function resolvePlatform(value = process.env.PLATFORM): Platform {
    const platform = (value?.trim() || '').toLowerCase() as Platform;
    if (platform !== 'android' && platform !== 'ios') {
        throw new Error(
            `Set PLATFORM to "android" or "ios". Received ${JSON.stringify(value)}.`,
        );
    }
    return platform;
}

export function resolveSuiteName(
    value: string | undefined,
    fallback: SuiteName,
): SuiteName {
    const trimmed = value?.trim();
    if (!trimmed) {
        return fallback;
    }
    if (!SUITE_NAMES.includes(trimmed as SuiteName)) {
        throw new Error(
            `Unsupported WDIO_SUITE "${value}". Expected one of: ${SUITE_NAMES.join(', ')}.`,
        );
    }
    return trimmed as SuiteName;
}

function resolveDeviceName(
    target: Target,
    platform: Platform,
    type: TestType,
    isRealDevice: boolean,
): string {
    const override = envFirst(
        'DEVICE_NAME',
        platform === 'ios' ? 'IOS_DEVICE_NAME' : 'ANDROID_DEVICE_NAME',
    );
    if (override) {
        return override;
    }

    if (target === 'saucelabs') {
        if (platform === 'ios') {
            return isRealDevice ? 'iPhone 14' : 'iPhone 14 Simulator';
        }
        return isRealDevice
            ? 'Samsung Galaxy S[8912].*'
            : 'Google Pixel 7 Pro GoogleAPI Emulator';
    }

    if (type === 'browser') {
        return platform === 'ios' ? 'iPhone 15' : 'Pixel_7_Pro_Android_14_API_34';
    }

    if (platform === 'ios') {
        // Keep local defaults in sync with the simulator pinned for CI.
        return simulatorPin.device || 'iPhone 16 Pro';
    }

    // Local Android defaults target a recent developer emulator. CI overrides
    // them with ANDROID_DEVICE_NAME=Pixel 7 Pro and Android 15.0.
    return 'Pixel 10';
}

function resolvePlatformVersion(
    target: Target,
    platform: Platform,
    type: TestType,
    isRealDevice: boolean,
): string | undefined {
    const override = envFirst(
        'PLATFORM_VERSION',
        platform === 'ios' ? 'IOS_PLATFORM_VERSION' : 'ANDROID_PLATFORM_VERSION',
    );
    if (override) {
        return override;
    }

    if (target === 'saucelabs') {
        if (platform === 'ios') {
            return '16.2';
        }
        // Real device availability changes over time; let Sauce pick one.
        return isRealDevice ? undefined : '13.0';
    }

    if (type === 'browser') {
        return platform === 'ios' ? '17.2' : '14.0';
    }

    if (platform === 'ios') {
        // Keep local defaults in sync with the simulator pinned for CI.
        return simulatorRuntimeVersion(simulatorPin.runtime) || '18.5';
    }

    // CI overrides this with ANDROID_PLATFORM_VERSION=15.0.
    return '17.0';
}

function resolveAppPath(target: Target, platform: Platform): string | undefined {
    const override = envFirst('APP');
    if (target === 'remote') {
        // A remote server cannot read the local ./apps directory.
        return override;
    }

    if (override) {
        return override;
    }

    if (target === 'saucelabs') {
        return platform === 'ios'
            ? 'storage:filename=wdio-demo-app-ios.zip'
            : 'storage:filename=wdio-demo-app-android.apk';
    }

    return join(
        process.cwd(),
        'apps',
        platform === 'ios'
            ? 'wdiodemoapp.app'
            : 'android.wdio.native.app.v2.2.0.apk',
    );
}

function resolveBuildName(
    target: Target,
    platform: Platform,
    isRealDevice: boolean,
): string {
    const override = process.env.BUILD_NAME;
    if (override) {
        return override;
    }

    const deviceKind = isRealDevice
        ? 'Real Devices'
        : platform === 'ios'
            ? 'Simulators'
            : 'Emulators';
    const platformLabel = platform === 'ios' ? 'iOS' : 'Android';
    const targetLabel = target === 'saucelabs'
        ? 'Sauce Labs'
        : target === 'remote'
            ? 'Remote Appium'
            : 'Local';
    return `WebdriverIO Native Demo app, ${platformLabel} ${deviceKind} (${targetLabel}): ${Date.now()}`;
}

function resolveRemoteProtocol(): 'http' | 'https' {
    const protocol = (process.env.APPIUM_PROTOCOL || 'http').trim().toLowerCase();
    if (protocol !== 'http' && protocol !== 'https') {
        throw new Error(
            `APPIUM_PROTOCOL must be "http" or "https", received ${JSON.stringify(process.env.APPIUM_PROTOCOL)}.`,
        );
    }
    return protocol;
}

function resolveRemotePort(protocol: 'http' | 'https'): number {
    const fallback = protocol === 'https' ? 443 : 4723;
    const value = process.env.APPIUM_PORT;
    if (value === undefined || value.trim() === '') {
        return fallback;
    }

    const port = Number(value);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(
            `APPIUM_PORT must be an integer between 1 and 65535, received "${value}".`,
        );
    }
    return port;
}

function resolveRemoteHeaders(): Record<string, string> | undefined {
    const parsed = parseJsonObject('APPIUM_HEADERS');
    if (!parsed) {
        return undefined;
    }

    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(parsed)) {
        if (typeof value !== 'string') {
            throw new Error(`APPIUM_HEADERS["${name}"] must be a string.`);
        }
        headers[name] = value;
    }
    return headers;
}

function resolveRemoteCapabilities(): WebdriverIO.Capabilities | undefined {
    return parseJsonObject('APPIUM_CAPABILITIES_JSON') as
        | WebdriverIO.Capabilities
        | undefined;
}

function hasRemoteAppTarget(
    capabilities: WebdriverIO.Capabilities | undefined,
): boolean {
    if (!capabilities) {
        return false;
    }

    const record = capabilities as Record<string, unknown>;
    const appKeys = ['appium:app', 'appium:appPackage', 'appium:bundleId'];
    if (appKeys.some((key) => record[key] !== undefined)) {
        return true;
    }

    const appiumOptions = record['appium:options'];
    return !!appiumOptions
        && typeof appiumOptions === 'object'
        && !Array.isArray(appiumOptions)
        && ['app', 'appPackage', 'bundleId'].some(
            (key) => (appiumOptions as Record<string, unknown>)[key] !== undefined,
        );
}

const appiumService: NonNullable<WebdriverIO.Config['services']> = [
    ...(sharedConfig.services ?? []),
    [
        'appium',
        {
            args: {
                // Needed for local ADB commands and automatic ChromeDriver download.
                relaxedSecurity: true,
                log: './logs/appium.log',
            },
        },
    ],
];

const sauceService: NonNullable<WebdriverIO.Config['services']> = [
    ...(sharedConfig.services ?? []),
    ['sauce', {}],
];

function providerConfig(context: RunContext): Partial<WebdriverIO.Config> {
    switch (context.target) {
    case 'local':
        return {
            services: appiumService,
            ...(context.platform === 'android' && { autoXvfb: false }),
            ...(context.platform === 'ios' && isGitHubActions && {
                // XCTest commands need more room than the shared budget, but
                // should still fail promptly if WebDriverAgent stops responding.
                connectionRetryTimeout: 180000,
                connectionRetryCount: 0,
                specFileRetries: 1,
                specFileRetriesDelay: 5,
            }),
            before: async () => {
                // Reduce the UiSelector timeout used by several native tests.
                if (driver.isAndroid) {
                    await driver.updateSettings({
                        waitForSelectorTimeout: 3 * 1000,
                    });
                }
            },
        };
    case 'saucelabs':
        return {
            services: sauceService,
            user: process.env.SAUCE_USERNAME,
            key: process.env.SAUCE_ACCESS_KEY,
            region: (process.env.REGION || 'us') as Options.SauceRegions,
            connectionRetryTimeout: 180000,
            specFileRetries: 2,
            logLevel: 'warn',
            ...(!context.isRealDevice && { maxInstances: 25 }),
            ...(context.platform === 'android' && !context.isRealDevice && {
                autoXvfb: false,
            }),
        };
    case 'remote': {
        const protocol = resolveRemoteProtocol();
        const headers = resolveRemoteHeaders();
        return {
            hostname: process.env.APPIUM_HOST || 'localhost',
            port: resolveRemotePort(protocol),
            path: process.env.APPIUM_PATH || '/',
            protocol,
            ...(headers && { headers }),
            user: process.env.APPIUM_USER,
            key: process.env.APPIUM_KEY,
            connectionRetryTimeout: 180000,
            specFileRetries: 1,
            ...(context.platform === 'android' && { autoXvfb: false }),
        };
    }
    }
}

function localAppCapabilities(context: RunContext): WebdriverIO.Capabilities {
    if (context.platform === 'android') {
        const androidUdid = envFirst('ANDROID_UDID', 'DEVICE_UDID')
            ?? (context.target === 'local' ? 'emulator-5554' : undefined);
        return {
            platformName: 'Android',
            'wdio:maxInstances': 1,
            'appium:deviceName': context.deviceName,
            ...(context.platformVersion && {
                'appium:platformVersion': context.platformVersion,
            }),
            ...(androidUdid && { 'appium:udid': androidUdid }),
            'appium:orientation': 'PORTRAIT',
            'appium:automationName': 'UiAutomator2',
            ...(context.appPath && { 'appium:app': context.appPath }),
            'appium:appWaitActivity': androidAppWaitActivity,
            'appium:newCommandTimeout': 240,
        };
    }

    const wdaDerivedDataPath = process.env.IOS_WDA_DERIVED_DATA_PATH;
    const wdaUrl = process.env.IOS_WDA_URL;
    const wdaCapabilities = context.target === 'local' && wdaUrl
        ? { 'appium:webDriverAgentUrl': wdaUrl }
        : context.target === 'local' && wdaDerivedDataPath
            ? {
                'appium:derivedDataPath': wdaDerivedDataPath,
                'appium:usePrebuiltWDA': true,
            }
            : {};
    const isAppPreinstalled = context.target === 'local'
        && isGitHubActions
        && process.env.IOS_APP_PREINSTALLED === 'true';
    const iosUdid = envFirst('IOS_UDID', 'DEVICE_UDID');

    return {
        platformName: 'iOS',
        'wdio:maxInstances': 1,
        'appium:deviceName': context.deviceName,
        ...(context.platformVersion && {
            'appium:platformVersion': context.platformVersion,
        }),
        ...(iosUdid && { 'appium:udid': iosUdid }),
        ...wdaCapabilities,
        ...(isAppPreinstalled && {
            'appium:noReset': true,
            'appium:shouldTerminateApp': true,
        }),
        'appium:autoFillPasswords': false,
        ...(context.target === 'local' && isGitHubActions && {
            'appium:isHeadless': true,
            'appium:wdaLaunchTimeout': 180000,
            'appium:wdaStartupRetries': 1,
            'appium:showXcodeLog': true,
        }),
        'appium:orientation': 'PORTRAIT',
        'appium:automationName': 'XCUITest',
        ...(context.appPath && { 'appium:app': context.appPath }),
        'appium:bundleId': iosBundleId,
        'appium:newCommandTimeout': 240,
        'appium:webviewConnectTimeout': 20 * 1000,
        'appium:additionalWebviewBundleIds': ['*'],
        'appium:maxTypingFrequency': 30,
    };
}

function sauceAppCapabilities(context: RunContext): WebdriverIO.Capabilities {
    if (context.platform === 'android' && !context.isRealDevice) {
        return {
            platformName: 'Android',
            'appium:deviceName': context.deviceName,
            ...(context.platformVersion && {
                'appium:platformVersion': context.platformVersion,
            }),
            'appium:automationName': 'UiAutomator2',
            'appium:orientation': 'PORTRAIT',
            ...(context.appPath && { 'appium:app': context.appPath }),
            'appium:appWaitActivity': androidAppWaitActivity,
            'appium:newCommandTimeout': 240,
            'sauce:options': {
                build: context.buildName,
                appiumVersion: process.env.SAUCE_APPIUM_VERSION || '2.0.0',
            },
        };
    }

    if (context.platform === 'android') {
        return {
            'wdio:maxInstances': 5,
            platformName: 'Android',
            'appium:deviceName': context.deviceName,
            ...(context.platformVersion && {
                'appium:platformVersion': context.platformVersion,
            }),
            'appium:automationName': 'UiAutomator2',
            'appium:orientation': 'PORTRAIT',
            'sauce:options': {
                // Keep the device connected between tests.
                cacheId: process.env.SAUCE_CACHE_ID || 'jsy1v49pn10',
                idleTimeout: Number(process.env.SAUCE_IDLE_TIMEOUT || 180),
                name: process.env.SAUCE_SESSION_NAME || 'wdio-demo-app-test',
                build: context.buildName,
            },
            'appium:newCommandTimeout': 240,
            ...(context.appPath && { 'appium:app': context.appPath }),
            'appium:appWaitActivity': androidAppWaitActivity,
            'appium:language': 'en',
            'appium:locale': 'en',
        };
    }

    return {
        ...(context.isRealDevice && { 'wdio:maxInstances': 5 }),
        platformName: 'iOS',
        'appium:deviceName': context.deviceName,
        ...(context.platformVersion && {
            'appium:platformVersion': context.platformVersion,
        }),
        'appium:automationName': 'XCUITest',
        'appium:orientation': 'PORTRAIT',
        ...(context.appPath && { 'appium:app': context.appPath }),
        'appium:newCommandTimeout': 240,
        'sauce:options': {
            build: context.buildName,
        },
    };
}

function appCapabilities(context: RunContext): WebdriverIO.Capabilities {
    return context.target === 'saucelabs'
        ? sauceAppCapabilities(context)
        : localAppCapabilities(context);
}

function browserCapabilities(context: RunContext): WebdriverIO.Capabilities {
    const browserName = process.env.BROWSER_NAME
        || (context.platform === 'ios' ? 'safari' : 'chrome');
    const sauceOptions = context.target === 'saucelabs'
        ? { 'sauce:options': { build: context.buildName } }
        : {};

    if (context.platform === 'android') {
        return {
            platformName: 'Android',
            browserName,
            'wdio:maxInstances': 1,
            'appium:deviceName': context.deviceName,
            ...(context.platformVersion && {
                'appium:platformVersion': context.platformVersion,
            }),
            'appium:automationName': 'UiAutomator2',
            'appium:orientation': 'PORTRAIT',
            'appium:newCommandTimeout': 240,
            'wdio:enforceWebDriverClassic': true,
            ...sauceOptions,
        };
    }

    return {
        platformName: 'iOS',
        browserName,
        'wdio:maxInstances': 1,
        'appium:deviceName': context.deviceName,
        ...(context.platformVersion && {
            'appium:platformVersion': context.platformVersion,
        }),
        'appium:automationName': 'XCUITest',
        'appium:orientation': 'PORTRAIT',
        'appium:newCommandTimeout': 240,
        ...sauceOptions,
    };
}

export function createMobileConfig(
    options: CreateMobileConfigOptions = {},
): WebdriverIO.Config {
    const requestedType = options.type ?? 'app';
    const suiteName = options.suite
        ?? (requestedType === 'browser'
            ? 'browser'
            : resolveSuiteName(process.env.WDIO_SUITE, 'app'));
    // The suite is the source of truth: browser suites use browser
    // capabilities and Cucumber suites use the Cucumber framework.
    const type: TestType = suiteName === 'browser' ? 'browser' : 'app';
    const framework = suiteName === 'cucumber' ? 'cucumber' : 'mocha';
    const target = options.target ?? resolveTarget();
    const platform = options.platform ?? resolvePlatform();
    const isRealDevice = readBoolean('IS_REAL_DEVICE', false);
    const suite = getSuite(suiteName, platform, isRealDevice);
    const remoteCapabilities = target === 'remote'
        ? resolveRemoteCapabilities()
        : undefined;

    if (
        target === 'remote'
        && type === 'app'
        && !envFirst('APP')
        && !hasRemoteAppTarget(remoteCapabilities)
    ) {
        throw new Error(
            'WDIO_TARGET=remote requires APP (or an appium:app, appium:appPackage, '
            + 'or appium:bundleId entry in APPIUM_CAPABILITIES_JSON).',
        );
    }

    const context: RunContext = {
        target,
        platform,
        type,
        suite: suiteName,
        isRealDevice,
        deviceName: resolveDeviceName(target, platform, type, isRealDevice),
        platformVersion: resolvePlatformVersion(target, platform, type, isRealDevice),
        appPath: resolveAppPath(target, platform),
        buildName: resolveBuildName(target, platform, isRealDevice),
    };
    const capability = type === 'app'
        ? appCapabilities(context)
        : browserCapabilities(context);

    const config: WebdriverIO.Config = {
        ...sharedConfig,
        ...providerConfig(context),
        specs: suite.specs,
        ...(suite.exclude && { exclude: suite.exclude }),
        capabilities: [
            {
                ...capability,
                ...(remoteCapabilities ?? {}),
            },
        ],
    };

    if (framework !== 'cucumber') {
        return config;
    }

    delete config.mochaOpts;
    const cucumberConfig = {
        ...config,
        framework: 'cucumber' as const,
        cucumberOpts: {
            tags: platform === 'ios' ? '@ios' : '@android',
            require: [join(configDirectory, '..', 'tests', 'steps', '**', '*.ts')],
            backtrace: false,
            compiler: [],
            dryRun: false,
            failFast: false,
            snippets: true,
            source: true,
            strict: true,
            timeout: 20000,
            ignoreUndefinedDefinitions: false,
            scenarioLevelReporter: false,
        },
        afterStep: async (
            step: Frameworks.PickleStep,
            _scenario: unknown,
            result: Frameworks.PickleResult,
        ) => {
            if (result.passed) {
                return;
            }
            await captureFailureScreenshot(step.text || 'cucumber-step');
        },
    };

    return cucumberConfig as WebdriverIO.Config;
}
