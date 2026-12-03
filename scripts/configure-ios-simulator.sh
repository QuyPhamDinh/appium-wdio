#!/usr/bin/env bash
set -euo pipefail

: "${IOS_UDID:?Set IOS_UDID to the simulator UDID}"

simulator_data="$HOME/Library/Developer/CoreSimulator/Devices/$IOS_UDID/data"

# `simctl spawn` only works while the device is booted. The CI boot script
# calls this script while the simulator is shut down so the managed
# configuration below is read during the next boot.
simulator_booted=false
if xcrun simctl spawn "$IOS_UDID" true >/dev/null 2>&1; then
    simulator_booted=true
fi

if [[ "$simulator_booted" == true ]]; then
    keyboard_settings=(
        KeyboardAutocorrection
        KeyboardCheckSpelling
        KeyboardPrediction
        KeyboardShowPredictionBar
        KeyboardSmartPunctuation
    )

    for setting in "${keyboard_settings[@]}"; do
        xcrun simctl spawn "$IOS_UDID" defaults write com.apple.Preferences "$setting" -bool false
    done

    # iOS 18 covers `newPassword` fields with an "Automatic Strong Password"
    # AutoFill view that swallows scripted keystrokes.
    xcrun simctl spawn "$IOS_UDID" defaults write com.apple.WebUI AutoFillPasswords -bool false
    xcrun simctl spawn "$IOS_UDID" defaults write com.apple.WebUI SavePasswords -bool false
    xcrun simctl spawn "$IOS_UDID" defaults write com.apple.Safari AutoFillPasswords -bool false
    xcrun simctl spawn "$IOS_UDID" defaults write com.apple.Safari OfferToSaveLoginCredentials -bool false
    xcrun simctl spawn "$IOS_UDID" defaults write com.apple.UIKit.StartUpOptions DidShowStrongPasswordIntroduction -bool true
    xcrun simctl spawn "$IOS_UDID" defaults write com.apple.Passwords AutoFillPromptDisabled -bool true
fi

# Password AutoFill is also persisted in the managed-configuration profiles.
# iOS only reads these while booting, so the CI flow writes them while the
# simulator is shut down and boots it afterwards.
password_autofill_plists=(
    "Library/UserConfigurationProfiles/EffectiveUserSettings.plist"
    "Library/UserConfigurationProfiles/PublicInfo/PublicEffectiveUserSettings.plist"
    "Containers/Shared/SystemGroup/systemgroup.com.apple.configurationprofiles/Library/ConfigurationProfiles/UserSettings.plist"
)

for relative_path in "${password_autofill_plists[@]}"; do
    plist="$simulator_data/$relative_path"
    if [[ ! -f "$plist" ]]; then
        continue
    fi
    if ! plutil -extract restrictedBool.allowPasswordAutoFill.value raw "$plist" >/dev/null 2>&1; then
        continue
    fi
    plutil -replace restrictedBool.allowPasswordAutoFill.value -bool NO "$plist"
done

if [[ "$simulator_booted" == true ]]; then
    # Flush the preference cache and restart SpringBoard so the runtime
    # defaults apply to the upcoming WebDriverAgent session.
    xcrun simctl spawn "$IOS_UDID" killall cfprefsd 2>/dev/null || true
    xcrun simctl spawn "$IOS_UDID" killall SpringBoard 2>/dev/null || true

    for _ in {1..30}; do
        if xcrun simctl spawn "$IOS_UDID" launchctl print system/com.apple.SpringBoard >/dev/null 2>&1; then
            break
        fi
        sleep 1
    done
fi
