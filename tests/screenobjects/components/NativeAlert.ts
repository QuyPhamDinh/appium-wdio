import { APP_CONFIG } from '../../helpers/AppConfig.js';

const ALERT_TIMEOUT = process.env.GITHUB_ACTIONS === 'true' ? 20000 : 11000;

export function xpathLiteral(value: string): string {
    if (!value.includes("'")) {
        return `'${value}'`;
    }
    if (!value.includes('"')) {
        return `"${value}"`;
    }

    return `concat(${value.split("'").map((part) => `'${part}'`).join(', "\'", ')})`;
}

const SELECTORS = {
    ANDROID: {
        ALERT_TITLE: `*//android.widget.TextView[@resource-id="${APP_CONFIG.androidPackage}:id/alert_title" or @resource-id="android:id/alertTitle"]`,
        ALERT_MESSAGE: '*//android.widget.TextView[@resource-id="android:id/message"]',
    },
    IOS: {
        ALERT: '-ios predicate string:type == \'XCUIElementTypeAlert\'',
    },
};

class NativeAlert {
    /**
     * Wait for the alert to exist.
     *
     * The selector for Android differs from iOS
     */
    static async waitForIsShown (isShown = true, timeout = ALERT_TIMEOUT) {
        const selector = driver.isAndroid
            ? SELECTORS.ANDROID.ALERT_TITLE
            : SELECTORS.IOS.ALERT;

        return $(selector).waitForExist({
            timeout,
            reverse: !isShown,
        });
    }

    static async waitForTextToContain (expectedText: string, timeout = ALERT_TIMEOUT) {
        let lastText = '';
        await driver.waitUntil(async () => {
            try {
                lastText = await this.text();
                return lastText.includes(expectedText);
            } catch {
                return false;
            }
        }, {
            timeout,
            interval: 250,
            timeoutMsg: `Expected alert text "${lastText}" to contain "${expectedText}"`,
        });
    }

    /**
     * Press a native alert button by its label.
     */
    static async tapOnButtonWithText (selector: string) {
        if (driver.isIOS) {
            // Retry a missed tap and confirm the alert has closed.
            await driver.waitUntil(async () => {
                if (!(await $(SELECTORS.IOS.ALERT).isExisting())) {
                    return true;
                }
                await driver.execute('mobile: alert', { action: 'accept', buttonLabel: selector });
                return false;
            }, {
                timeout: ALERT_TIMEOUT,
                interval: 1000,
                timeoutMsg: `iOS alert still present after trying to press "${selector}"`,
            });
            return;
        }

        const normalizedText = xpathLiteral(selector.toUpperCase());
        const buttonSelector = `*//android.widget.Button[translate(@text, 'abcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ')=${normalizedText}]`;
        await $(buttonSelector).click();
    }

    /**
     * Dismiss the native alert if it is currently shown.
     *
     * This is a best-effort cleanup guard for a failed test: it never waits
     * for an alert to appear and does nothing when there is no alert.
     *
     * @returns `true` when an alert was dismissed
     */
    static async dismissIfShown (buttonText = 'OK'): Promise<boolean> {
        const selector = driver.isAndroid
            ? SELECTORS.ANDROID.ALERT_TITLE
            : SELECTORS.IOS.ALERT;
        if (!(await $(selector).isExisting().catch(() => false))) {
            return false;
        }

        await this.tapOnButtonWithText(buttonText);
        return true;
    }

    /**
     * Get the alert text
     *
     * iOS:
     *  The default Appium method can be used to get the text of the alert
     * Android:
     *  The UI hierarchy for Android is different so it will not give the same result as with
     *  iOS if `getText` is being used. Here we construct a method that would give the same output.
     */
    static async text ():Promise<string> {
        if (driver.isIOS) {
            return $(SELECTORS.IOS.ALERT).getText();
        }

        return `${await $(SELECTORS.ANDROID.ALERT_TITLE).getText()}\n${await $(SELECTORS.ANDROID.ALERT_MESSAGE).getText()}`;
    }
}

export default NativeAlert;
