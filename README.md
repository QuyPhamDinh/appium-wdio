# Appium Boilerplate


> [!NOTE]
> This boilerplate is for Webdriver V8 where the tests are written with `async`/`await` and TypeScript. If you need a boilerplate for older versions, check the following:
>
> - V7 (JavaScript) please click [here](https://github.com/webdriverio/appium-boilerplate/tree/v7)
> - V7 (TypeScript, sync mode) please click [here](https://github.com/webdriverio/appium-boilerplate/tree/sync-mode)

Boilerplate project to run Appium tests together with WebdriverIO for:

- iOS/Android Native Apps
- iOS/Android Hybrid Apps
- Android Chrome and iOS Safari browser ([check here](./README.md#automating-chrome-or-safari))

> [!IMPORTANT]
> This boilerplate uses the WebdriverIO native demo app which can be found [here](https://github.com/webdriverio/native-demo-app).

> [!NOTE]
> This boilerplate only handles local execution on 1 em/simulator at a time, not parallel execution. For more info about that Google on setting up a grid with Appium.

## Based on

This boilerplate is currently based on:

- **WebdriverIO:** `9.x`
- **Appium:** `3.x`

## Installation

1. Clone this project by running

```sh
git clone https://github.com/webdriverio/appium-boilerplate.git
```

2. Install all dependencies

```sh
npm install
```

> [!TIP]
> Use the [appium-installer](https://github.com/AppiumTestDistribution/appium-installer) package to setup Appium on your local machine. This will also help you configure Android Emulators/ iOS Simulators.

> [!NOTE]
> You don't need Appium installed on you local machine When running test in a cloud

3. Create a `./apps` directory at the root of this project. Download the app files (`.zip` / `.apk`) with version >= `1.0.0`, which can be found [here](https://github.com/webdriverio/native-demo-app/releases), into the `./apps` folder.

4. Set the device overrides below if your Android emulator or iOS simulator differs from the defaults.

5. Running tests locally
    - **Android App:** `npm run android.app`
    - **Android Browser:**  `npm run android.browser`
    - **iOS App:** `npm run ios.app`
    - **iOS Browser:**  `npm run ios.browser`
    - **Android App with Cucumber:** `npm run android.app.cucumber`
    - **iOS App with Cucumber:** `npm run ios.app.cucumber`

### Fast offline checks

Run the device-free checks before opening a pull request:

```sh
npm run lint
npm run typecheck
npm test
```

`npm test` uses the Node test runner with `tsx` and covers config resolution, suite exclusions, app-id/relaunch helpers, and XPath literal escaping. It finishes in well under two seconds.

### Android Emulator

The local Android app configs default to `Pixel 10` on Android `17.0` with UDID `emulator-5554`. Use `adb devices` to find your emulator's UDID and override the defaults as needed. CI intentionally overrides these defaults with `ANDROID_DEVICE_NAME=Pixel 7 Pro` and `ANDROID_PLATFORM_VERSION=15.0`, while the local defaults target a recent developer emulator:

```sh
DEVICE_NAME="Pixel 8" PLATFORM_VERSION="15.0" ANDROID_UDID="emulator-5556" npm run android.app
```

To automatically start the Android emulator if it is not already running, wait until it finishes booting, and run the Android app tests, use [the Android runner script](./scripts/run-android-app.sh):

```sh
./scripts/run-android-app.sh
./scripts/run-android-app.sh --spec tests/specs/app.login.spec.ts
ANDROID_AVD_NAME="Pixel_10" ANDROID_UDID="emulator-5554" ./scripts/run-android-app.sh
```

The [Functional Android App Tests workflow](./.github/workflows/e2e-android-app.yml) runs the regular suite (`npm run android.app.ci`) and the biometric spec in separate jobs on GitHub-hosted Android 15 emulators. It runs on pull requests and pushes to `main`, and supports manual runs from the Actions tab. The `android-test-reports` and `android-biometric-test-reports` artifacts contain any JUnit and Allure results produced by their respective jobs, plus device diagnostics on failure.

### iOS Simulator

Install Xcode and an iOS Simulator runtime, then run the local iOS app suite:

```sh
npm run ios.app
```

The default simulator is read from [`ci/simulator.json`](./ci/simulator.json) (`iPhone 16 Pro` on iOS `18.5`), the same pin used by the CI preparation script. Override it when needed:

```sh
DEVICE_NAME="iPhone 16" PLATFORM_VERSION="26.0" npm run ios.app
```

To automatically boot the iOS simulator if it is not already started and run the iOS app tests, use [the iOS runner script](./scripts/run-ios-app.sh):

```sh
./scripts/run-ios-app.sh
./scripts/run-ios-app.sh --spec tests/specs/app.login.spec.ts
IOS_DEVICE_NAME="iPhone 16" IOS_PLATFORM_VERSION="18.5" ./scripts/run-ios-app.sh
```

The [iOS App Tests (GitHub Simulator) workflow](./.github/workflows/e2e-ios-simulator.yml) runs the same suite on a GitHub-hosted iPhone 16 Pro simulator with iOS 18.5. It runs on pull requests, pushes to `main`, and manual dispatches from the Actions tab. The `ios-simulator-test-reports` artifact contains any Allure results and Appium logs produced by the job.

### App lifecycle scenarios

[The lifecycle feature](./tests/features/warm_resume.feature) checks that Forms state survives backgrounding and reactivation. It also covers Android Recents, Android process death via `am kill`, and iOS termination and relaunch.

Start the target emulator or simulator. Place `android.wdio.native.app.v2.2.0.apk` or the extracted `wdiodemoapp.app` in `apps/` for the platform you want to test. The device overrides above also apply to the Cucumber commands.

```sh
npm run android.app.cucumber -- --spec tests/features/warm_resume.feature
npm run ios.app.cucumber -- --spec tests/features/warm_resume.feature
```

Each command selects scenarios tagged for its platform. The [Mobile Lifecycle Tests workflow](./.github/workflows/e2e-mobile-lifecycle.yml) runs this feature on a GitHub-hosted Android emulator and iOS simulator on pull requests and pushes to `main`. It requires no Sauce Labs credentials. To run it manually once the workflow is on the default branch, go to **Actions → Mobile Lifecycle Tests → Run workflow**.

### Allure report

WDIO writes Allure results to `allure-results/` whenever the tests run. Generate and open the HTML report with:

```sh
npm run allure:generate
npm run allure:open
```

## How to implement in your project

Choose one of the following options:

1. Clone the git repo — `git clone https://github.com/webdriverio/appium-boilerplate.git`
1. Copy the files to your project directory (all files in `/tests` and the `wdio.conf` files in the `config` folder)
1. Merge project dev dependencies with your project dev dependencies in your `package.json`
1. Merge the scripts to your `package.json` scripts
1. Run the tests, see [Native App Tests](#native-app-tests) or [Automating Chrome of Safari](#automating-chrome-or-safari).

## Configuration files

The configuration is split into three layers:

- [`suites.ts`](./config/suites.ts) defines the named spec suites (`app`, `app-ci`, `biometrics`, `browser`, `cucumber`) and the platform-specific exclusions.
- [`providers.ts`](./config/providers.ts) resolves the target (`local`, `saucelabs`, `remote`), builds capabilities, and wires the matching service (local Appium or Sauce Labs).
- [`wdio.shared.conf.ts`](./config/wdio.shared.conf.ts) holds the shared runner defaults, reporters, and failure screenshots.

The entry points are [`wdio.app.conf.ts`](./config/wdio.app.conf.ts), [`wdio.mobile.browser.conf.ts`](./config/wdio.mobile.browser.conf.ts), and [`wdio.cucumber.conf.ts`](./config/wdio.cucumber.conf.ts). The existing `android.*` and `ios.*` npm scripts select the right target, platform, and suite, so no additional config file is needed per device cloud.

The normalized environment contract is:

| Variable | Values | Purpose |
| --- | --- | --- |
| `WDIO_TARGET` | `local`, `saucelabs`, `remote` | Who owns the device |
| `PLATFORM` | `android`, `ios` | Device platform |
| `DEVICE_NAME` | any device name | Emulator, simulator, or real device |
| `PLATFORM_VERSION` | any OS version | Android or iOS version |
| `APP` | path, storage id, or URL | Application under test |
| `IS_REAL_DEVICE` | `true`, `false` | Selects real-device capabilities and exclusions |
| `BUILD_NAME` | any string | Cloud dashboard build name |

The older `ANDROID_DEVICE_NAME`, `ANDROID_PLATFORM_VERSION`, `ANDROID_UDID`, `IOS_DEVICE_NAME`, `IOS_PLATFORM_VERSION`, and `IOS_UDID` variables are still read for backwards compatibility.

App identifiers follow [`tests/helpers/AppConfig.ts`](./tests/helpers/AppConfig.ts): `APP_ANDROID_PACKAGE` (default `com.wdiodemoapp`) and `APP_IOS_BUNDLE_ID` (default `org.wdiodemoapp`). `APP_ANDROID_APP_WAIT_ACTIVITY` overrides the derived `${APP_ANDROID_PACKAGE}.MainActivity` value.

Since we do not have Appium installed as part of this package we are going to use the globally installed version of Appium. This is configured in [`providers.ts`](./config/providers.ts).

## 🔥 NEW 🔥 Using Appium Inspector in your browser

The Appium Inspector is a powerful tool that allows you to inspect and interact with your mobile app's elements during development and debugging. The `wdio-appium-service` now supports the `appium-inspector-plugin` which can be started directly using `npx`.

### Prerequisites

- Node modules must be installed (`npm install`)
- The appium server and needed drivers (already included in this boilerplate)
- The `appium-inspector-plugin` package (already included in this boilerplate)

### Usage

You can start the Appium Inspector using the `npx` command:

```sh
# Use default port 4723
npx start-appium-inspector

# Use custom port
npx start-appium-inspector --port 4725
```

> [!WARNING]
> **Important**: The default Appium port is **4723**. If you use a different port when starting the inspector, you **must** also update the "Remote Port" field in the Appium Inspector interface to match your custom port. Otherwise, the Inspector will not be able to connect to your Appium server.

### Browser Compatibility

- **Chrome**: Fully supported and recommended
- **Other browsers**: May have limited functionality

### Capabilities Configuration

When using the Appium Inspector, you'll need to configure capabilities that match your target device and app. Here are examples based on this boilerplate's configuration:

#### Android Capabilities Example
```json
{
  "platformName": "Android",
  "appium:deviceName": "Pixel_8_Pro_Android_15_API_35",
  "appium:platformVersion": "15.0",
  "appium:orientation": "PORTRAIT",
  "appium:automationName": "UiAutomator2",
  "appium:app": "/path/to/your/app.apk",
  "appium:appWaitActivity": "com.wdiodemoapp.MainActivity",
  "appium:newCommandTimeout": 240
}
```

#### iOS Capabilities Example
```json
{
  "platformName": "iOS",
  "appium:deviceName": "iPhone 16 Pro",
  "appium:platformVersion": "18.5",
  "appium:orientation": "PORTRAIT",
  "appium:automationName": "XCUITest",
  "appium:app": "/path/to/your/app.zip",
  "appium:newCommandTimeout": 240,
  "appium:webviewConnectTimeout": 5000
}
```

> [!NOTE]
> Make sure to update the device names, platform versions, and app paths to match your specific setup.

### Inspector URL

Once the server and inspector are running, the Appium Inspector will be available at:
- **Appium Server**: http://localhost:4723 (or your custom port)

### Stopping the Inspector

Press `Ctrl+C` in the terminal to stop the Appium Inspector.

### Additional Resources

For more detailed information about using the Appium Inspector, visit the [official Appium Inspector documentation](https://appium.io/docs/en/2.1/guides/inspecs/).

## Locator strategy for native apps

The locator strategy for this boilerplate is to use `accessibilityID`s, see also the
[WebdriverIO docs](https://webdriver.io/docs/selectors#accessibility-id) or this newsletter on [AppiumPro](https://appiumpro.com/editions/20).
`accessibilityID`s makes it easy to script once and run on iOS and Android because most of the apps already have some `accessibilityID`s.

If `accessibilityID`'s can't be used, and for example only XPATH is available, then the following setup could be used to make cross-platform selectors

```js
const SELECTORS = {
    WEB_VIEW_SCREEN: browser.isAndroid
        ? '*//android.webkit.WebView'
        : '*//XCUIElementTypeWebView',
};
```

> [!NOTE]
> If you look into the screen/page-objects you might see that a lot of selectors are made private, meaning you can't use the elements in the spec-file itself. This has been done on purpose because one of the *best practices* is to remove all interactions from your spec files and implement the interactions in the page objects. This will make it easier to maintain for the future and easier to refactor if new interaction methods will be added or names will be adjusted.

## Native App Tests

All tests can be executed on the devices as configured in [`wdio.android.app.conf.ts`](./config/wdio.android.app.conf.ts) or [`wdio.ios.app.conf.ts`](./config/wdio.ios.app.conf.ts). Please check the below tests on what they do or how to run them separately.

```sh
# For Android local execution
npm run android.app

# For iOS local execution
npm run ios.app
```

### Drag And Drop

Drag-and-drop an element can be a complex gesture to automate with Appium. The demo app has a simple puzzle that hopefully makes it easier and fun to understand how to implement a drag-and-drop in WebdriverIO. The test can be found [here](./tests/specs/app.drag.and.drop.spec.ts). As you can see this boilerplate uses the enhanced [`driver.dragAndDrop()`](https://webdriver.io/docs/api/mobile/dragAndDrop)-method which makes it really easy for you to drag elements in native apps.

```sh
# For Android local execution
npm run android.app -- --spec=tests/specs/app.drag.and.drop.spec.ts

# For iOS local execution
npm run ios.app -- --spec=tests/specs/app.drag.and.drop.spec.ts
```

### Form components

The forms tab holds some components that might be a challenge during automation:

- Input fields
- Switches
- Dropdowns / Pickers
- Native alerts

The tests and used page objects hopefully explain what you need to do to make this work and can be found [here](./tests/specs/app.forms.spec.ts).

You can run the single test with the following commands

```sh
# For Android local execution
npm run android.app -- --spec=tests/specs/app.forms.spec.ts

# For iOS local execution
npm run ios.app -- --spec=tests/specs/app.forms.spec.ts
```

### Login with Biometric support

The Login screen holds a simple implementation of a Login and SignUp form. This boilerplate holds 2 different test files for the Login screen.

- [Default Login/Sign Up](./tests/specs/app.login.spec.ts)
- [Login through Touch-/FaceID or FingerPrint (Biometric Support)](./tests/specs/app.biometric.login.spec.ts)

The last one can be very interesting because it will give you an idea of what you need to do when you need to log in with Touch-/FaceID or FingerPrint. The [`app.biometric.login.spec.ts`](./tests/specs/app.biometric.login.spec.ts) will also enable Touch-/FaceID if needed automatically for you for **Android Emulators** or **iOS Simulators**. It covers almost all platform versions.

> ![NOTE]
> The methods rely on the fact that the Android Emulator or iOS Simulator have English as the default language. If you have set up your test devices with a different language you might need to change certain selectors and or texts for the selectors.

You can run the single test with the following commands

```sh
# For Android local execution
npm run android.app -- --spec=tests/specs/app.login.spec.ts
npm run android.app -- --spec=tests/specs/app.biometric.login.spec.ts

# For iOS local execution
npm run ios.app -- --spec=tests/specs/app.login.spec.ts
npm run ios.app -- --spec=tests/specs/app.biometric.login.spec.ts
```

### Navigation

There are 2 types of navigation tests explained in this boilerplate.

1. [Tab Bar](./tests/specs/app.tab.bar.navigation.spec.ts)
1. [Deep Links](./tests/specs/app.deep.link.navigation.spec.ts)

The most interesting test here will be the [Deep Links](./tests/specs/app.deep.link.navigation.spec.ts) because this might speed up your tests if your app supports Deep Links. Check the code and the `openDeepLinkUrl()` method in the [`Utils.ts`](./tests/helpers/Utils.ts) file to see how this works.

> [!TIP]
> If you are automating iOS apps and you can use Deep Links, then you might want to try adding the capability `autoAcceptAlerts:true` when you start the iOS device. This capability will automatically accept all alerts, also the alert that will appear when you want to open your deep link in Safari.
>
> If you were going to use this capability, then don't forget to remove the last few lines in the [`openDeepLinkUrl()`](./tests/helpers/Utils.ts)-method, see the comments in the method

You can run the single test with the following commands

```sh
# For Android local execution
npm run android.app -- --spec=tests/specs/app.tab.bar.navigation.spec.ts
npm run android.app -- --spec=tests/specs/app.deep.link.navigation.spec.ts

# For iOS local execution
npm run ios.app -- --spec=tests/specs/app.tab.bar.navigation.spec.ts
npm run ios.app -- --spec=tests/specs/app.deep.link.navigation.spec.ts
```

### Swiping

Swiping is a movement with your finger on the screen that has a starting position on the screen, an x-, and y-coordinate and an end position, also an x-, and y-coordinate. The starting position can be seen as the first time you touch the screen, the initial *press*. The end position can be seen as the time you release the screen. If you translate this into steps you will get:

1. Press your finger on the screen in the starting position
1. Move your finger to the end position
1. Release your finger when you are in the end position

The [Swipe](./tests/specs/app.swipe.spec.ts) test will be an example of how to do that. It uses the newly added [`driver.swipe()`](https://webdriver.io/docs/api/mobile/swipe) command which reduces complex logic for you.

If you want to know more about custom Gestures and how to automate them, then we would advise you to watch [this presentation "Swiping your way through Appium by Wim Selles"](https://youtu.be/oAJ7jwMNFVU).

You can run the single test with the following commands

```sh
# For Android local execution
npm run android.app -- --spec=tests/specs/app.swipe.spec.ts

# For iOS local execution
npm run ios.app -- --spec=tests/specs/app.swipe.spec.ts
```

### WebViews

The app has a WebView that will automatically load the WebdriverIO documentation page. This boilerplate holds 2 test files:

1. [Interact within a WebView with CSS Selectors](./tests/specs/app.webview.spec.ts).
   *You will also find a test that interacts between a WebView and the Native part of the app.*
1. [Automate a WebView based on Native Selectors](./tests/specs/app.webview.xpath.spec.ts). This test will compare the execution time of:

    - automating the WebView by **NOT** switching to the WebView (by using native selectors).
    - automating the WebView by **SWITCHING** to the WebView.

    Check the console for load time differences. An example time could look like this

    ```log
    // Android
    [0-0] RUNNING in Android - /tests/specs/app.webview.xpath.spec.ts
    [0-0] Test time for using XPATH It took 0.799 seconds.
    [0-0] Test time for switching to the WebView It took 0.238 seconds.
    [0-0] PASSED in Android - /tests/specs/app.webview.xpath.spec.ts

    // iOS
    [0-0] RUNNING in iOS - /tests/specs/app.webview.xpath.spec.ts
    [0-0] Test time for using XPATH It took 3.125 seconds.
    [0-0] Test time for switching to the WebView It took 1.443 seconds.
    [0-0] PASSED in iOS - /tests/specs/app.webview.xpath.spec.ts
    ```

You will also find a [WebView](./tests/helpers/WebView.ts) helper with hopefully useful methods that can help you automate a Hybrid App.
Keep in the back of your mind that for the _simplicity_ of the Demo app, only one WebView is used. This is also used in the WebView-helper.

More information about **Automating Hybrid Applications with Appium** and more complex WebViews can be found in [this webinar](https://youtu.be/_mPCRxplBfo) recording.

You can run the single test with the following commands

```sh
# For Android local execution
npm run android.app -- --spec=tests/specs/app.webview.spec.ts
npm run android.app -- --spec=tests/specs/app.webview.xpath.spec.ts

# For iOS local execution
npm run ios.app -- --spec=tests/specs/app.webview.spec.ts
npm run ios.app -- --spec=tests/specs/app.webview.xpath.spec.ts
```

## Automating Chrome or Safari

Mobile web automation is almost the same as writing tests for desktop browsers. The only difference can be found in the configuration that needs to be used. Click [here](./config/wdio.mobile.browser.conf.ts) to find the config for mobile Safari/Chrome.
For Android be sure that the latest version of Chrome is installed, see also
[here](./docs/FAQ.md#i-get-the-error-no-chromedriver-found-that-can-automate-chrome-). Our [`providers.ts`](./config/providers.ts) uses the `relaxedSecurity: true` argument from Appium which will allow Appium to automatically download the latest ChromeDriver.

For this boilerplate, the test cases from the Jasmine boilerplate, created by [Christian Bromann](https://github.com/christian-bromann), are used.

## Cloud vendors

### Sauce Labs

If you want to run the Native App tests on Sauce Labs you need to do 2 things:

- Add the [Sauce Service](#add-sauce-service) to your project
- Upload the apps to the [Sauce Labs Storage](#upload-apps-to-sauce-storage)

When the above has been executed you can follow the steps:

- [Run app tests on the Sauce Labs Real Device Cloud](#run-app-tests-on-the-sauce-labs-real-device-cloud)
- [Run app tests on the Sauce Labs Emulators and Simulators](#run-app-tests-on-the-sauce-labs-emulators-and-simulators)

#### Add Sauce Service

Make sure you install the latest version of the `@wdio/sauce-service` with

```shell
npm install --save-dev @wdio/sauce-service
```

and add `services: ['sauce'],` to the config. If no `region` is provided it will automatically default to the US-Virtual/RDC cloud.
If you provide `region: 'us'` or `region: 'eu'` it will connect to the US or the EU Virtual/RDC cloud.

#### Upload apps to Sauce Storage

If you want to use Android emulators, iOS simulators or Android real devices in the Sauce Labs UI you need to upload the apps to the Sauce Storage. You can find a script to upload them to, and the US, and EU DC in [this](./scripts) folder. You can push the files to the storage by executing the following steps in a terminal from the root of this project:

```sh
cd scripts
./push_apps_to_sauce_storage.sh
```

When you've done that you will see a lot of successful logs in your terminal.

#### Run app tests on the Sauce Labs Real Device Cloud

> ![NOTE]
> Due to the lack of signing iOS apps, this boilerplate doesn't support Real Devices.  Only Android Real Devices are supported. If you want to use iOS Real Devices then you need to provide your own app that has been signed properly.

Please check [`providers.ts`](./config/providers.ts) to see how `IS_REAL_DEVICE=true` selects the real-device capabilities. The same provider also excludes specs that only work on emulators/simulators.

You can use the following scripts, see the [`package.json`](./package.json), to execute the tests in the cloud:

```sh
# For Android Real Devices
# On EU DC
npm run android.sauce.rdc.app.eu
# On US DC
npm run android.sauce.rdc.app.us
```

#### Run app tests on the Sauce Labs Emulators and Simulators

Please check [`providers.ts`](./config/providers.ts) to verify the configurations. The Sauce Labs provider selects emulator/simulator capabilities when `IS_REAL_DEVICE` is `false`.

The following scripts can be used, see the [`package.json`](./package.json), to execute the tests in the cloud:

```sh
# For Android Emulators
# On EU DC
npm run android.sauce.emulators.app.eu
# On US DC
npm run android.sauce.emulators.app.us
# For Android Real Devices
# On EU DC
npm run android.sauce.rdc.app.eu
# On US DC
npm run android.sauce.rdc.app.us

# For iOS
# On EU DC
npm run ios.sauce.simulators.app.eu
# On US DC
npm run ios.sauce.simulators.app.us
```

### Remote Appium

Use `WDIO_TARGET=remote` to run against any Appium server that is not managed locally. The provider reads the standard connection variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `APPIUM_HOST` | `localhost` | Appium server host |
| `APPIUM_PORT` | `4723` (`http`), `443` (`https`) | Appium server port |
| `APPIUM_PATH` | `/` | WebDriver base path |
| `APPIUM_PROTOCOL` | `http` | `http` or `https` |
| `APPIUM_USER` | unset | Basic-auth user |
| `APPIUM_KEY` | unset | Basic-auth key |
| `APPIUM_HEADERS` | unset | JSON object of extra request headers, for example a bearer token |
| `APPIUM_CAPABILITIES_JSON` | unset | JSON object merged onto the generated capability |

`APP` is required for remote app runs. The only exception is when `APPIUM_CAPABILITIES_JSON` supplies `appium:app`, `appium:appPackage`, or `appium:bundleId` (directly or through `appium:options`). The default port follows the protocol: `443` for `https` and `4723` for `http`.

Set `APP` to the app path or download URL expected by the remote server, then use one of the remote scripts:

```sh
APPIUM_HOST=appium.example.com APP=storage:filename=my-app.apk \
  npm run android.remote.app

APPIUM_HOST=appium.example.com APP=https://example.com/my-app.zip \
  npm run ios.remote.app

# Mobile browsers
APPIUM_HOST=appium.example.com npm run android.remote.browser
APPIUM_HOST=appium.example.com npm run ios.remote.browser
```

## FAQ

See [FAQ](./docs/FAQ.md)

## Tips and Tricks

See [Tips and Tricks](./docs/TIPS_TRICKS.md)
