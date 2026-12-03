#!/usr/bin/env bash
set -euo pipefail

: "${IOS_DEVICE_NAME:?Set IOS_DEVICE_NAME to the simulator model}"
: "${IOS_PLATFORM_VERSION:?Set IOS_PLATFORM_VERSION to the simulator runtime version}"
: "${GITHUB_ENV:?GITHUB_ENV is required to pass the simulator UDID to Appium}"

simulator_udid=$(xcrun simctl list devices available --json | node -e '
    const { devices } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const { IOS_DEVICE_NAME: model, IOS_PLATFORM_VERSION: version } = process.env;
    const runtime = "com.apple.CoreSimulator.SimRuntime.iOS-" + version.replaceAll(".", "-");
    const candidates = (devices[runtime] ?? []).filter(device => device.isAvailable && device.name === model);
    const simulator = candidates.find(device => device.state === "Booted") ?? candidates[0];
    if (!simulator) {
        console.error(`No available ${model} simulator on iOS ${version}`);
        process.exit(1);
    }
    process.stdout.write(simulator.udid);
')

echo "Waiting for $IOS_DEVICE_NAME on iOS $IOS_PLATFORM_VERSION ($simulator_udid)"
xcrun simctl bootstatus "$simulator_udid" -b

# The managed password settings only exist after the first boot, and iOS only
# reads them while booting. Shut the device down, write them offline, then boot
# once more. Editing them on a running device leaves the simulator in a state
# where the next `simctl launch` can hang.
sleep 5
echo 'Stopping the simulator to apply Password AutoFill settings'
xcrun simctl shutdown "$simulator_udid" 2>/dev/null || true
simulator_stopped=false
for _ in {1..60}; do
    if xcrun simctl list devices | grep -F "$simulator_udid" | grep -q '(Shutdown)'; then
        simulator_stopped=true
        break
    fi
    sleep 1
done
if [[ "$simulator_stopped" != true ]]; then
    echo '::error::Simulator did not shut down; refusing to edit its settings while running' >&2
    exit 1
fi

IOS_UDID="$simulator_udid" bash scripts/configure-ios-simulator.sh

echo 'Booting the simulator with Password AutoFill disabled'
xcrun simctl bootstatus "$simulator_udid" -b

# Don't let the warm-up step be the first app launch on a cold simulator: probe
# a stock app here, with a hard timeout, and reboot once if it stalls.
if ! perl -e 'alarm shift; exec @ARGV' 120 xcrun simctl launch "$simulator_udid" com.apple.Preferences >/dev/null 2>&1; then
    echo 'Simulator did not accept an app launch, rebooting once' >&2
    xcrun simctl shutdown "$simulator_udid" 2>/dev/null || true
    sleep 5
    xcrun simctl bootstatus "$simulator_udid" -b
    perl -e 'alarm shift; exec @ARGV' 180 xcrun simctl launch "$simulator_udid" com.apple.Preferences >/dev/null 2>&1 || {
        echo '::error::Simulator still cannot launch apps after a reboot' >&2
        exit 1
    }
fi
xcrun simctl terminate "$simulator_udid" com.apple.Preferences >/dev/null 2>&1 || true

printf 'IOS_UDID=%s\n' "$simulator_udid" >> "$GITHUB_ENV"
