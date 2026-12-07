import AppScreen from './AppScreen.js';
import { byTestId, isSwitchActive as readSwitchActive, selectPlatform, typeText } from '../helpers/Utils.js';

const SELECTORS = {
    SCREEN: byTestId('Forms-screen'),
};

class FormsScreen extends AppScreen {
    constructor () {
        super(SELECTORS.SCREEN);
    }

    get screen () {return $(SELECTORS.SCREEN);}
    get input () {return $(byTestId('text-input'));}
    get inputTextResult () {return $(byTestId('input-text-result'));}
    get switch () {return $(byTestId('switch'));}
    get switchText () {return $(byTestId('switch-text'));}
    get dropDown() { return $(byTestId('Dropdown')); }
    get dropDownChevron() { return $(byTestId('dropdown-chevron')); }
    get activeButton () {return $(byTestId('button-Active'));}
    get inActiveButton () {return $(byTestId('button-Inactive'));}

    async typeInput(text: string): Promise<void> {
        const input = this.input;
        await typeText(input, text);

        if (text === '') {
            await this.waitUntilInputEmpty();
            return;
        }

        await expect(input).toHaveText(text, { trim: false });
    }

    async waitUntilInputEmpty(timeout = 5000): Promise<void> {
        await driver.waitUntil(async () => this.isInputEmpty(), {
            timeout,
            interval: 200,
            timeoutMsg: 'Expected Forms text input to be empty',
        });
    }

    async isInputEmpty(): Promise<boolean> {
        const readEmpty = selectPlatform({
            android: async () => {
                const text = await this.input.getAttribute('text');
                const hint = await this.input.getAttribute('hint');
                return text === '' || text === hint;
            },
            ios: async () => {
                const text = await this.input.getText();
                const placeholder = await this.input.getAttribute('placeholderValue');
                return text === '' || text === placeholder;
            },
        });
        return readEmpty();
    }

    async tapOnInputTextResult(){
        await this.inputTextResult.click();
    }

    async tapOnSwitch(){
        await this.switch.click();
    }

    async setSwitch(on: boolean) {
        if (await this.isSwitchActive() !== on) {
            await this.tapOnSwitch();
        }
        await driver.waitUntil(async () => await this.isSwitchActive() === on, {
            timeout: 5000,
            timeoutMsg: `The Forms switch did not turn ${on ? 'on' : 'off'}`,
        });
    }

    async tapOnDropDown() {
        // The tap action on the complete dropdown doesn't work on iOS, we need to
        // tap on the chevron to open it
        const tap = selectPlatform({
            ios: () => this.dropDownChevron.click(),
            android: () => this.dropDown.click(),
        });
        await tap();
    }

    async tapOnActiveButton(){
        await this.activeButton.click();
    }

    async tapOnInActiveButton(){
        await this.inActiveButton.click();
    }

    /**
     * Return if the switch is active or not active for iOS / Android
     * For Android the switch is `"true"|"false"`, for iOS '1|0'
     */
    async isSwitchActive ():Promise<boolean> {
        return readSwitchActive(this.switch);
    }

    async expectSwitchActive (expected: boolean): Promise<void> {
        await driver.waitUntil(async () => await this.isSwitchActive() === expected, {
            timeout: 5000,
            timeoutMsg: `Expected Forms switch to be ${expected ? 'active' : 'inactive'}`,
        });
    }

    get dropDownValue () {
        const selector = selectPlatform({
            android: '//*[@content-desc="Dropdown"]//android.widget.EditText',
            ios: '-ios class chain:**/*[`name == "Dropdown"`]/**/*[`name == "text_input"`]',
        });

        return $(selector);
    }

    async expectDropDownToContain (expected: string): Promise<void> {
        await expect(this.dropDownValue).toHaveText(expect.stringContaining(expected));
    }

    /**
     * Get the text of the drop down component
     */
    async getDropDownText ():Promise<string> {
        return this.dropDownValue.getText();
    }
}

export default new FormsScreen();
