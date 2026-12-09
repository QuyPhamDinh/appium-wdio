import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getSuite, suites } from '../../config/suites.js';

const appSpecs = ['../tests/specs/**/app*.spec.ts'];
const browserSpecs = ['../tests/specs/**/browser*.spec.ts'];
const biometricsSpec = '../tests/specs/app.biometric.login.spec.ts';
const iosWebviewExcludes = [
    '../tests/specs/app.webview.spec.ts',
    '../tests/specs/app.webview.search.spec.ts',
];

describe('getSuite', () => {
    it('returns the app spec glob without exclusions for an Android emulator', () => {
        const suite = getSuite('app', 'android', false);

        assert.deepEqual(suite.specs, appSpecs);
        assert.equal(suite.exclude, undefined);
    });

    it('excludes the iOS webview specs on iOS', () => {
        const suite = getSuite('app', 'ios', false);

        assert.deepEqual(suite.specs, appSpecs);
        assert.deepEqual(suite.exclude, iosWebviewExcludes);
    });

    it('excludes biometrics from the app suite on real devices', () => {
        const android = getSuite('app', 'android', true);
        const ios = getSuite('app', 'ios', true);

        assert.deepEqual(android.exclude, [biometricsSpec]);
        assert.deepEqual(ios.exclude, [...iosWebviewExcludes, biometricsSpec]);
    });

    it('excludes biometrics from the app-ci suite', () => {
        const suite = getSuite('app-ci', 'android', false);

        assert.deepEqual(suite.specs, appSpecs);
        assert.deepEqual(suite.exclude, [biometricsSpec]);
    });

    it('returns the biometrics spec for an emulator', () => {
        const suite = getSuite('biometrics', 'android', false);

        assert.deepEqual(suite.specs, [biometricsSpec]);
        assert.equal(suite.exclude, undefined);
    });

    it('rejects the biometrics suite on real devices', () => {
        assert.throws(
            () => getSuite('biometrics', 'android', true),
            /biometrics suite requires an emulator or simulator/,
        );
    });

    it('returns the browser and cucumber suites', () => {
        assert.deepEqual(getSuite('browser', 'ios', false).specs, browserSpecs);
        assert.deepEqual(
            getSuite('cucumber', 'android', false).specs,
            ['../tests/features/**/*.feature'],
        );
    });

    it('returns copies so callers cannot mutate the suite registry', () => {
        const first = getSuite('app', 'ios', true);
        first.specs.push('mutated');
        first.exclude?.push('mutated');

        const second = getSuite('app', 'ios', true);

        assert.deepEqual(second.specs, appSpecs);
        assert.deepEqual(second.exclude, [...iosWebviewExcludes, biometricsSpec]);
        assert.deepEqual(suites.app.specs, appSpecs);
    });
});
