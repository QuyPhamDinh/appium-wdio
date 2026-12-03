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

# Let the first boot finish its one-time migrations before shutting down. A
# shutdown in the middle of those migrations is what leaves the next boot in a
# state where `simctl launch` can stall for several minutes.
sleep 15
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

# Grading the simulator into Simulator.app makes the first scripted app launch
# considerably more reliable on GitHub's virtualized macOS runners.
open -a Simulator --args -CurrentDeviceUDID "$simulator_udid" >/dev/null 2>&1 || true

# `bootstatus -b` can report "Finished" before SpringBoard is accepting launch
# requests. Wait for it explicitly instead of racing the warm-up step.
springboard_ready=false
for _ in {1..120}; do
    if xcrun simctl spawn "$simulator_udid" launchctl print system/com.apple.SpringBoard >/dev/null 2>&1; then
        springboard_ready=true
        break
    fi
    sleep 1
done
if [[ "$springboard_ready" != true ]]; then
    echo '::error::SpringBoard did not become ready after booting the simulator' >&2
    exit 1
fi
sleep 5

printf 'IOS_UDID=%s\n' "$simulator_udid" >> "$GITHUB_ENV"
