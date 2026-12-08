import { APP_CONFIG } from './AppConfig.js';

export type DeepLinkOptions = {
    scheme?: string;
    appId?: string;
};

/** Build an accessibility ID selector supported by both mobile drivers. */
export function byTestId(id: string): string {
    return `~${id}`;
}

/** Build an Android resource ID selector for views that expose resource IDs. */
export function byResourceId(id: string): string {
    return `//*[@resource-id="${id}"]`;
}

/** Keep platform selection at the helper boundary for shared workflows. */
export function selectPlatform<T>(options: { ios: T; android: T }): T {
    return driver.isAndroid ? options.android : options.ios;
}

/** Read the active state of a native switch across Appium drivers. */
export async function isSwitchActive(element: ChainablePromiseElement): Promise<boolean> {
    const readState = selectPlatform({
        android: async () => (await element.getAttribute('checked')) === 'true',
        ios: async () => (await element.getText()) === '1',
    });
    return readState();
}

/**
 * Dismiss the mobile keyboard if visible by tapping outside it.
 * Avoids `driver.hideKeyboard()`, which can fail on iOS with XCTest Code=1.
 */
export async function dismissKeyboardIfShown(
    fallbackTarget: ChainablePromiseElement,
    options: { waitForClickable?: boolean } = {},
): Promise<void> {
    if (!driver.isMobile || !(await driver.isKeyboardShown())) {
        return;
    }

    if (options.waitForClickable) {
        await fallbackTarget.waitForClickable();
    } else {
        await fallbackTarget.waitForDisplayed();
    }
    await fallbackTarget.click();
    await driver.waitUntil(async () => !(await driver.isKeyboardShown()), {
        timeout: 2000,
        interval: 100,
    }).catch(() => undefined);
}

/**
 * Dismiss the Android "app isn't responding" dialog if one is shown.
 *
 * GitHub Actions emulators occasionally raise an ANR for the Pixel Launcher
 * while the demo app is starting. The dialog belongs to the `android` package
 * and steals focus from the app under test, so dismiss it and let the caller
 * retry whatever it was waiting for.
 *
 * @returns `true` when a dialog was dismissed
 */
export async function dismissAndroidAnrDialog(): Promise<boolean> {
    if (!driver.isAndroid) {
        return false;
    }

    const waitButton = $('android=new UiSelector().resourceId("android:id/aerr_wait")');
    if (!(await waitButton.isDisplayed().catch(() => false))) {
        return false;
    }

    try {
        await waitButton.click();
    } catch {
        return false;
    }
    return true;
}

/**
 * Type text into a non-secure field.
 *
 * On iOS, focus the field and wait for the software keyboard before bulk
 * typing so leading keystrokes are not dropped during keyboard presentation,
 * then verify the resulting text and retry if any characters were missed.
 */
export async function typeText(element: ChainablePromiseElement, text: string): Promise<void> {
    if (!driver.isIOS) {
        await element.setValue(text);
        return;
    }

    if (text === '') {
        await element.clearValue();
        return;
    }

    let actualText = '';
    const maxAttempts = 3;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        await element.click();
        if (!(await driver.isKeyboardShown())) {
            await driver.waitUntil(async () => driver.isKeyboardShown(), {
                timeout: 2500,
                interval: 100,
            }).catch(() => undefined);
        }
        await element.setValue(text);

        const matched = await driver.waitUntil(
            async () => {
                actualText = await element.getText();
                return actualText === text;
            },
            {
                timeout: 1000,
                interval: 100,
            },
        ).catch(() => false);

        if (matched) {
            return;
        }
    }

    throw new Error(
        `Text did not match after ${maxAttempts} attempts: expected ${JSON.stringify(text)}, got ${JSON.stringify(actualText)}`,
    );
}

async function dismissIosStrongPasswordPrompt(): Promise<void> {
    const chooseOwnButton = $(
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Choose My Own Password" OR label == "Choose My Own Password")',
    );
    if (await chooseOwnButton.isDisplayed().catch(() => false)) {
        await chooseOwnButton.click().catch(() => undefined);
        return;
    }

    const otherOptionsButton = $(
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS "Other Options" OR label CONTAINS "Other Options" OR name == "Other Passwords" OR label == "Other Passwords")',
    );
    if (await otherOptionsButton.isDisplayed().catch(() => false)) {
        await otherOptionsButton.click().catch(() => undefined);
        await chooseOwnButton.waitForDisplayed({ timeout: 2000 }).catch(() => undefined);
        if (await chooseOwnButton.isDisplayed().catch(() => false)) {
            await chooseOwnButton.click().catch(() => undefined);
        }
    }
}

