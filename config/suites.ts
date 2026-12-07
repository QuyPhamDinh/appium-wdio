/**
 * Named test suites shared by every target (local, Sauce Labs, remote Appium).
 *
 * A suite only describes which spec files belong together. Target specific
 * behavior lives in `providers.ts`, so adding a new device cloud does not
 * require another copy of the spec globs.
 */
export type Platform = 'android' | 'ios';
export type SuiteName = 'app' | 'app-ci' | 'biometrics' | 'browser' | 'cucumber';

export interface SuiteDefinition {
    specs: string[];
    exclude?: string[];
}

const appSpecs = ['../tests/specs/**/app*.spec.ts'];
const browserSpecs = ['../tests/specs/**/browser*.spec.ts'];
const biometricsSpec = '../tests/specs/app.biometric.login.spec.ts';

/**
 * Specs that only make sense on one platform.
 */
const platformExcludes: Record<Platform, string[]> = {
    android: [],
    // WebView switching is covered by app.webview.xpath.spec.ts on iOS.
    ios: [
        '../tests/specs/app.webview.spec.ts',
        '../tests/specs/app.webview.search.spec.ts',
    ],
};

export const suites: Record<SuiteName, SuiteDefinition> = {
    app: {
        specs: appSpecs,
    },
    // Used by CI when biometrics runs as a separate job.
    'app-ci': {
        specs: appSpecs,
        exclude: [biometricsSpec],
    },
    biometrics: {
        specs: [biometricsSpec],
    },
    browser: {
        specs: browserSpecs,
    },
    // Cucumber runs the feature files and selects platform tags in providers.ts.
    cucumber: {
        specs: ['../tests/features/**/*.feature'],
    },
};

/**
 * Resolve a suite for a run, adding platform and real-device exclusions.
 */
export function getSuite(
    name: SuiteName,
    platform: Platform,
    isRealDevice: boolean,
): SuiteDefinition {
    if (isRealDevice && name === 'biometrics') {
        throw new Error(
            'The biometrics suite requires an emulator or simulator; '
            + 'set IS_REAL_DEVICE=false or choose a different suite.',
        );
    }

    const suite = suites[name];
    const exclude = new Set([
        ...(suite.exclude ?? []),
        ...(platformExcludes[platform] ?? []),
    ]);

    // Biometric login needs simulator/emulator APIs and cannot run on RDC.
    if (isRealDevice && name === 'app') {
        exclude.add(biometricsSpec);
    }

    return {
        specs: [...suite.specs],
        ...(exclude.size > 0 && { exclude: [...exclude] }),
    };
}
