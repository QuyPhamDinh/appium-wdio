import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resetEnv, setEnv } from './test-env.js';

const {
    createMobileConfig,
    resolvePlatform,
    resolveSuiteName,
    resolveTarget,
} = await import('../../config/providers.js');

type Capability = Record<string, unknown>;

function firstCapability(config: WebdriverIO.Config): Capability {
    const capabilities = config.capabilities;
    assert.ok(Array.isArray(capabilities) && capabilities.length > 0);
    return capabilities[0] as unknown as Capability;
}

function serviceNames(config: WebdriverIO.Config): string[] {
    return (config.services ?? []).map((service) => (
        Array.isArray(service) ? String(service[0]) : String(service)
    ));
}

const simulatorPin = JSON.parse(
    readFileSync(
        fileURLToPath(new URL('../../ci/simulator.json', import.meta.url)),
        'utf8',
    ),
) as { device?: string; runtime?: string };
const pinnedDevice = simulatorPin.device ?? 'iPhone 16 Pro';
const pinnedVersion = simulatorPin.runtime?.match(/\d+(?:\.\d+)*/)?.[0] ?? '18.5';

afterEach(() => resetEnv());

describe('resolveTarget', () => {
    it('defaults to local', () => {
        assert.equal(resolveTarget(), 'local');
    });

    it('trims and lowercases the target', () => {
        assert.equal(resolveTarget(' SAUCELABS '), 'saucelabs');
    });

    it('rejects unknown targets', () => {
        assert.throws(() => resolveTarget('browserstack'), /Unsupported WDIO_TARGET/);
    });
});

describe('resolvePlatform', () => {
    it('trims and lowercases the platform', () => {
        assert.equal(resolvePlatform(' iOS '), 'ios');
    });

    it('rejects missing or unknown platforms', () => {
        assert.throws(() => resolvePlatform(), /Set PLATFORM/);
        assert.throws(() => resolvePlatform('web'), /Set PLATFORM/);
    });
});

describe('resolveSuiteName', () => {
    it('falls back when no suite is set', () => {
        assert.equal(resolveSuiteName(undefined, 'app'), 'app');
        assert.equal(resolveSuiteName('   ', 'browser'), 'browser');
    });

    it('trims valid suite names', () => {
        assert.equal(resolveSuiteName(' cucumber ', 'app'), 'cucumber');
    });

    it('rejects unknown suites', () => {
        assert.throws(() => resolveSuiteName('smoke', 'app'), /Unsupported WDIO_SUITE/);
    });
});