async function isIosStrongPasswordCoverActive(element: ChainablePromiseElement): Promise<boolean> {
    const coverText = $(
        '-ios predicate string:value CONTAINS "Automatic Strong Password" OR label CONTAINS "Automatic Strong Password" OR name CONTAINS "Automatic Strong Password"',
    );
    if (await coverText.isDisplayed().catch(() => false)) {
        return true;
    }

    const value = await element.getAttribute('value').catch(() => '');
    return typeof value === 'string' && /Automatic Strong Password/i.test(value);
}

/**
 * Type text into a masked/secure field.
 *
 * iOS 18 shows an "Automatic Strong Password" AutoFill cover view over
 * `newPassword` fields when Password AutoFill is active. Dismiss any strong
 * password prompt before typing and retry once if the cover view still
 * intercepts input.
 */
export async function typeSecureText(element: ChainablePromiseElement, text: string): Promise<void> {
    if (!driver.isIOS) {
        await element.setValue(text);
        return;
    }

    if (text === '') {
        await element.clearValue();
        return;
    }

    for (let attempt = 0; attempt < 2; attempt++) {
        await element.click();
        await dismissIosStrongPasswordPrompt();
        await element.setValue(text);
        if (!(await isIosStrongPasswordCoverActive(element))) {
            return;
        }
        await dismissIosStrongPasswordPrompt();
        await element.clearValue().catch(() => undefined);
    }
}

/**
 * Get the time difference in seconds
 */
export function timeDifference (string: string, start:number, end:number) {
    const elapsed = (end - start) / 1000;
    console.log(`${string} It took ${elapsed} seconds.`);
}

/**
 * iOS sims and real devices can be distinguished by their UDID. Based on these sources there is a diff in the UDIDS
 * - https://blog.diawi.com/2018/10/15/2018-apple-devices-and-their-new-udid-format/
 * - https://www.theiphonewiki.com/wiki/UDID
 * iOS sims have more than 1 `-` in the UDID and the UDID is being
 */
export function isIosRealDevice(){
    const realDeviceRegex = /^[a-f0-9]{25}|[a-f0-9]{40}$/i;

    return 'appium:udid' in driver.capabilities && realDeviceRegex.test(driver.capabilities['appium:udid'] as string);
}

/**
 * Create a cross platform solution for opening a deep link
 */
export async function openDeepLinkUrl(url:string, options: DeepLinkOptions = {}) {
    const prefix = options.scheme ?? APP_CONFIG.deepLinkScheme;
    const deepLinkUrl = `${ prefix }${ url }`;

    if (driver.isAndroid) {
        // Life is so much easier
        return driver.execute('mobile:deepLink', {
            url: deepLinkUrl,
            package: options.appId ?? APP_CONFIG.androidPackage,
        });
    }

    // We can use `driver.url` on iOS simulators, but not on iOS real devices. The reason is that iOS real devices
    // open Siri when you call `driver.url('')` to use a deep link. This means that real devices need to have a different implementation
    // then iOS sims

    // Check if we are a real device
    if (isIosRealDevice()){
        // Launch Safari to open the deep link
        await driver.execute('mobile: launchApp', { bundleId: 'com.apple.mobilesafari' });

        // Add the deep link url in Safari in the `URL`-field
        // This can be 2 different elements, or the button, or the text field
        // Use the predicate string because  the accessibility label will return 2 different types
        // of elements making it flaky to use. With predicate string we can be more precise
        const addressBarSelector = 'label == "Address" OR name == "URL"';
        const urlFieldSelector = 'type == "XCUIElementTypeTextField" && name CONTAINS "URL"';
        const addressBar = $(`-ios predicate string:${ addressBarSelector }`);
        const urlField = $(`-ios predicate string:${ urlFieldSelector }`);

        // Wait for the url button to appear and click on it so the text field will appear
        // iOS 13 now has the keyboard open by default because the URL field has focus when opening the Safari browser
        if (!(await driver.isKeyboardShown())) {
            await addressBar.waitForDisplayed();
            await addressBar.click();
        }

        // Submit the url and add a break
        await urlField.setValue(`${ deepLinkUrl }\uE007`);
    } else {
        // Else we ne are a simulator
        return await driver.execute('mobile:deepLink', {
            url: deepLinkUrl,
            bundleId: options.appId ?? APP_CONFIG.iosBundleId,
        });
    }

    /**
     * PRO TIP:
     * if you started the iOS device with `autoAcceptAlerts:true` in the capabilities then Appium will auto accept the alert that should
     * be shown now. You can then comment out the code below
     */
    // Wait for the notification and accept it
    // When using an iOS simulator you will only get the pop-up once, all the other times it won't be shown
    try {
        const openSelector = 'type == \'XCUIElementTypeButton\' && name CONTAINS \'Open\'';
        const openButton = $(`-ios predicate string:${ openSelector }`);
        // Assumption is made that the alert will be seen within 2 seconds, if not it did not appear
        await openButton.waitForDisplayed({ timeout: 2000 });
        await openButton.click();
    } catch {
        // ignore
    }
}

