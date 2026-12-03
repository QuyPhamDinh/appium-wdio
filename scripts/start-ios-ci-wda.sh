#!/usr/bin/env bash
set -euo pipefail

: "${IOS_UDID:?Boot the selected iOS simulator first}"
: "${IOS_PLATFORM_VERSION:?Set IOS_PLATFORM_VERSION to the simulator runtime version}"
: "${IOS_WDA_DERIVED_DATA_PATH:?Run build-ios-ci-wda.sh first}"

WDA_PORT="${WDA_PORT:-8100}"
WDA_LAUNCH_TIMEOUT="${WDA_LAUNCH_TIMEOUT:-120}"
WDA_MAX_ATTEMPTS="${WDA_MAX_ATTEMPTS:-2}"
WDA_STATUS_CURL_MAX_TIME="${WDA_STATUS_CURL_MAX_TIME:-25}"
WDA_STRATEGY="${WDA_STRATEGY:-auto}"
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
runner_bundle_id="com.facebook.WebDriverAgentRunner.xctrunner"
if [[ -f "$runner_app/Info.plist" ]]; then
    detected_bundle_id=$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$runner_app/Info.plist" 2>/dev/null || true)
    if [[ -n "$detected_bundle_id" ]]; then
        runner_bundle_id="$detected_bundle_id"
    fi
fi

probe_endpoint() {
    local url="$1"
    local path="$2"
    local max_time="$3"
    local body_file err_file rc status_code body err_text is_ready
    body_file=$(mktemp)
    err_file=$(mktemp)
    rc=0
    status_code=$(curl --silent --show-error --max-time "$max_time" \
        --output "$body_file" --write-out '%{http_code}' \
        "${url}${path}" 2>"$err_file") || rc=$?
    body=$(tr '\r\n' ' ' < "$body_file" | cut -c1-240)
    err_text=$(tr '\r\n' ' ' < "$err_file" | cut -c1-240)

    is_ready=1
    if [[ "$rc" -eq 0 && "$status_code" == "200" ]]; then
        if [[ "$path" == "/health" ]]; then
            if grep -q "I-AM-ALIVE" "$body_file"; then
                is_ready=0
            fi
        elif python3 -c '
import json, sys
with open(sys.argv[1], "rb") as fh:
    data = json.load(fh)
value = data.get("value")
ready = data.get("ready") is True or (isinstance(value, dict) and value.get("ready") is True)
sys.exit(0 if ready else 1)
' "$body_file" 2>/dev/null; then
            is_ready=0
        fi
    fi

    rm -f "$body_file" "$err_file"

    LAST_PROBE_SUMMARY="rc=${rc} http=${status_code:-000}"
    if [[ -n "$err_text" ]]; then
        LAST_PROBE_SUMMARY="${LAST_PROBE_SUMMARY} err=${err_text}"
    fi
    if [[ -n "$body" ]]; then
        LAST_PROBE_SUMMARY="${LAST_PROBE_SUMMARY} body=${body}"
    fi

    return "$is_ready"
}

is_wda_ready() {
    probe_endpoint "$WDA_URL" "/status" 2
}

export_wda_env() {
    local pid="${1:-}"
    if [[ -n "$pid" ]]; then
        printf '%s\n' "$pid" > "$WDA_PID_FILE"
    else
        rm -f "$WDA_PID_FILE"
    fi
    if [[ -n "${GITHUB_ENV:-}" ]]; then
        printf 'IOS_WDA_URL=%s\n' "$WDA_URL" >> "$GITHUB_ENV"
        if [[ -n "$pid" ]]; then
            printf 'IOS_WDA_PID=%s\n' "$pid" >> "$GITHUB_ENV"
        fi
    fi
}

cleanup_stray_wda() {
    local pid="${1:-}"
    if [[ -n "$pid" ]]; then
        kill "$pid" 2>/dev/null || true
    fi
    pkill -f "xcodebuild.*${IOS_UDID}" 2>/dev/null || true
    pkill -f "xctest.*${IOS_UDID}" 2>/dev/null || true
    pkill -f "${IOS_UDID}.*XCTRunner" 2>/dev/null || true
    xcrun simctl terminate "$IOS_UDID" "$runner_bundle_id" >/dev/null 2>&1 || true
    rm -f "$WDA_PID_FILE"
}

select_strategy_for_attempt() {
    local attempt="$1"
    if [[ "$WDA_STRATEGY" == "xcodebuild" || "$WDA_STRATEGY" == "simctl" ]]; then
        printf '%s\n' "$WDA_STRATEGY"
        return
    fi
    if (( attempt >= 2 )) && [[ -d "$runner_app" ]]; then
        printf 'simctl\n'
    else
        printf 'xcodebuild\n'
    fi
}

