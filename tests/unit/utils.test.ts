import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { resetEnv } from './test-env.js';

const {
    byResourceId,
    byTestId,
    createAppRelaunchHook,
    getAppId,
    isSwitchActive,
    selectPlatform,
} = await import('../helpers/Utils.js');

type DriverMock = {
    isAndroid: boolean;
    isIOS: boolean;
    capabilities: Record<string, unknown>;
    execute: (command: string, args: Record<string, unknown>) => Promise<void>;
    switchContext: (context: string) => Promise<void>;
};

type Call = [string, unknown];

function installDriver(options: {
    isAndroid: boolean;
    capabilities?: Record<string, unknown>;
}): Call[] {
    const calls: Call[] = [];
    const driver: DriverMock = {
        isAndroid: options.isAndroid,
        isIOS: !options.isAndroid,
        capabilities: options.capabilities ?? {},
        execute: async (command, args) => {
            calls.push([command, args]);
        },
        switchContext: async (context) => {
            calls.push(['switchContext', context]);
        },
    };

    (globalThis as unknown as { driver: DriverMock }).driver = driver;
    return calls;
}

function elementMock(attributes: {
    checked?: string;
    text?: string;
}): ChainablePromiseElement {
    return {
        getAttribute: async (name: string) => (
            name === 'checked' ? attributes.checked : undefined
        ),
        getText: async () => attributes.text ?? '',
    } as unknown as ChainablePromiseElement;
}

afterEach(() => {
    resetEnv();
    delete (globalThis as unknown as { driver?: DriverMock }).driver;
});

describe('selector helpers', () => {
    it('builds accessibility and resource ID selectors', () => {
        assert.equal(byTestId('login-screen'), '~login-screen');
        assert.equal(
            byResourceId('com.wdiodemoapp:id/button'),
            '//*[@resource-id="com.wdiodemoapp:id/button"]',
        );
    });
});

describe('selectPlatform', () => {
    it('selects the Android value on Android', () => {
        installDriver({ isAndroid: true });

        assert.equal(selectPlatform({ android: 'a', ios: 'i' }), 'a');
    });

    it('selects the iOS value on iOS', () => {
        installDriver({ isAndroid: false });

        assert.equal(selectPlatform({ android: 'a', ios: 'i' }), 'i');
    });
});

describe('isSwitchActive', () => {
    it('reads the checked attribute on Android', async () => {
        installDriver({ isAndroid: true });

        assert.equal(await isSwitchActive(elementMock({ checked: 'true' })), true);
        assert.equal(await isSwitchActive(elementMock({ checked: 'false' })), false);
    });

    it('reads the label text on iOS', async () => {
        installDriver({ isAndroid: false });

        assert.equal(await isSwitchActive(elementMock({ text: '1' })), true);
        assert.equal(await isSwitchActive(elementMock({ text: '0' })), false);
    });
});

describe('getAppId', () => {
    it('prefers the Android capability and falls back to the configured package', () => {
        installDriver({
            isAndroid: true,
            capabilities: { 'appium:appPackage': 'com.example.custom' },
        });
        assert.equal(getAppId(), 'com.example.custom');

        installDriver({ isAndroid: true });
        assert.equal(getAppId(), 'com.wdiodemoapp');
    });

    it('prefers the iOS capability and falls back to the configured bundle', () => {
        installDriver({
            isAndroid: false,
            capabilities: { 'appium:bundleId': 'com.example.custom' },
        });
        assert.equal(getAppId(), 'com.example.custom');

        installDriver({ isAndroid: false });
        assert.equal(getAppId(), 'org.wdiodemoapp');
    });
});

describe('createAppRelaunchHook', () => {
    it('does not relaunch on the first test but always switches to the native context', async () => {
        const calls = installDriver({
            isAndroid: true,
            capabilities: { 'appium:appPackage': 'com.example.app' },
        });
        const hook = createAppRelaunchHook();

        await hook();

        assert.deepEqual(calls, [['switchContext', 'NATIVE_APP']]);
    });

    it('relaunches the Android app before later tests', async () => {
        const calls = installDriver({
            isAndroid: true,
            capabilities: { 'appium:appPackage': 'com.example.app' },
        });
        const hook = createAppRelaunchHook();

        await hook();
        await hook();

        assert.deepEqual(calls.slice(1), [
            ['mobile: terminateApp', { appId: 'com.example.app' }],
            ['mobile: activateApp', { appId: 'com.example.app' }],
            ['switchContext', 'NATIVE_APP'],
        ]);
    });

    it('relaunches the iOS app with the bundle ID before later tests', async () => {
        const calls = installDriver({
            isAndroid: false,
            capabilities: { 'appium:bundleId': 'com.example.app' },
        });
        const hook = createAppRelaunchHook();

        await hook();
        await hook();

        assert.deepEqual(calls.slice(1), [
            ['mobile: terminateApp', { bundleId: 'com.example.app' }],
            ['mobile: launchApp', { bundleId: 'com.example.app' }],
            ['switchContext', 'NATIVE_APP'],
        ]);
    });
});
