import { APP_CONFIG } from './AppConfig.js';

export type DeepLinkOptions = {
    scheme?: string;
    appId?: string;
};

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

export async function typeText(element: ChainablePromiseElement, text: string): Promise<void> {
    if (!driver.isIOS) {
        await element.setValue(text);
        return;
    }

    // Bulk typing on iOS can drop characters.
    await element.clearValue();
    if (text === '') {
        return;
    }

    await element.click();
    let expectedText = '';
    for (const character of text) {
        await element.addValue(character);
        expectedText += character;
        await expect(element).toHaveText(expectedText, {
            trim: false,
            wait: 2000,
            message: `Text did not match after typing ${JSON.stringify(character)}`,
        });
    }
}

/**
 * Type text into a masked/secure field.
 *
 * iOS 18 shows an "Automatic Strong Password" AutoFill cover view over
 * `newPassword` fields. Per-character `addValue` calls are swallowed by that
 * cover view, leaving the field empty. A single `setValue` call types the
 * whole value in one go and the field ends up populated, so rely on the form
 * submission to verify the result.
 */
export async function typeSecureText(element: ChainablePromiseElement, text: string): Promise<void> {
    await element.setValue(text);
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
    const appIdentifier = { [driver.isAndroid ? 'appId' : 'bundleId']: identifier };
    const terminateCommand = 'mobile: terminateApp';
    const launchCommand = `mobile: ${driver.isAndroid ? 'activateApp' : 'launchApp'}`;

    await driver.execute(terminateCommand, appIdentifier);
    await driver.execute(launchCommand, appIdentifier);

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
