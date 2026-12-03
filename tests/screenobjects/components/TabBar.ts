export default class TabBar {
    static async openHome () {
        await $('~Home').click();
    }

    static async openWebView () {
        await $('~Webview').click();
    }

    static async openLogin () {
        await $('~Login').click();
    }

    static async openForms () {
        await $('~Forms').click();
    }

    static async openSwipe () {
        await $('~Swipe').click();
    }

    static async openDrag () {
        await $('~Drag').click();
    }

    static async waitForTabBarShown ():Promise<boolean|void> {
        const homeTab = $('~Home');
        try {
            return await homeTab.waitForDisplayed({
                timeout: 20000,
            });
        } catch (error) {
            // GitHub Actions emulators occasionally show a "Pixel Launcher isn't
            // responding" ANR dialog that steals focus from the demo app. It is
            // not caused by the app under test, so dismiss it and try again.
            if (!driver.isAndroid) {
                throw error;
            }
            const waitButton = $('android=new UiSelector().resourceId("android:id/aerr_wait")');
            if (!(await waitButton.isDisplayed().catch(() => false))) {
                throw error;
            }
            await waitButton.click();
            return await homeTab.waitForDisplayed({
                timeout: 20000,
            });
        }
    }
}