/**
 * relaunch the app by closing it and starting it again
 */
export async function relaunchApp(identifier:string) {
    await terminateApp(identifier);
    await activateDemoApp(identifier);

}

/** Terminate an app using the identifier key expected by the current driver. */
export async function terminateApp(identifier: string): Promise<void> {
    await driver.execute('mobile: terminateApp', {
        [driver.isAndroid ? 'appId' : 'bundleId']: identifier,
    });
}

/**
 * Send the demo app to the background without terminating its process.
 */
export async function sendAppToBackground() {
    if (driver.isAndroid) {
        await driver.pressKeyCode(3);
        return;
    }

    await driver.execute('mobile: pressButton', { name: 'home' });
}

/**
 * Get the demo app identifier for the current platform.
 */
export function getAppId(): string {
    const caps = driver.capabilities as Record<string, unknown>;
    if (driver.isAndroid) {
        return (caps['appium:appPackage'] as string | undefined) || APP_CONFIG.androidPackage;
    }

    return (caps['appium:bundleId'] as string | undefined) || APP_CONFIG.iosBundleId;
}

/**
 * Create a hook that relaunches the app before every test except the first.
 *
 * The first test starts with a fresh session, so relaunching it again only adds
 * startup time. Later tests need a clean app state, and switching back to the
 * native context makes the hook safe even if a previous test changed context.
 */
export function createAppRelaunchHook(): () => Promise<void> {
    let isFirstTest = true;

    return async () => {
        if (!isFirstTest) {
            await relaunchApp(getAppId());
        }
        isFirstTest = false;
        await driver.switchContext('NATIVE_APP');
    };
}

/**
 * Activate the demo app, starting it if needed.
 * On iOS, WebDriverAgent's launchApp activates an already-running app.
 */
export async function activateDemoApp(identifier:string) {
    await driver.execute(`mobile: ${driver.isAndroid ? 'activateApp' : 'launchApp'}`, {
        [driver.isAndroid ? 'appId' : 'bundleId']: identifier,
    });
}

type AppInfo = {
    processArguments: {
        env: { [key: string]: any };
        args: any[];
    };
    name: string;
    pid: number;
    bundleId: string;
};

/**
 * Typically, app dialogs are initiated by the application itself and can be interacted with via standard Appium commands. However, there are occasions
 * when a dialog is initiated by the operating system, rather than the app. An example of this is the "Touch/Face ID" permission dialog on iOS. This is happening
 * with `appium-xcuitest-driver` V6 and higher.
 * Since this dialog is outside the app's context, normal Appium interactions within the app context won't work. To interact with such dialogs, a strategy is to switch
 * the interaction context to the home screen. The `executeInHomeScreenContext` function is designed for this purpose. For iOS, it temporarily changes the
 * interaction context to the home screen (com.apple.springboard), allowing interaction with the system dialog, and then switches back to the original app context
 * post-interaction.
 * Src: https://appium.github.io/appium-xcuitest-driver/latest/guides/troubleshooting/#interact-with-dialogs-managed-by-comapplespringboard
 */
export async function executeInHomeScreenContext<T>(action: () => Promise<T>): Promise<T> {
    // For Android, directly execute the action as this workaround isn't necessary
    if (driver.isAndroid) {
        return action();
    }

    // Retrieve the currently active app information
    const activeAppInfo: AppInfo = await driver.execute('mobile: activeAppInfo');
    // Switch the active context to the iOS home screen
    await driver.updateSettings({ 'defaultActiveApplication': 'com.apple.springboard' });
    try {
        return await action();
    } finally {
        await driver.updateSettings({ 'defaultActiveApplication': activeAppInfo.bundleId });
    }
}
