#!/usr/bin/env bash
set -euo pipefail

: "${IOS_UDID:?Set IOS_UDID to the simulator UDID}"

simulator_data="$HOME/Library/Developer/CoreSimulator/Devices/$IOS_UDID/data"

# simctl spawn only works while the device is booted.
xcrun simctl bootstatus "$IOS_UDID" -b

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
# AutoFill view that swallows scripted keystrokes. The Appium
# `autoFillPasswords` capability only updates com.apple.WebUI at session start,
# which is too late, so disable Password AutoFill before the tests run.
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

xcrun simctl spawn "$IOS_UDID" defaults write com.apple.WebUI AutoFillPasswords -bool false

# The AutoFill preferences are only picked up while booting.
xcrun simctl shutdown "$IOS_UDID"
xcrun simctl bootstatus "$IOS_UDID" -b