describe('createMobileConfig', () => {
    it('builds a local Android app config from defaults', () => {
        setEnv({ WDIO_TARGET: 'local', PLATFORM: 'android', WDIO_SUITE: 'app' });

        const config = createMobileConfig();
        const capability = firstCapability(config);

        assert.equal(config.framework, 'mocha');
        assert.deepEqual(config.specs, ['../tests/specs/**/app*.spec.ts']);
        assert.equal(capability.platformName, 'Android');
        assert.equal(capability['appium:automationName'], 'UiAutomator2');
        assert.equal(capability['appium:deviceName'], 'Pixel 10');
        assert.equal(capability['appium:platformVersion'], '17.0');
        assert.equal(capability['appium:udid'], 'emulator-5554');
        assert.equal(capability['appium:appWaitActivity'], 'com.wdiodemoapp.MainActivity');
        assert.match(String(capability['appium:app']), /android\.wdio\.native\.app\.v2\.2\.0\.apk$/);
        assert.ok(serviceNames(config).includes('appium'));
    });

    it('reads local iOS defaults from the CI simulator pin', () => {
        setEnv({ WDIO_TARGET: 'local', PLATFORM: 'ios', WDIO_SUITE: 'app' });

        const config = createMobileConfig();
        const capability = firstCapability(config);

        assert.equal(capability.platformName, 'iOS');
        assert.equal(capability['appium:automationName'], 'XCUITest');
        assert.equal(capability['appium:deviceName'], pinnedDevice);
        assert.equal(capability['appium:platformVersion'], pinnedVersion);
        assert.equal(capability['appium:bundleId'], 'org.wdiodemoapp');
        assert.equal(capability['appium:autoFillPasswords'], false);
        assert.equal(capability['wdio:maxInstances'], 1);
        assert.match(String(capability['appium:app']), /wdiodemoapp\.app$/);
    });

    it('uses explicit device and version overrides', () => {
        setEnv({
            WDIO_TARGET: 'local',
            PLATFORM: 'ios',
            DEVICE_NAME: 'Custom Phone',
            PLATFORM_VERSION: '99.9',
            IOS_UDID: 'custom-udid',
        });

        const capability = firstCapability(createMobileConfig());

        assert.equal(capability['appium:deviceName'], 'Custom Phone');
        assert.equal(capability['appium:platformVersion'], '99.9');
        assert.equal(capability['appium:udid'], 'custom-udid');
    });

    it('infers browser capabilities from the browser suite', () => {
        setEnv({
            WDIO_TARGET: 'local',
            PLATFORM: 'ios',
            WDIO_SUITE: 'browser',
            BROWSER_NAME: 'firefox',
        });

        const config = createMobileConfig({ type: 'app' });
        const capability = firstCapability(config);

        assert.equal(config.framework, 'mocha');
        assert.deepEqual(config.specs, ['../tests/specs/**/browser*.spec.ts']);
        assert.equal(capability.browserName, 'firefox');
        assert.equal(capability['appium:deviceName'], 'iPhone 15');
        assert.equal(capability['appium:platformVersion'], '17.2');
        assert.equal('appium:app' in capability, false);
    });

    it('infers the Cucumber framework from the cucumber suite', () => {
        setEnv({
            WDIO_TARGET: 'local',
            PLATFORM: 'android',
            WDIO_SUITE: 'cucumber',
        });

        const config = createMobileConfig({ type: 'app' });
        const cucumberOpts = config.cucumberOpts as { tags?: string };
        const afterStep = (config as { afterStep?: unknown }).afterStep;

        assert.equal(config.framework, 'cucumber');
        assert.deepEqual(config.specs, ['../tests/features/**/*.feature']);
        assert.equal(config.mochaOpts, undefined);
        assert.equal(cucumberOpts.tags, '@android');
        assert.equal(typeof afterStep, 'function');
    });

    it('rejects the biometrics suite on a real device', () => {
        setEnv({
            WDIO_TARGET: 'local',
            PLATFORM: 'android',
            WDIO_SUITE: 'biometrics',
            IS_REAL_DEVICE: 'true',
        });

        assert.throws(() => createMobileConfig(), /biometrics suite requires/);
    });

    it('requires APP for remote app runs', () => {
        setEnv({
            WDIO_TARGET: 'remote',
            PLATFORM: 'android',
            WDIO_SUITE: 'app',
        });

        assert.throws(() => createMobileConfig(), /requires APP/);
    });

    it('defaults the remote port from the protocol', () => {
        setEnv({
            WDIO_TARGET: 'remote',
            PLATFORM: 'android',
            APP: 'https://example.com/app.apk',
        });

        const httpConfig = createMobileConfig();
        assert.equal(httpConfig.protocol, 'http');
        assert.equal(httpConfig.port, 4723);

        resetEnv();
        setEnv({
            WDIO_TARGET: 'remote',
            PLATFORM: 'android',
            APP: 'https://example.com/app.apk',
            APPIUM_PROTOCOL: 'https',
            APPIUM_HOST: 'appium.example.com',
        });

        const httpsConfig = createMobileConfig();
        const capability = firstCapability(httpsConfig);

        assert.equal(httpsConfig.protocol, 'https');
        assert.equal(httpsConfig.port, 443);
        assert.equal(httpsConfig.hostname, 'appium.example.com');
        assert.equal(httpsConfig.path, '/');
        assert.equal(capability['appium:app'], 'https://example.com/app.apk');
        assert.equal('sauce:options' in capability, false);
    });

    it('accepts remote headers and capability overrides', () => {
        setEnv({
            WDIO_TARGET: 'remote',
            PLATFORM: 'android',
            APPIUM_HEADERS: JSON.stringify({ Authorization: 'Bearer token' }),
            APPIUM_CAPABILITIES_JSON: JSON.stringify({
                'appium:app': 'https://example.com/caps.apk',
                'appium:deviceName': 'Cloud Pixel',
            }),
        });

        const config = createMobileConfig();
        const capability = firstCapability(config);

        assert.deepEqual(config.headers, { Authorization: 'Bearer token' });
        assert.equal(capability['appium:app'], 'https://example.com/caps.apk');
        assert.equal(capability['appium:deviceName'], 'Cloud Pixel');
    });

    it('accepts an app target from appium:options', () => {
        setEnv({
            WDIO_TARGET: 'remote',
            PLATFORM: 'android',
            APPIUM_CAPABILITIES_JSON: JSON.stringify({
                'appium:options': { app: 'https://example.com/options.apk' },
            }),
        });

        const capability = firstCapability(createMobileConfig());

        assert.deepEqual(capability['appium:options'], {
            app: 'https://example.com/options.apk',
        });
    });

    it('rejects malformed remote settings', () => {
        setEnv({
            WDIO_TARGET: 'remote',
            PLATFORM: 'android',
            APP: 'https://example.com/app.apk',
            APPIUM_PORT: '70000',
        });
        assert.throws(() => createMobileConfig(), /APPIUM_PORT/);

        resetEnv();
        setEnv({
            WDIO_TARGET: 'remote',
            PLATFORM: 'android',
            APP: 'https://example.com/app.apk',
            APPIUM_PORT: '47.23',
        });
        assert.throws(() => createMobileConfig(), /APPIUM_PORT/);

        resetEnv();
        setEnv({
            WDIO_TARGET: 'remote',
            PLATFORM: 'android',
            APP: 'https://example.com/app.apk',
            APPIUM_PROTOCOL: 'ftp',
        });
        assert.throws(() => createMobileConfig(), /APPIUM_PROTOCOL/);

        resetEnv();
        setEnv({
            WDIO_TARGET: 'remote',
            PLATFORM: 'android',
            APP: 'https://example.com/app.apk',
            APPIUM_HEADERS: '{',
        });
        assert.throws(() => createMobileConfig(), /APPIUM_HEADERS must be valid JSON/);

        resetEnv();
        setEnv({
            WDIO_TARGET: 'remote',
            PLATFORM: 'android',
            APP: 'https://example.com/app.apk',
            APPIUM_HEADERS: JSON.stringify({ Authorization: 42 }),
        });
        assert.throws(() => createMobileConfig(), /APPIUM_HEADERS\["Authorization"\] must be a string/);

        resetEnv();
        setEnv({
            WDIO_TARGET: 'remote',
            PLATFORM: 'android',
            APP: 'https://example.com/app.apk',
            APPIUM_CAPABILITIES_JSON: '[]',
        });
        assert.throws(() => createMobileConfig(), /APPIUM_CAPABILITIES_JSON must be a JSON object/);
    });

    it('builds a Sauce Labs emulator config', () => {
        setEnv({
            WDIO_TARGET: 'saucelabs',
            PLATFORM: 'android',
            SAUCE_USERNAME: 'sauce-user',
            SAUCE_ACCESS_KEY: 'sauce-key',
        });

        const config = createMobileConfig();
        const capability = firstCapability(config);
        const sauceOptions = capability['sauce:options'] as Record<string, unknown>;

        assert.equal(config.logLevel, 'warn');
        assert.equal(config.maxInstances, 25);
        assert.ok(serviceNames(config).includes('sauce'));
        assert.equal(capability['appium:deviceName'], 'Google Pixel 7 Pro GoogleAPI Emulator');
        assert.equal(capability['appium:platformVersion'], '13.0');
        assert.equal(typeof sauceOptions.build, 'string');
        assert.equal(sauceOptions.appiumVersion, '2.0.0');
    });

    it('sets iOS real-device Sauce concurrency and identifiers', () => {
        setEnv({
            WDIO_TARGET: 'saucelabs',
            PLATFORM: 'ios',
            IS_REAL_DEVICE: 'true',
        });

        const capability = firstCapability(createMobileConfig());

        assert.equal(capability['wdio:maxInstances'], 5);
        assert.equal(capability['appium:deviceName'], 'iPhone 14');
        assert.equal(capability['appium:platformVersion'], '16.2');
        assert.equal(capability['appium:bundleId'], undefined);
    });
});
