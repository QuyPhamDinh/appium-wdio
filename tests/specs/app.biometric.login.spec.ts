import TabBar from '../screenobjects/components/TabBar.js';
import LoginScreen from '../screenobjects/LoginScreen.js';
import Biometrics from '../helpers/Biometrics.js';
import NativeAlert from '../screenobjects/components/NativeAlert.js';
import AndroidSettings from '../screenobjects/AndroidSettings.js';
import {
    activateDemoApp,
    createAppRelaunchHook,
    executeInHomeScreenContext,
    getAppId,
    relaunchApp,
} from '../helpers/Utils.js';

/**
 * IMPORTANT!
 * To verify if Touch/FaceID for iOS and FingerPrint for Android work we need to verify if they are enabled. This can be done by verifying
 * if the biometrics button is shown. If not shown we need to enabled it.
 * For iOS it's pretty straightforward, but for Android is more complex. There is a helper (Android Settings) that will handle all steps for
 * you for Android 9.0 (2018) till the latest version of Android.
 */
describe('WebdriverIO and Appium, when interacting with a biometric button,', () => {
    const resetAppAfterFirstTest = createAppRelaunchHook();

    beforeEach(async () => {
        await dismissLeftoverPrompts();
        await resetAppAfterFirstTest();
        await goToLoginPage();

        // If the biometry is not shown on iOS, enable it on the phone
        if (driver.isIOS && !(await LoginScreen.isBiometricButtonDisplayed())) {
            // iOS us pretty straightforward, just enabled it
            await driver.toggleEnrollTouchId(true);
            // restart the app
            await relaunchApp(getAppId());

            // Wait for the app again and go to the login screen
            await goToLoginPage();
        } else if (driver.isAndroid && !(await LoginScreen.isBiometricButtonDisplayed())) {
            // Android is more complex, see this method
            await AndroidSettings.enableBiometricLogin();
            // restart the app
            await relaunchApp(getAppId());

            // Wait for the app again and go to the login screen
            await goToLoginPage();
        }
    });

    after(async () => {
        if (driver.isAndroid) {
            await AndroidSettings.restoreAfterBiometricLogin();
        }
    });

    it('should be able to login with a matching touch/faceID/fingerprint', async () => {
        // Always make sure you are on the right tab
        await LoginScreen.tapOnLoginContainerButton();
        // Press the touch/faceID/Fingerprint button
        await LoginScreen.tapOnBiometricButton();
        // This method will successfully handle the biometric login for OR Android, OR iOS.
        await Biometrics.submitBiometricLogin(true);
        // Wait for the alert and validate it
        await NativeAlert.waitForIsShown();
        await NativeAlert.waitForTextToContain('Success');

        if (driver.isIOS) {
            // The SpringBoard Face ID / Touch ID overlay normally dismisses itself once the
            // match is delivered. On the simulator it sometimes stays frozen on screen and
            // blocks taps on the app alert, so send the app to the background in that case.
            const overlayDismissed = await executeInHomeScreenContext(async () => {
                const prompt = $('-ios predicate string:type == "XCUIElementTypeStaticText" AND (name == "Face ID" OR name BEGINSWITH "Touch ID")');
                const dismissed = await prompt
                    .waitForDisplayed({ reverse: true, timeout: 5000 })
                    .then(() => true)
                    .catch(() => false);

                if (!dismissed) {
                    await driver.execute('mobile: pressButton', { name: 'home' });
                }

                return dismissed;
            });

            if (!overlayDismissed) {
                await driver.pause(1000);
                await activateDemoApp(getAppId());
            }
        }

        // Close the alert
        await NativeAlert.tapOnButtonWithText('OK');
        await NativeAlert.waitForIsShown(false);
    });

    it('should NOT be able to login with a non matching touch/faceID/fingerprint', async () => {
        // Always make sure you are on the right tab
        await LoginScreen.tapOnLoginContainerButton();
        // Press the touch/faceID/Fingerprint button
        await LoginScreen.tapOnBiometricButton();
        // This method will let the biometric login for OR Android, OR iOS fail.
        await Biometrics.submitBiometricLogin(false);

        // Android doesn't show an alert, but keeps the "use fingerprint" native modal in the screen
        if (driver.isIOS) {
            // NOTE:
            // With `appium-xcuitest-driver` V6 and higher this alert can't by default be detected by Appium. To work around this
            // we switch to the home screen context and accept the alert there.
            // This is a workaround for the issue described here:
            await executeInHomeScreenContext(async () => {
                // Wait for the alert and validate it
                await NativeAlert.waitForIsShown();
                // There's the English and US version of the "Not Recognized|Not Recognised"" text, so we just check for "Not Recogni
                await NativeAlert.waitForTextToContain('Not Recogni');

                // Close the alert
                await NativeAlert.tapOnButtonWithText('Cancel');
                await NativeAlert.waitForIsShown(false);
            });
        } else {
            await AndroidSettings.waitAndTap('Cancel');
            // @TODO: This takes very long, need to fix this
            await (await AndroidSettings.findAndroidElementByMatchingText('Cancel')).waitForDisplayed({ reverse:true });
            await NativeAlert.waitForIsShown(false);
        }
    });
});

/**
 * Clear a native prompt left behind by a failed test.
 *
 * A failed Android biometric attempt leaves the system fingerprint dialog on
 * top even after the app is relaunched, and a failed iOS attempt can leave the
 * SpringBoard biometric alert behind. Dismiss both before resetting the app so
 * the next test starts from a usable screen.
 */
async function dismissLeftoverPrompts() {
    if (driver.isAndroid) {
        await AndroidSettings.dismissBiometricPromptIfShown().catch(() => undefined);
        return;
    }

    await executeInHomeScreenContext(async () => {
        await NativeAlert.dismissIfShown('Cancel');
    }).catch(() => undefined);
}

/**
 * Go to the login screen
 */
async function goToLoginPage(){
    await TabBar.waitForTabBarShown();
    await TabBar.openLogin();
    await LoginScreen.waitForIsShown(true);
}
