#!/usr/bin/env bash
set -euo pipefail

: "${IOS_UDID:?Boot the selected iOS simulator first}"
: "${IOS_PLATFORM_VERSION:?Set IOS_PLATFORM_VERSION to the simulator runtime version}"
: "${IOS_WDA_DERIVED_DATA_PATH:?Run build-ios-ci-wda.sh first}"

WDA_PORT="${WDA_PORT:-8100}"
WDA_LAUNCH_TIMEOUT="${WDA_LAUNCH_TIMEOUT:-120}"
WDA_MAX_ATTEMPTS="${WDA_MAX_ATTEMPTS:-2}"
WDA_LOG_FILE="${WDA_LOG_FILE:-logs/wda-launch.log}"
WDA_PID_FILE="${WDA_PID_FILE:-logs/wda.pid}"
WDA_URL="http://127.0.0.1:${WDA_PORT}"

mkdir -p "$(dirname "$WDA_LOG_FILE")" "$(dirname "$WDA_PID_FILE")"
: > "$WDA_LOG_FILE"

wda_manifest=$(node -p 'require.resolve("appium-webdriveragent/package.json", {
    paths: [require.resolve("appium-xcuitest-driver/package.json")]
})')
wda_project="$(dirname "$wda_manifest")/WebDriverAgent.xcodeproj"
runner_app="$IOS_WDA_DERIVED_DATA_PATH/Build/Products/Debug-iphonesimulator/WebDriverAgentRunner-Runner.app"

is_wda_ready() {
    local status_json
    status_json=$(curl --silent --fail --max-time 2 "${WDA_URL}/status" 2>/dev/null || true)
    [[ "$status_json" == *'"ready":true'* || "$status_json" == *'"ready": true'* ]]
}

export_wda_env() {
    local pid="$1"
    printf '%s\n' "$pid" > "$WDA_PID_FILE"
    if [[ -n "${GITHUB_ENV:-}" ]]; then
        printf 'IOS_WDA_URL=%s\n' "$WDA_URL" >> "$GITHUB_ENV"
        printf 'IOS_WDA_PID=%s\n' "$pid" >> "$GITHUB_ENV"
    fi
}

cleanup_stray_wda() {
    local pid="${1:-}"
    if [[ -n "$pid" ]]; then
        kill "$pid" 2>/dev/null || true
    fi
    pkill -f "xcodebuild.*${IOS_UDID}" 2>/dev/null || true
    pkill -f "${IOS_UDID}.*XCTRunner" 2>/dev/null || true
    rm -f "$WDA_PID_FILE"
}

if is_wda_ready; then
    echo "WebDriverAgent is already responding at ${WDA_URL}"
    if [[ -n "${GITHUB_ENV:-}" ]]; then
        printf 'IOS_WDA_URL=%s\n' "$WDA_URL" >> "$GITHUB_ENV"
    fi
    exit 0
fi

if [[ -d "$runner_app" ]]; then
    echo "[wda] Pre-installing WebDriverAgentRunner-Runner.app onto simulator ${IOS_UDID}..."
    install_start=$(date +%s)
    python3 -c 'import subprocess, sys; subprocess.run(sys.argv[1:], timeout=120, check=True)' \
        xcrun simctl install "$IOS_UDID" "$runner_app" >> "$WDA_LOG_FILE" 2>&1
    echo "[wda] Pre-install finished in $(( $(date +%s) - install_start ))s"
else
    echo "[wda] Warning: prebuilt runner not found at $runner_app; xcodebuild will deploy it"
fi

for (( attempt = 1; attempt <= WDA_MAX_ATTEMPTS; attempt++ )); do
    cleanup_stray_wda
    echo "=== [wda] Attempt ${attempt}/${WDA_MAX_ATTEMPTS} at $(date -u +%Y-%m-%dT%H:%M:%SZ) ===" >> "$WDA_LOG_FILE"
    echo "[wda] Launching WebDriverAgent (attempt ${attempt}/${WDA_MAX_ATTEMPTS}) on ${WDA_URL}..."

    attempt_start=$(date +%s)
    nohup env USE_PORT="$WDA_PORT" xcodebuild test-without-building \
        -project "$wda_project" \
        -scheme WebDriverAgentRunner \
        -derivedDataPath "$IOS_WDA_DERIVED_DATA_PATH" \
        -destination "id=$IOS_UDID" \
        IPHONEOS_DEPLOYMENT_TARGET="$IOS_PLATFORM_VERSION" \
        GCC_TREAT_WARNINGS_AS_ERRORS=0 \
        COMPILER_INDEX_STORE_ENABLE=NO \
        </dev/null >> "$WDA_LOG_FILE" 2>&1 &
    wda_pid=$!

    deadline=$(( attempt_start + WDA_LAUNCH_TIMEOUT ))
    while (( $(date +%s) < deadline )); do
        if is_wda_ready; then
            elapsed=$(( $(date +%s) - attempt_start ))
            export_wda_env "$wda_pid"
            echo "[wda] WebDriverAgent ready at ${WDA_URL} in ${elapsed}s (pid ${wda_pid}, log: ${WDA_LOG_FILE})"
            exit 0
        fi
        if ! kill -0 "$wda_pid" 2>/dev/null; then
            echo "[wda] xcodebuild exited early on attempt ${attempt}" >&2
            break
        fi
        sleep 1
    done

    echo "[wda] WebDriverAgent did not become ready within ${WDA_LAUNCH_TIMEOUT}s on attempt ${attempt}" >&2
    cleanup_stray_wda "$wda_pid"
    sleep 2
done

echo "[wda] Failed to start WebDriverAgent after ${WDA_MAX_ATTEMPTS} attempt(s). Last 80 lines of ${WDA_LOG_FILE}:" >&2
tail -n 80 "$WDA_LOG_FILE" >&2 || true
exit 1
