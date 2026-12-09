import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import './test-env.js';
import NativeAlert, { xpathLiteral } from '../screenobjects/components/NativeAlert.js';

type DriverMock = {
    isAndroid: boolean;
    isIOS: boolean;
    execute: (command: string, args: Record<string, unknown>) => Promise<void>;
    waitUntil: <T>(callback: () => Promise<T>) => Promise<T>;
};

function installDriver(options: {
    isAndroid: boolean;
    alertExists?: boolean;
}): string[] {
    const selectors: string[] = [];
    const driver: DriverMock = {
        isAndroid: options.isAndroid,
        isIOS: !options.isAndroid,
        execute: async () => undefined,
        waitUntil: async (callback) => callback(),
    };
    const element = {
        isExisting: async () => options.alertExists ?? false,
        click: async () => undefined,
    };

    (globalThis as unknown as { driver: DriverMock }).driver = driver;
    (globalThis as unknown as {
        $: (selector: string) => typeof element;
    }).$ = (selector) => {
        selectors.push(selector);
        return element;
    };

    return selectors;
}

afterEach(() => {
    delete (globalThis as unknown as { driver?: DriverMock }).driver;
    delete (globalThis as unknown as { $?: unknown }).$;
});

describe('xpathLiteral', () => {
    it('uses a single-quoted literal when the value has no quote', () => {
        assert.equal(xpathLiteral('OK'), "'OK'");
    });

    it('uses a double-quoted literal when the value only has single quotes', () => {
        assert.equal(xpathLiteral("O'Brien"), '"O\'Brien"');
    });

    it('uses concat when the value contains both quote styles', () => {
        assert.equal(
            xpathLiteral('a\'b"c'),
            'concat(\'a\', "\'", \'b"c\')',
        );
    });
});

describe('tapOnButtonWithText', () => {
    it('normalizes Android button text and escapes quotes', async () => {
        const selectors = installDriver({ isAndroid: true });

        await NativeAlert.tapOnButtonWithText('a\'b"c');

        const buttonSelector = selectors.at(-1) ?? '';
        assert.match(buttonSelector, /android\.widget\.Button/);
        assert.ok(buttonSelector.includes('concat(\'A\', "\'", \'B"C\')'));
    });
});

describe('dismissIfShown', () => {
    it('does nothing when no alert is present', async () => {
        installDriver({ isAndroid: true, alertExists: false });

        assert.equal(await NativeAlert.dismissIfShown('OK'), false);
    });

    it('dismisses a visible Android alert', async () => {
        const selectors = installDriver({ isAndroid: true, alertExists: true });

        assert.equal(await NativeAlert.dismissIfShown('OK'), true);
        assert.match(selectors.at(-1) ?? '', /android\.widget\.Button/);
    });
});