wait_for_health_and_status() {
    local strategy="$1"
    local wda_pid="$2"
    local attempt_start="$3"
    local attempt_log_start="$4"
    local deadline=$(( attempt_start + WDA_LAUNCH_TIMEOUT ))
    local server_url_seen=false
    local health_ok=false
    local last_probe_sig=""
    local suppressed_probes=0

    while (( $(date +%s) < deadline )); do
        if [[ "$strategy" == "xcodebuild" ]]; then
            if ! kill -0 "$wda_pid" 2>/dev/null; then
                echo "[wda] xcodebuild exited early (${strategy})" >> "$WDA_LOG_FILE"
                echo "[wda] xcodebuild exited early (${strategy})" >&2
                return 1
            fi
            if [[ "$server_url_seen" == false ]]; then
                if tail -n +"$attempt_log_start" "$WDA_LOG_FILE" | grep -q 'ServerURLHere->'; then
                    server_url_seen=true
                    echo "[wda] detected ServerURLHere in log at +$(( $(date +%s) - attempt_start ))s" >> "$WDA_LOG_FILE"
                else
                    sleep 1
                    continue
                fi
            fi
        fi

        if [[ "$health_ok" == false ]]; then
            if probe_endpoint "$WDA_URL" "/health" 2; then
                health_ok=true
                echo "[wda] /health ready (${LAST_PROBE_SUMMARY}) at +$(( $(date +%s) - attempt_start ))s" >> "$WDA_LOG_FILE"
                # Give XCTRunnerDaemonSession a brief moment after HTTP server startup
                # before querying /status, which triggers FBTestmanagerdVersion().
                sleep 1
            else
                if [[ "$LAST_PROBE_SUMMARY" != "$last_probe_sig" ]]; then
                    if (( suppressed_probes > 0 )); then
                        echo "[wda] previous /health probe repeated ${suppressed_probes} more time(s)" >> "$WDA_LOG_FILE"
                        suppressed_probes=0
                    fi
                    echo "[wda] /health probe at $(date -u +%Y-%m-%dT%H:%M:%SZ): ${LAST_PROBE_SUMMARY}" >> "$WDA_LOG_FILE"
                    last_probe_sig="$LAST_PROBE_SUMMARY"
                else
                    suppressed_probes=$(( suppressed_probes + 1 ))
                fi
                sleep 1
                continue
            fi
        fi

        if probe_endpoint "$WDA_URL" "/status" "$WDA_STATUS_CURL_MAX_TIME"; then
            local elapsed=$(( $(date +%s) - attempt_start ))
            export_wda_env "$wda_pid"
            echo "[wda] /status ready (${LAST_PROBE_SUMMARY}) in ${elapsed}s via ${strategy}" >> "$WDA_LOG_FILE"
            echo "[wda] WebDriverAgent ready at ${WDA_URL} in ${elapsed}s (strategy=${strategy}, log=${WDA_LOG_FILE})"
            return 0
        fi

        echo "[wda] /status probe failed at $(date -u +%Y-%m-%dT%H:%M:%SZ): ${LAST_PROBE_SUMMARY}" >> "$WDA_LOG_FILE"
        # Do not hammer /status in a tight 1s loop once /health is up: FBHTTPServer
        # coalesces concurrent /status calls behind the first in-flight FBTestmanagerdVersion()
        # call, so retrying rapidly only piles up waiters if testmanagerd is stalled.
        sleep 3
    done

    if (( suppressed_probes > 0 )); then
        echo "[wda] final /health probe repeated ${suppressed_probes} more time(s): ${last_probe_sig}" >> "$WDA_LOG_FILE"
    fi
    return 1
}

if is_wda_ready; then
    echo "WebDriverAgent is already responding at ${WDA_URL}"
    export_wda_env ""
    exit 0
fi

for (( attempt = 1; attempt <= WDA_MAX_ATTEMPTS; attempt++ )); do
    cleanup_stray_wda
    strategy=$(select_strategy_for_attempt "$attempt")
    attempt_log_start=$(( $(wc -l < "$WDA_LOG_FILE") + 1 ))
    echo "=== [wda] Attempt ${attempt}/${WDA_MAX_ATTEMPTS} (strategy=${strategy}) at $(date -u +%Y-%m-%dT%H:%M:%SZ) ===" >> "$WDA_LOG_FILE"
    echo "[wda] Launching WebDriverAgent (attempt ${attempt}/${WDA_MAX_ATTEMPTS}, strategy=${strategy}) on ${WDA_URL}..."

    attempt_start=$(date +%s)
    wda_pid=""
    if [[ "$strategy" == "simctl" ]]; then
        if [[ ! -d "$runner_app" ]]; then
            echo "[wda] Prebuilt runner not found at $runner_app; cannot use simctl strategy" >> "$WDA_LOG_FILE"
            continue
        fi
        python3 -c 'import subprocess, sys; subprocess.run(sys.argv[1:], timeout=120, check=True)' \
            xcrun simctl install "$IOS_UDID" "$runner_app" >> "$WDA_LOG_FILE" 2>&1
        env "SIMCTL_CHILD_USE_PORT=$WDA_PORT" \
            "SIMCTL_CHILD_WDA_PRODUCT_BUNDLE_IDENTIFIER=com.facebook.WebDriverAgentRunner" \
            xcrun simctl launch --terminate-running-process "$IOS_UDID" "$runner_bundle_id" >> "$WDA_LOG_FILE" 2>&1
    else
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
    fi

    if wait_for_health_and_status "$strategy" "$wda_pid" "$attempt_start" "$attempt_log_start"; then
        exit 0
    fi

    server_url=$(tail -n +"$attempt_log_start" "$WDA_LOG_FILE" | grep -oE 'ServerURLHere->[^<]+<-ServerURLHere' | tail -n 1 | sed -E 's/^ServerURLHere->|<-ServerURLHere$//g' || true)
    if [[ -n "$server_url" && "$server_url" != "$WDA_URL" ]]; then
        probe_endpoint "$server_url" "/health" 3 || true
        echo "[wda] diagnostic fallback /health (${server_url}): ${LAST_PROBE_SUMMARY}" >> "$WDA_LOG_FILE"
    fi

    echo "[wda] WebDriverAgent did not become ready within ${WDA_LAUNCH_TIMEOUT}s on attempt ${attempt} (strategy=${strategy}, last probe: ${LAST_PROBE_SUMMARY:-none})" >&2
    cleanup_stray_wda "$wda_pid"
    sleep 2
done

echo "[wda] Failed to start WebDriverAgent after ${WDA_MAX_ATTEMPTS} attempt(s). Last 80 lines of ${WDA_LOG_FILE}:" >&2
tail -n 80 "$WDA_LOG_FILE" >&2 || true
exit 1
