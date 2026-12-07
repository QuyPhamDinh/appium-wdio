import { join } from 'node:path';
import url from 'node:url';
import type { Options } from '@wdio/types';
import { config as sharedConfig } from './wdio.shared.conf.js';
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
export type Framework = 'mocha' | 'cucumber';

const TARGETS: Target[] = ['local', 'saucelabs', 'remote'];
const SUITE_NAMES: SuiteName[] = ['app', 'app-ci', 'biometrics', 'browser', 'cucumber'];
const configDirectory = url.fileURLToPath(new URL('.', import.meta.url));
const isGitHubActions = process.env.GITHUB_ACTIONS === 'true';

interface RunContext {
    target: Target;
    platform: Platform;
    type: TestType;
    suite: SuiteName;
    isRealDevice: boolean;
    deviceName: string;
    platformVersion?: string;
    appPath: string;
    buildName: string;
}

export interface CreateMobileConfigOptions {
    type?: TestType;
    target?: Target;
    platform?: Platform;
    suite?: SuiteName;
    framework?: Framework;
}

function envFirst(...names: string[]): string | undefined {
    for (const name of names) {
        const value = process.env[name];
        if (value !== undefined && value !== '') {
            return value;
        }
    }
    return undefined;
}

function readBoolean(name: string, fallback: boolean): boolean {
    const value = process.env[name];
    if (value === undefined || value === '') {
        return fallback;
    }
    return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

export function resolveTarget(value = process.env.WDIO_TARGET): Target {
    const target = (value ?? 'local').toLowerCase() as Target;
    if (!TARGETS.includes(target)) {
        throw new Error(
            `Unsupported WDIO_TARGET "${value}". Expected one of: ${TARGETS.join(', ')}.`,
        );
    }
    return target;
}

export function resolvePlatform(value = process.env.PLATFORM): Platform {
    const platform = (value ?? '').toLowerCase() as Platform;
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
    if (!value) {
        return fallback;
    }
    if (!SUITE_NAMES.includes(value as SuiteName)) {
        throw new Error(
            `Unsupported WDIO_SUITE "${value}". Expected one of: ${SUITE_NAMES.join(', ')}.`,
        );
    }
    return value as SuiteName;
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
    return platform === 'ios' ? 'iPhone 16 Pro' : 'Pixel 10';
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
    return platform === 'ios' ? '18.2' : '17.0';
}

function resolveAppPath(target: Target, platform: Platform): string {
    const override = process.env.APP;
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
                connectionRetryTimeout: process.env.IOS_APP_PREINSTALLED === 'true'
                    ? 420000
                    : 300000,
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
            logLevel: 'silent',
            ...(!context.isRealDevice && { maxInstances: 25 }),
            ...(context.platform === 'android' && !context.isRealDevice && {
                autoXvfb: false,
            }),
        };
    case 'remote':
        return {
            hostname: process.env.APPIUM_HOST || 'localhost',
            port: Number(process.env.APPIUM_PORT || 4723),
            path: process.env.APPIUM_PATH || '/',
            protocol: process.env.APPIUM_PROTOCOL || 'http',
            user: process.env.APPIUM_USER,
            key: process.env.APPIUM_KEY,
            connectionRetryTimeout: 180000,
            specFileRetries: 1,
            ...(context.platform === 'android' && { autoXvfb: false }),
        };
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
            'appium:app': context.appPath,
            'appium:appWaitActivity': 'com.wdiodemoapp.MainActivity',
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

    return {
        platformName: 'iOS',
        'wdio:maxInstances': 1,
        'appium:deviceName': context.deviceName,
        ...(context.platformVersion && {
            'appium:platformVersion': context.platformVersion,
        }),
        ...(envFirst('IOS_UDID', 'DEVICE_UDID') && {
            'appium:udid': envFirst('IOS_UDID', 'DEVICE_UDID'),
        }),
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
        'appium:app': context.appPath,
        'appium:bundleId': 'org.wdiodemoapp',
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
            'appium:app': context.appPath,
            'appium:appWaitActivity': 'com.wdiodemoapp.MainActivity',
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
            'appium:app': context.appPath,
            'appium:appWaitActivity': 'com.wdiodemoapp.MainActivity',
            'appium:language': 'en',
            'appium:locale': 'en',
        };
    }

    return {
        platformName: 'iOS',
        'appium:deviceName': context.deviceName,
        ...(context.platformVersion && {
            'appium:platformVersion': context.platformVersion,
        }),
        'appium:automationName': 'XCUITest',
        'appium:orientation': 'PORTRAIT',
        'appium:app': context.appPath,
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
    const type = options.type ?? 'app';
    const target = options.target ?? resolveTarget();
    const platform = options.platform ?? resolvePlatform();
    const suiteName = options.suite
        ?? (type === 'browser'
            ? 'browser'
            : resolveSuiteName(process.env.WDIO_SUITE, 'app'));
    const framework = options.framework ?? 'mocha';
    const isRealDevice = readBoolean('IS_REAL_DEVICE', false);
    const suite = getSuite(suiteName, platform, isRealDevice);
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

    const config: WebdriverIO.Config = {
        ...sharedConfig,
        ...providerConfig(context),
        specs: suite.specs,
        ...(suite.exclude && { exclude: suite.exclude }),
        capabilities: [
            type === 'app' ? appCapabilities(context) : browserCapabilities(context),
        ],
    };

    if (framework !== 'cucumber') {
        return config;
    }

    delete config.mochaOpts;
    return {
        ...config,
        framework: 'cucumber',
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
    };
}
