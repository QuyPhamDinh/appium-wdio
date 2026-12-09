/**
 * Environment hygiene for the offline unit tests.
 *
 * The config helpers read a lot of ambient variables. Clear the ones this
 * repository owns before a test file imports the modules under test, then
 * restore that clean baseline after each test so cases stay independent.
 */
const MANAGED_ENV = [
    'WDIO_TARGET',
    'PLATFORM',
    'WDIO_SUITE',
    'DEVICE_NAME',
    'PLATFORM_VERSION',
    'APP',
    'IS_REAL_DEVICE',
    'BUILD_NAME',
    'ANDROID_DEVICE_NAME',
    'ANDROID_PLATFORM_VERSION',
    'ANDROID_UDID',
    'IOS_DEVICE_NAME',
    'IOS_PLATFORM_VERSION',
    'IOS_UDID',
    'DEVICE_UDID',
    'APPIUM_PROTOCOL',
    'APPIUM_PORT',
    'APPIUM_HOST',
    'APPIUM_PATH',
    'APPIUM_USER',
    'APPIUM_KEY',
    'APPIUM_HEADERS',
    'APPIUM_CAPABILITIES_JSON',
    'APP_ANDROID_PACKAGE',
    'APP_ANDROID_APP_WAIT_ACTIVITY',
    'APP_IOS_BUNDLE_ID',
    'APP_IOS_WEBVIEW_BUNDLE_IDS',
    'APP_DEEP_LINK_SCHEME',
    'APP_WEBVIEW_URL',
    'APP_WEBVIEW_TITLE_PATTERN',
    'IOS_WDA_DERIVED_DATA_PATH',
    'IOS_WDA_URL',
    'IOS_APP_PREINSTALLED',
    'GITHUB_ACTIONS',
    'SAUCE_USERNAME',
    'SAUCE_ACCESS_KEY',
    'REGION',
    'SAUCE_APPIUM_VERSION',
    'SAUCE_CACHE_ID',
    'SAUCE_IDLE_TIMEOUT',
    'SAUCE_SESSION_NAME',
    'BROWSER_NAME',
];

for (const key of MANAGED_ENV) {
    delete process.env[key];
}

const BASELINE = { ...process.env };

export function setEnv(values: Record<string, string | undefined>): void {
    for (const [key, value] of Object.entries(values)) {
        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
    }
}

export function resetEnv(): void {
    for (const key of Object.keys(process.env)) {
        if (!(key in BASELINE)) {
            delete process.env[key];
        }
    }
    for (const [key, value] of Object.entries(BASELINE)) {
        process.env[key] = value;
    }
}
