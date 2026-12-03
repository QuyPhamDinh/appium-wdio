#!/usr/bin/env bash
set -euo pipefail

: "${IOS_UDID:?Set IOS_UDID to the simulator UDID}"

# simctl spawn only works while the device is booted.
xcrun simctl bootstatus "$IOS_UDID" -b

simulator_data="$HOME/Library/Developer/CoreSimulator/Devices/$IOS_UDID/data"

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
# AutoFill view that swallows scripted keystrokes. These are the switches the
# Settings app writes when Password AutoFill is turned off.
xcrun simctl spawn "$IOS_UDID" defaults write com.apple.WebUI AutoFillPasswords -bool false
xcrun simctl spawn "$IOS_UDID" defaults write com.apple.WebUI SavePasswords -bool false
xcrun simctl spawn "$IOS_UDID" defaults write com.apple.Safari AutoFillPasswords -bool false
xcrun simctl spawn "$IOS_UDID" defaults write com.apple.Safari OfferToSaveLoginCredentials -bool false
xcrun simctl spawn "$IOS_UDID" defaults write com.apple.UIKit.StartUpOptions DidShowStrongPasswordIntroduction -bool true
xcrun simctl spawn "$IOS_UDID" defaults write com.apple.Passwords AutoFillPromptDisabled -bool true

# The same switch is persisted in the managed-configuration profiles. Writing
# these while the simulator is running only needs a preferences/SpringBoard
# restart; a full shutdown/boot cycle makes the first app launch hang on CI.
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

# Flush the preference cache and restart SpringBoard so the settings take
# effect for the upcoming WebDriverAgent session.
xcrun simctl spawn "$IOS_UDID" killall cfprefsd 2>/dev/null || true
xcrun simctl spawn "$IOS_UDID" killall SpringBoard 2>/dev/null || true

for _ in {1..30}; do
    if xcrun simctl spawn "$IOS_UDID" launchctl print system/com.apple.SpringBoard >/dev/null 2>&1; then
        break
    fi
    sleep 1
done
