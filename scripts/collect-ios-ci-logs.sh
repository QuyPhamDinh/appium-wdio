#!/usr/bin/env bash
set -euo pipefail

mkdir -p logs

simulator_logs="${HOME}/Library/Logs/CoreSimulator"
if [[ -d "$simulator_logs" ]]; then
    mkdir -p logs/core-simulator
    find "$simulator_logs" -maxdepth 1 -type f -name '*.log' -exec cp {} logs/core-simulator/ \;
    if [[ -n "${IOS_UDID:-}" && -d "$simulator_logs/$IOS_UDID" ]]; then
        cp -R "$simulator_logs/$IOS_UDID" logs/core-simulator/
    fi
fi

if [[ -n "${IOS_UDID:-}" ]]; then
    python3 -c 'import subprocess, sys
with open("logs/sim-testmanagerd.log", "w") as out:
    subprocess.run(sys.argv[1:], stdout=out, stderr=subprocess.STDOUT, timeout=30)' \
        xcrun simctl spawn "$IOS_UDID" log show --style compact --last 5m \
        --predicate 'process == "testmanagerd" OR process == "WebDriverAgentRunner-Runner" OR subsystem == "com.apple.dt.xctest"' \
        2>/dev/null || true
fi

crash_reports="${HOME}/Library/Logs/DiagnosticReports"
if [[ -d "$crash_reports" ]]; then
    mkdir -p logs/crash-reports
    find "$crash_reports" -maxdepth 2 -type f \( -name '*.ips' -o -name '*.crash' \) -exec cp {} logs/crash-reports/ \;
fi

if [[ -f scripts/extract-ios-failure-logs.py ]]; then
    python3 scripts/extract-ios-failure-logs.py logs || true
fi
