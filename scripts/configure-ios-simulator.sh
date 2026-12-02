#!/usr/bin/env bash
set -euo pipefail

: "${IOS_UDID:?Set IOS_UDID to the simulator UDID}"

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
