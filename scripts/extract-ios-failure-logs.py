#!/usr/bin/env python3
"""Extract failure-relevant debugging context from an iOS CI report or logs folder.

Designed for downloaded GitHub Actions artifacts (e.g. ``ios-simulator-test-reports``
or its ``logs/`` subdirectory), where raw logs can be several megabytes of `/status`
polling noise while the true root cause spans ``simulator.json``, ``wda-build.log``,
``appium.log`` session lifecycles/stalls, ``core-simulator/``, and ``allure-results/``.
"""

from __future__ import annotations

import argparse
from collections import Counter, deque
from dataclasses import dataclass, field
from datetime import datetime
import json
import os
from pathlib import Path
import re
import sys
from typing import Iterable

ANSI_ESCAPE_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
APPIUM_LINE_RE = re.compile(
    r"^(?P<ts>\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}:\d{3})\s+(?P<body>.*)$"
)
BRACKET_TOKENS_RE = re.compile(r"^(?:\[([^\]]+)\])+")
SINGLE_TOKEN_RE = re.compile(r"\[([^\]]+)\]")
HEX_SESSION_RE = re.compile(r"^[0-9a-f]{8}$")
DRIVER_TOKEN_RE = re.compile(r"^(?:XCUITestDriver|AndroidUiautomator2Driver)@[0-9a-f]+$")
POST_SESSION_REQ_RE = re.compile(r"^\[HTTP\]\s+-->\s+POST\s+/session(?:/|\s)(.*)")
POST_SESSION_RESP_RE = re.compile(
    r"^\[HTTP\]\s+<--\s+POST\s+/session\s+(?P<status>\S+)\s+(?P<dur>\S+)\s+ms"
)
DELETE_SESSION_REQ_RE = re.compile(
    r"^(?:\[[0-9a-f]+\])?\[HTTP\]\s+-->\s+DELETE\s+/session/(?P<sid>[0-9a-f-]+)"
)
DELETE_SESSION_RESP_RE = re.compile(
    r"^(?:\[[0-9a-f]+\])?\[HTTP\]\s+<--\s+DELETE\s+/session/(?P<sid>[0-9a-f-]+)\s+(?P<status>\S+)"
)
OBSOLETE_SESSION_RE = re.compile(
    r"already in use by another session identified by (?P<other>[0-9a-f-]+).*Terminating the obsolete session"
)
WDA_STATUS_NOISE_RE = re.compile(
    r"(?:Matched '/status' to command name 'getStatus'"
    r"|Proxying \[GET /status\] to \[GET http://127\.0\.0\.1:\d+/status\]"
    r"|connect ECONNREFUSED 127\.0\.0\.1:\d+)"
)
ELEMENT_POLL_NOISE_RE = re.compile(
    r"(?:Encountered internal error running command:\s+(?:NoSuchElementError|StaleElementReferenceError):"
    r"|Matched W3C error code '(?:no such element|stale element reference)' to (?:NoSuchElementError|StaleElementReferenceError))"
)
STACK_LINE_RE = re.compile(r"^\s*(?:at\s+|Error:|Caused by:|\^|~|\|)")

MILESTONE_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"Creating session with W3C capabilities:"),
    re.compile(r"WDA is currently not running"),
    re.compile(r"The simulator has \d+ bundle"),
    re.compile(r"Trying to start WebDriverAgent"),
    re.compile(r"Beginning test with command 'xcodebuild"),
    re.compile(r"Output from xcodebuild will not be logged"),
    re.compile(r"Waiting up to \d+ms for WebDriverAgent to start"),
    re.compile(r"WebDriverAgent successfully started after"),
    re.compile(r"Unable to (?:start|launch|connect to running) WebDriverAgent"),
    re.compile(r"Shutting down 'xcodebuild' process"),
    re.compile(r"xcodebuild exited with code"),
    re.compile(r"Simulator with UDID .* is already"),
    re.compile(r"Setting autoFillPasswords to"),
    re.compile(r"Is Apple Silicon CPU:"),
    re.compile(r"App '[^']+' is (?:already )?installed"),
    re.compile(r"noReset is requested"),
    re.compile(r"Terminating the obsolete session"),
    re.compile(r"Error: WebDriverAgent is not initialized"),
    re.compile(r"Sending createSession command to WDA"),
    re.compile(r"WDA session startup took"),
    re.compile(r"Removing session [0-9a-f-]+ from our master session list"),
)

CAPABILITY_KEYS = (
    "platformName",
    "appium:deviceName",
    "appium:platformVersion",
    "appium:udid",
    "appium:bundleId",
    "appium:webDriverAgentUrl",
    "appium:derivedDataPath",
    "appium:usePrebuiltWDA",
    "appium:noReset",
    "appium:autoFillPasswords",
    "appium:isHeadless",
    "appium:wdaLaunchTimeout",
    "appium:wdaStartupRetries",
    "appium:showXcodeLog",
)

GENERIC_ERROR_RE = re.compile(
    r"(?:(?:^|\s)(?:ERROR|FATAL|SEVERE)\b"
    r"|\b(?:Error|TypeError|ReferenceError|RangeError|SyntaxError|AssertionError|"
    r"WebDriverError|TimeoutError|SessionNotCreatedError|InvalidSessionIdError|"
    r"UnknownError|UnhandledPromiseRejection|Exception):"
    r"|✖|FAILED in |Process completed with exit code [1-9]|##\[error\]|::error::"
    r"|Timeout after \d+ms"
    r"|\b(?:still not (?:displayed|existing|clickable|enabled)|did not become active|"
    r"exited with code [1-9])\b"
    r"|\b(?:xcodebuild|ld|clang|javac|adb):.*error:)",
    re.IGNORECASE,
)


def strip_ansi(text: str) -> str:
    return ANSI_ESCAPE_RE.sub("", text).rstrip("\r\n")


def parse_appium_ts(ts: str) -> datetime | None:
    try:
        return datetime.strptime(ts, "%Y-%m-%d %H:%M:%S:%f")
    except ValueError:
        return None


def fmt_seconds(seconds: float) -> str:
    if seconds >= 60:
        mins = int(seconds // 60)
        rem = seconds - mins * 60
        return f"{seconds:.1f}s ({mins}m {rem:.1f}s)"
    return f"{seconds:.1f}s"


def truncate_line(text: str, max_len: int = 260) -> str:
    if len(text) <= max_len:
        return text
    return text[: max_len - 3] + "..."


@dataclass
class ReportLocations:
    input_path: Path
    report_root: Path | None
    logs_dir: Path
    allure_dir: Path | None
    core_sim_dir: Path | None
    crash_reports_dir: Path | None
    simulator_json: Path | None
    wda_build_log: Path | None
    wda_launch_log: Path | None
    appium_log: Path | None
    other_logs: list[Path] = field(default_factory=list)


@dataclass
class SessionRecord:
    index: int
    start_line: int
    start_ts_str: str
    start_ts: datetime | None
    caps: dict[str, object] = field(default_factory=dict)
    driver_tag: str | None = None
    session_id: str | None = None
    end_line: int | None = None
    end_ts_str: str | None = None
    end_ts: datetime | None = None
    post_status: str | None = None
    post_duration_ms: str | None = None
    delete_status: str | None = None
    terminated_by: str | None = None
    milestones: list[tuple[int, str, str]] = field(default_factory=list)
    errors: list[tuple[int, str, str, list[str]]] = field(default_factory=list)
    stalls: list[tuple[float, int, str, str, int, str, str]] = field(default_factory=list)
    poll_bursts: list[tuple[int, str, str, int]] = field(default_factory=list)
    element_poll_noise_count: int = 0
    recent_tail: deque[tuple[int, str, str]] = field(default_factory=lambda: deque(maxlen=25))
    last_line_no: int | None = None
    last_ts_str: str | None = None
    last_ts: datetime | None = None
    last_body: str | None = None
    _active_burst_start: tuple[int, str] | None = None
    _active_burst_end_ts: str | None = None
    _active_burst_count: int = 0

    def close_burst(self) -> None:
        if self._active_burst_start is not None and self._active_burst_count > 0:
            self.poll_bursts.append(
                (
                    self._active_burst_start[0],
                    self._active_burst_start[1],
                    self._active_burst_end_ts or self._active_burst_start[1],
                    self._active_burst_count,
                )
            )
        self._active_burst_start = None
        self._active_burst_end_ts = None
        self._active_burst_count = 0

    def is_failure_or_aborted(self) -> bool:
        if self.terminated_by is not None:
            return True
        if self.post_status != "200":
            return True
        if self.delete_status != "200":
            return True
        if self.errors:
            return True
        return False

    def outcome_label(self) -> str:
        parts: list[str] = []
        if self.post_status == "200" and self.delete_status == "200" and not self.errors:
            parts.append("PASSED / CLEAN EXIT")
        else:
            if self.post_status == "-":
                parts.append("CLIENT ABORTED POST /session")
            elif self.post_status and self.post_status != "200":
                parts.append(f"FAILED POST /session (HTTP {self.post_status})")
            elif self.post_status is None and not self.session_id:
                parts.append("INCOMPLETE / NO POST /session RESPONSE")
            if self.terminated_by:
                parts.append(f"TERMINATED AS OBSOLETE BY [{self.terminated_by}]")
            if self.errors and not parts:
                parts.append("FAILED / ERRORS LOGGED")
            if not parts:
                parts.append("ENDED WITHOUT DELETE /session")
        return "; ".join(parts)


def resolve_locations(raw_input: Path, ignored_outputs: set[Path]) -> ReportLocations:
    resolved = raw_input.resolve()
    if not resolved.exists() or not resolved.is_dir():
        raise FileNotFoundError(f"Directory not found: {raw_input}")

    if (resolved / "logs").is_dir():
        report_root = resolved
        logs_dir = resolved / "logs"
    else:
        logs_dir = resolved
        report_root = resolved.parent if (resolved.parent / "allure-results").is_dir() else None

    allure_dir = None
    if report_root and (report_root / "allure-results").is_dir():
        allure_dir = report_root / "allure-results"

    core_sim_dir = logs_dir / "core-simulator" if (logs_dir / "core-simulator").is_dir() else None
    crash_reports_dir = logs_dir / "crash-reports" if (logs_dir / "crash-reports").is_dir() else None
    sim_json = logs_dir / "simulator.json"
    wda_log = logs_dir / "wda-build.log"
    wda_launch_log = logs_dir / "wda-launch.log"
    appium_log = logs_dir / "appium.log"

    known = {
        p.resolve()
        for p in (sim_json, wda_log, wda_launch_log, appium_log)
        if p.exists()
    }
    known.update(p.resolve() for p in ignored_outputs)

    other_logs: list[Path] = []
    for path in sorted(logs_dir.rglob("*")):
        if not path.is_file():
            continue
        rpath = path.resolve()
        if rpath in known:
            continue
        if core_sim_dir and core_sim_dir.resolve() in rpath.parents:
            continue
        if crash_reports_dir and crash_reports_dir.resolve() in rpath.parents:
            continue
        if path.name in {"test-failure-lines.log", "failure-debug-summary.log"}:
            continue
        if path.suffix.lower() in {".log", ".txt", ".out", ".err"}:
            other_logs.append(path)

    return ReportLocations(
        input_path=resolved,
        report_root=report_root,
        logs_dir=logs_dir,
        allure_dir=allure_dir,
        core_sim_dir=core_sim_dir,
        crash_reports_dir=crash_reports_dir,
        simulator_json=sim_json if sim_json.is_file() else None,
        wda_build_log=wda_log if wda_log.is_file() else None,
        wda_launch_log=wda_launch_log if wda_launch_log.is_file() else None,
        appium_log=appium_log if appium_log.is_file() else None,
        other_logs=other_logs,
    )


def summarize_inventory(loc: ReportLocations) -> list[str]:
    lines = [
        "=== 1. FOLDER INVENTORY ===",
        f"Input path:   {loc.input_path}",
        f"Logs dir:     {loc.logs_dir}",
        f"Allure dir:   {loc.allure_dir if loc.allure_dir else 'not found'}",
        f"CoreSim dir:  {loc.core_sim_dir if loc.core_sim_dir else 'not collected'}",
        f"Crash dir:    {loc.crash_reports_dir if loc.crash_reports_dir else 'not collected'}",
        "",
        "Files in logs dir:",
    ]
    for path in sorted(loc.logs_dir.iterdir()):
        if path.is_file():
            lines.append(f"  - {path.name} ({path.stat().st_size:,} bytes)")
        elif path.is_dir():
            count = sum(1 for _ in path.rglob("*") if _.is_file())
            lines.append(f"  - {path.name}/ ({count} files)")
    return lines


def summarize_simulator_json(path: Path | None) -> list[str]:
    lines = ["=== 2. SIMULATOR METADATA (simulator.json) ==="]
    if not path:
        lines.append("simulator.json not found.")
        return lines
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        lines.append(f"Failed to parse simulator.json: {exc}")
        return lines

    lines.append(
        f"Device:   {data.get('device')} | Runtime: {data.get('runtime')} | UDID: {data.get('udid')}"
    )
    autofill = data.get("autofill", {})
    if autofill:
        lines.append(f"AutoFill: {json.dumps(autofill)}")
    typing = data.get("typing", {})
    if typing:
        compact_typing = {
            k: typing.get(k)
            for k in (
                "input_assist",
                "KeyboardPrediction",
                "KeyboardAutocorrection",
                "KeyboardInlineCompletion",
                "locale",
            )
            if k in typing
        }
        lines.append(f"Typing:   {json.dumps(compact_typing or typing)}")
    return lines


def summarize_wda_build(path: Path | None) -> list[str]:
    lines = ["=== 3. WDA BUILD SUMMARY (wda-build.log) ==="]
    if not path:
        lines.append("wda-build.log not found.")
        return lines

    outcome = "UNKNOWN (no TEST BUILD marker found)"
    error_lines: list[tuple[int, str]] = []
    tail: deque[tuple[int, str]] = deque(maxlen=12)
    total_lines = 0

    with path.open("r", encoding="utf-8", errors="replace") as fh:
        for idx, raw in enumerate(fh, 1):
            total_lines = idx
            clean = strip_ansi(raw)
            tail.append((idx, clean))
            if "** TEST BUILD SUCCEEDED **" in clean:
                outcome = f"SUCCEEDED (line {idx})"
            elif "** TEST BUILD FAILED **" in clean or "** BUILD FAILED **" in clean:
                outcome = f"FAILED (line {idx})"
            elif re.search(
                r"(?:\berror:\s|fatal error:|CodeSign error|Provisioning profile|xcodebuild: error:)",
                clean,
                re.IGNORECASE,
            ):
                error_lines.append((idx, clean))

    lines.append(f"Total lines: {total_lines} | Outcome: {outcome}")
    if error_lines:
        lines.append(f"Matched build errors ({len(error_lines)}, showing up to 20):")
        for lno, text in error_lines[:20]:
            lines.append(f"  {lno}: {truncate_line(text)}")
    if "FAILED" in outcome or "UNKNOWN" in outcome or error_lines:
        lines.append("Tail:")
        for lno, text in tail:
            if text:
                lines.append(f"  {lno}: {truncate_line(text)}")
    else:
        for lno, text in list(tail)[-3:]:
            if text:
                lines.append(f"  {lno}: {truncate_line(text)}")
    return lines


def summarize_allure(allure_dir: Path | None) -> list[str]:
    lines = ["=== 4. ALLURE RESULTS SUMMARY ==="]
    if not allure_dir:
        lines.append("allure-results directory not found.")
        return lines

    counts: Counter[str] = Counter()
    non_passed: list[dict[str, object]] = []
    result_files = sorted(allure_dir.glob("*-result.json"))
    for rfile in result_files:
        try:
            data = json.loads(rfile.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            counts["unreadable"] += 1
            non_passed.append({"file": rfile.name, "status": "unreadable", "message": str(exc)})
            continue
        status = str(data.get("status", "unknown"))
        counts[status] += 1
        if status != "passed":
            details = data.get("statusDetails") or {}
            attachments = [a.get("source") for a in data.get("attachments", []) if a.get("source")]
            non_passed.append(
                {
                    "file": rfile.name,
                    "status": status,
                    "name": data.get("name"),
                    "fullName": data.get("fullName"),
                    "message": details.get("message", ""),
                    "trace": details.get("trace", ""),
                    "attachments": attachments[-3:],
                }
            )

    summary_str = ", ".join(f"{k}={v}" for k, v in sorted(counts.items())) or "none"
    lines.append(f"Result files: {len(result_files)} ({summary_str})")
    if not non_passed:
        lines.append(
            "Note: No non-passed test cases in Allure. If a spec failed before Mocha hooks "
            "(e.g. session creation / WDA startup failure), Allure writes no result for that spec."
        )
    else:
        for item in non_passed:
            lines.append(
                f"  - [{item.get('status')}] {item.get('fullName') or item.get('name')} ({item.get('file')})"
            )
            if item.get("message"):
                lines.append(f"    message: {truncate_line(str(item['message']), 300)}")
            if item.get("trace"):
                trace_head = " | ".join(str(item["trace"]).splitlines()[:4])
                lines.append(f"    trace:   {truncate_line(trace_head, 300)}")
            if item.get("attachments"):
                lines.append(f"    attachments: {', '.join(map(str, item['attachments']))}")
    return lines


def extract_compact_caps(raw_json: str) -> dict[str, object]:
    try:
        parsed = json.loads(raw_json)
    except json.JSONDecodeError:
        return {}
    caps_obj = parsed.get("capabilities", parsed)
    always = caps_obj.get("alwaysMatch", caps_obj)
    if not isinstance(always, dict):
        return {}
    return {k.replace("appium:", ""): always[k] for k in CAPABILITY_KEYS if k in always}


def parse_tokens(body: str) -> tuple[list[str], str]:
    match = BRACKET_TOKENS_RE.match(body)
    if not match:
        return [], body
    token_block = match.group(0)
    tokens = SINGLE_TOKEN_RE.findall(token_block)
    rest = body[len(token_block) :].lstrip()
    return tokens, rest


def analyze_appium_log(
    path: Path | None, stall_seconds: float, tail_commands: int
) -> list[str]:
    lines = ["=== 5. APPIUM SESSION TIMELINE & FAILURE DETAILS (appium.log) ==="]
    if not path:
        lines.append("appium.log not found.")
        return lines

    sessions: list[SessionRecord] = []
    by_sid: dict[str, SessionRecord] = {}
    by_driver: dict[str, SessionRecord] = {}
    pending_post_stack: list[SessionRecord] = []
    global_stalls: list[tuple[float, int, str, str, int, str, str]] = []
    unscoped_errors: list[tuple[int, str, str]] = []
    show_xcode_false_on_failure = False

    prev_global: tuple[int, str, datetime, str] | None = None
    active_error_session: SessionRecord | None = None
    current_error_stack: list[str] | None = None
    multiline_post_session: SessionRecord | None = None

    with path.open("r", encoding="utf-8", errors="replace") as fh:
        for line_no, raw in enumerate(fh, 1):
            clean = strip_ansi(raw)
            m = APPIUM_LINE_RE.match(clean)
            if not m:
                if current_error_stack is not None and STACK_LINE_RE.match(clean):
                    if len(current_error_stack) < 8:
                        current_error_stack.append(clean.strip())
                    continue
                current_error_stack = None
                continue

            ts_str = m.group("ts")
            ts_dt = parse_appium_ts(ts_str)
            body = m.group("body")
            tokens, rest = parse_tokens(body)

            if prev_global is not None and ts_dt is not None:
                gap = (ts_dt - prev_global[2]).total_seconds()
                if gap >= stall_seconds:
                    global_stalls.append(
                        (gap, prev_global[0], prev_global[1], prev_global[3], line_no, ts_str, body)
                    )
            if ts_dt is not None:
                prev_global = (line_no, ts_str, ts_dt, body)

            # New POST /session request
            req_m = POST_SESSION_REQ_RE.match(body)
            if req_m:
                current_error_stack = None
                sess = SessionRecord(
                    index=len(sessions) + 1,
                    start_line=line_no,
                    start_ts_str=ts_str,
                    start_ts=ts_dt,
                    caps=extract_compact_caps(req_m.group(1)),
                    recent_tail=deque(maxlen=tail_commands),
                )
                sessions.append(sess)
                pending_post_stack.append(sess)
                multiline_post_session = sess
                continue

            # POST /session response (<-- POST /session ...)
            resp_m = POST_SESSION_RESP_RE.match(body)
            if resp_m:
                current_error_stack = None
                status = resp_m.group("status")
                dur = resp_m.group("dur")
                target = pending_post_stack.pop(0) if pending_post_stack else (sessions[-1] if sessions else None)
                if target:
                    target.post_status = status
                    target.post_duration_ms = dur
                    target.end_line = line_no
                    target.end_ts_str = ts_str
                    target.end_ts = ts_dt
                    if status != "200":
                        target.milestones.append((line_no, ts_str, body))
                continue

            # Identify session via [8-hex] or [Driver@xxxx] or pending session
            sid_tok = next((t for t in tokens if HEX_SESSION_RE.match(t)), None)
            drv_tok = next((t for t in tokens if DRIVER_TOKEN_RE.match(t)), None)
            sess: SessionRecord | None = None

            if sid_tok and sid_tok in by_sid:
                sess = by_sid[sid_tok]
            elif drv_tok and drv_tok in by_driver:
                sess = by_driver[drv_tok]
                if sid_tok:
                    sess.session_id = sid_tok
                    by_sid[sid_tok] = sess
            elif sid_tok:
                # Try matching newest pending session without sid yet
                for cand in reversed(pending_post_stack):
                    if cand.session_id is None:
                        sess = cand
                        break
                if sess is None and sessions:
                    sess = sessions[-1]
                if sess:
                    sess.session_id = sid_tok
                    by_sid[sid_tok] = sess
            elif drv_tok and pending_post_stack:
                for cand in pending_post_stack:
                    if cand.driver_tag is None or cand.driver_tag == drv_tok:
                        sess = cand
                        break
                if sess:
                    sess.driver_tag = drv_tok
                    by_driver[drv_tok] = sess

            if multiline_post_session and not sess and "AppiumDriver@" in body:
                sess = multiline_post_session

            if not sess:
                if re.search(r"\b(?:ERROR|FATAL|Error:|SIGTERM|SIGINT)\b", body):
                    unscoped_errors.append((line_no, ts_str, body))
                continue

            # Track per-session gap before updating last_ts
            is_status_noise = bool(WDA_STATUS_NOISE_RE.search(body))
            if sess.last_ts is not None and ts_dt is not None and not is_status_noise:
                sess_gap = (ts_dt - sess.last_ts).total_seconds()
                if sess_gap >= stall_seconds and not sess._active_burst_start:
                    sess.stalls.append(
                        (
                            sess_gap,
                            sess.last_line_no or line_no,
                            sess.last_ts_str or ts_str,
                            sess.last_body or "",
                            line_no,
                            ts_str,
                            body,
                        )
                    )

            if is_status_noise:
                if "ECONNREFUSED" in body:
                    if sess._active_burst_start is None:
                        sess._active_burst_start = (line_no, ts_str)
                    sess._active_burst_end_ts = ts_str
                    sess._active_burst_count += 1
                continue
            else:
                sess.close_burst()

            sess.last_line_no = line_no
            sess.last_ts_str = ts_str
            sess.last_ts = ts_dt
            sess.last_body = body
            sess.end_line = line_no
            sess.end_ts_str = ts_str
            sess.end_ts = ts_dt

            # Collapse routine NoSuchElementError/StaleElementReferenceError polling noise
            if ELEMENT_POLL_NOISE_RE.search(body):
                sess.element_poll_noise_count += 1
                current_error_stack = None
                continue

            # Check obsolete session kill pointing at another session
            obs_m = OBSOLETE_SESSION_RE.search(body)
            if obs_m:
                other_short = obs_m.group("other").split("-")[0]
                if other_short in by_sid:
                    by_sid[other_short].terminated_by = sess.session_id or f"session#{sess.index}"
                    by_sid[other_short].milestones.append((line_no, ts_str, body))

            del_m = DELETE_SESSION_RESP_RE.match(body)
            if del_m:
                sess.delete_status = del_m.group("status")

            if any(pat.search(body) for pat in MILESTONE_PATTERNS):
                sess.milestones.append((line_no, ts_str, body))

            is_err = (
                "Encountered internal error running command:" in body
                or bool(GENERIC_ERROR_RE.search(body))
            )
            if is_err:
                stack_buf: list[str] = []
                sess.errors.append((line_no, ts_str, body, stack_buf))
                current_error_stack = stack_buf
                active_error_session = sess
            else:
                current_error_stack = None

            sess.recent_tail.append((line_no, ts_str, body))

    for sess in sessions:
        sess.close_burst()
        if sess.is_failure_or_aborted() and sess.caps.get("showXcodeLog") is False:
            show_xcode_false_on_failure = True

    lines.append(f"Sessions detected: {len(sessions)}")
    if global_stalls:
        lines.append("")
        lines.append(f"Global time gaps >= {stall_seconds:.0f}s ({len(global_stalls)}):")
        for gap, l1, t1, b1, l2, t2, b2 in global_stalls:
            lines.append(f"  - GAP {fmt_seconds(gap)}: {t1} (L{l1}) -> {t2} (L{l2})")
            lines.append(f"      before: {truncate_line(b1, 180)}")
            lines.append(f"      after:  {truncate_line(b2, 180)}")

    first_caps_json: str | None = None
    for sess in sessions:
        failed = sess.is_failure_or_aborted()
        lines.append("")
        sid_display = sess.session_id or "no-id"
        lines.append(
            f"--- Session #{sess.index} [{sid_display}] ({sess.start_ts_str} -> {sess.end_ts_str or '?'}, "
            f"lines {sess.start_line}..{sess.end_line or '?'}) :: {sess.outcome_label()} ---"
        )
        if sess.caps:
            caps_json = json.dumps(sess.caps)
            if first_caps_json is None:
                first_caps_json = caps_json
                lines.append(f"  Caps: {caps_json}")
            elif failed or caps_json != first_caps_json:
                lines.append(f"  Caps: {caps_json}")
            else:
                lines.append("  Caps: (same as Session #1)")
        if sess.element_poll_noise_count:
            lines.append(f"  Collapsed routine element-poll misses: {sess.element_poll_noise_count}")
        if sess.poll_bursts:
            for blno, bstart, bend, bcnt in sess.poll_bursts:
                lines.append(f"  WDA /status ECONNREFUSED burst: {bcnt}x from {bstart} to {bend} (from L{blno})")

        if sess.stalls:
            lines.append(f"  Session stalls >= {stall_seconds:.0f}s ({len(sess.stalls)}):")
            for gap, l1, t1, b1, l2, t2, b2 in sess.stalls:
                lines.append(f"    * STALL {fmt_seconds(gap)}: {t1} (L{l1}) -> {t2} (L{l2})")
                lines.append(f"        last before stall: {truncate_line(b1, 180)}")
                lines.append(f"        resumed with:      {truncate_line(b2, 180)}")

        if sess.milestones:
            lines.append("  Key milestones:")
            for lno, ts_str, mbody in sess.milestones:
                lines.append(f"    {lno} ({ts_str}): {truncate_line(mbody, 220)}")

        if sess.errors:
            lines.append(f"  Errors ({len(sess.errors)}):")
            for lno, ts_str, ebody, stack in sess.errors:
                lines.append(f"    {lno} ({ts_str}): {truncate_line(ebody, 260)}")
                for sline in stack[:6]:
                    lines.append(f"      {truncate_line(sline, 200)}")

        if failed and sess.recent_tail:
            lines.append(f"  Last {len(sess.recent_tail)} non-polling session lines:")
            for lno, ts_str, tbody in sess.recent_tail:
                lines.append(f"    {lno} ({ts_str}): {truncate_line(tbody, 220)}")

    if unscoped_errors:
        lines.append("")
        lines.append("Server / unscoped notable lines:")
        for lno, ts_str, body in unscoped_errors[-15:]:
            lines.append(f"  {lno} ({ts_str}): {truncate_line(body, 220)}")

    if show_xcode_false_on_failure:
        lines.append("")
        lines.append(
            "COVERAGE HINT: At least one failed/stalled session ran with appium:showXcodeLog=false, "
            "so xcodebuild stdout/stderr during WDA launch was not recorded."
        )

    return lines


HEX_ADDR_RE = re.compile(r"\b0x[0-9a-f]+\b", re.IGNORECASE)
SYSLOG_PREFIX_RE = re.compile(
    r"^(?:[A-Z][a-z]{2}\s+\d+\s+\d{2}:\d{2}:\d{2}|\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.:]\d+)?(?:Z|[+-]\d{4})?)\s+"
)
PID_BRACKET_RE = re.compile(r"\[\d+\]")


def normalize_error_signature(line: str) -> str:
    sig = SYSLOG_PREFIX_RE.sub("", line)
    sig = PID_BRACKET_RE.sub("[PID]", sig)
    sig = HEX_ADDR_RE.sub("0xADDR", sig)
    return sig


def summarize_ips_file(path: Path) -> str | None:
    try:
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            first_line = fh.readline().strip()
            rest_text = fh.read(32768)
    except OSError:
        return None
    if not first_line.startswith("{"):
        return None
    try:
        header = json.loads(first_line)
        body = json.loads(rest_text) if rest_text.strip().endswith("}") else {}
    except json.JSONDecodeError:
        body = {}
        try:
            header = json.loads(first_line)
        except json.JSONDecodeError:
            return None
        decoder = json.JSONDecoder()
        try:
            body, _ = decoder.raw_decode(rest_text.lstrip())
        except json.JSONDecodeError:
            pass

    app = header.get("app_name") or header.get("name") or path.name
    ts = body.get("captureTime") or header.get("timestamp") or "?"
    exc = body.get("exception") or {}
    term = body.get("termination") or {}
    exc_desc = f"{exc.get('type', '?')}/{exc.get('signal', '?')}" if exc else "n/a"
    term_desc = term.get("indicator") or term.get("code") or ""
    return f"  - {path.name}: app={app} time={ts} exception={exc_desc}" + (
        f" termination={term_desc}" if term_desc else ""
    )


def summarize_extra_logs(
    files: Iterable[Path], label: str, max_unique_blocks_per_file: int = 25
) -> list[str]:
    file_list = sorted(files)
    if not file_list:
        return []
    lines = [f"=== {label} ({len(file_list)} file(s)) ==="]
    for path in file_list:
        if path.suffix.lower() == ".ips":
            ips_line = summarize_ips_file(path)
            if ips_line:
                lines.append(ips_line)
                continue

        matched: list[str] = []
        ring: deque[tuple[int, str]] = deque(maxlen=2)
        last_printed = 0
        in_spec_reporter = False
        unique_blocks = 0
        seen_sigs: dict[str, list[object]] = {}

        try:
            with path.open("r", encoding="utf-8", errors="replace") as fh:
                for lno, raw in enumerate(fh, 1):
                    clean = strip_ansi(raw)
                    if '"spec" Reporter:' in clean:
                        in_spec_reporter = True
                        unique_blocks += 1
                        matched.append(f"  [SPEC REPORTER line {lno}] {clean}")
                        last_printed = lno
                        continue
                    if in_spec_reporter:
                        matched.append(f"    {lno}: {clean}")
                        last_printed = lno
                        if clean.startswith("Spec Files:"):
                            in_spec_reporter = False
                        continue

                    if GENERIC_ERROR_RE.search(clean):
                        sig = normalize_error_signature(clean)
                        if sig in seen_sigs:
                            entry = seen_sigs[sig]
                            entry[1] = int(entry[1]) + 1
                            entry[2] = lno
                        elif unique_blocks < max_unique_blocks_per_file:
                            unique_blocks += 1
                            for ctx_no, ctx_line in ring:
                                if ctx_no > last_printed:
                                    matched.append(f"    {ctx_no}: {truncate_line(ctx_line)}")
                                    last_printed = ctx_no
                            idx_in_matched = len(matched)
                            if lno > last_printed:
                                matched.append(f"    {lno}: {truncate_line(clean)}")
                                last_printed = lno
                            seen_sigs[sig] = [idx_in_matched, 0, lno]

                    ring.append((lno, clean))
        except OSError as exc:
            lines.append(f"  - {path}: unreadable ({exc})")
            continue

        for idx_in_matched, rep_count, last_rep_lno in seen_sigs.values():
            if int(rep_count) > 0:
                matched[int(idx_in_matched)] += (
                    f"  [repeated {rep_count} more time(s), last at L{last_rep_lno}]"
                )

        if matched:
            total_hits = unique_blocks + sum(int(v[1]) for v in seen_sigs.values())
            lines.append(
                f"--- {path.name} ({unique_blocks} unique match(es), {total_hits} total) ---"
            )
            lines.extend(matched)

    if len(lines) == 1:
        lines.append("No error patterns matched.")
    return lines


def summarize_wda_launch(path: Path | None) -> list[str]:
    if not path:
        return []
    lines = ["=== 3B. WDA PRE-LAUNCH SUMMARY (wda-launch.log) ==="]
    error_lines: list[tuple[int, str]] = []
    markers: list[tuple[int, str]] = []
    tail: deque[tuple[int, str]] = deque(maxlen=15)
    total_lines = 0

    with path.open("r", encoding="utf-8", errors="replace") as fh:
        for idx, raw in enumerate(fh, 1):
            total_lines = idx
            clean = strip_ansi(raw)
            if "setsockopt SO_" not in clean:
                tail.append((idx, clean))
            if (
                clean.startswith("=== [wda]")
                or clean.startswith("[wda]")
                or "ServerURLHere" in clean
                or "Using singleton test manager" in clean
                or "Using general test manager" in clean
                or "BUILD INTERRUPTED" in clean
            ):
                markers.append((idx, clean))
            elif (
                "setsockopt SO_" not in clean
                and (
                    GENERIC_ERROR_RE.search(clean)
                    or "CodeSign" in clean
                    or "fatal" in clean.lower()
                )
            ):
                error_lines.append((idx, clean))

    lines.append(f"Total lines: {total_lines}")
    if markers:
        lines.append("Milestones:")
        for lno, text in markers[:40]:
            lines.append(f"  {lno}: {truncate_line(text)}")
    if error_lines:
        lines.append(f"Matched launch errors ({len(error_lines)}, showing up to 20):")
        for lno, text in error_lines[:20]:
            lines.append(f"  {lno}: {truncate_line(text)}")
    lines.append("Tail (filtered socket option noise):")
    for lno, text in tail:
        if text:
            lines.append(f"  {lno}: {truncate_line(text)}")
    return lines


def build_report(
    loc: ReportLocations, stall_seconds: float, tail_commands: int
) -> str:
    sections: list[list[str]] = [
        summarize_inventory(loc),
        summarize_simulator_json(loc.simulator_json),
        summarize_wda_build(loc.wda_build_log),
        summarize_wda_launch(loc.wda_launch_log),
        summarize_allure(loc.allure_dir),
        analyze_appium_log(loc.appium_log, stall_seconds=stall_seconds, tail_commands=tail_commands),
    ]
    if loc.core_sim_dir:
        core_files = [
            p
            for p in loc.core_sim_dir.rglob("*")
            if p.is_file() and p.suffix.lower() in {".log", ".txt", ".out", ".err", ".crash", ".ips"}
        ]
        sections.append(summarize_extra_logs(core_files, "6. CORE-SIMULATOR LOGS"))
    else:
        sections.append(
            [
                "=== 6. DIAGNOSTIC GAPS ===",
                "core-simulator/ logs are not present in this artifact. If CoreSimulator or WDA hangs "
                "with showXcodeLog=false, collect ~/Library/Logs/CoreSimulator on failure in CI.",
            ]
        )

    if loc.crash_reports_dir:
        crash_files = [
            p
            for p in loc.crash_reports_dir.rglob("*")
            if p.is_file() and p.suffix.lower() in {".ips", ".crash", ".log", ".txt"}
        ]
        sections.append(summarize_extra_logs(crash_files, "7. CRASH REPORTS"))

    if loc.other_logs:
        sections.append(summarize_extra_logs(loc.other_logs, "8. OTHER LOG FILES"))

    return "\n\n".join("\n".join(sec) for sec in sections if sec) + "\n"


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Extract compact, failure-relevant debugging context from an iOS CI report "
            "directory or its logs/ subdirectory."
        )
    )
    parser.add_argument(
        "report_or_logs_dir",
        type=Path,
        help="Path to downloaded report folder (e.g. ios-simulator-test-reports) or its logs/ dir.",
    )
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=None,
        help="Output file path (default: <logs_dir>/failure-debug-summary.log).",
    )
    parser.add_argument(
        "--stdout",
        action="store_true",
        help="Print extracted summary to stdout instead of only writing the output file.",
    )
    parser.add_argument(
        "--stall-seconds",
        type=float,
        default=15.0,
        help="Minimum time gap in seconds to flag as a stall/hang (default: 15).",
    )
    parser.add_argument(
        "--tail-commands",
        type=int,
        default=25,
        help="Number of trailing non-polling Appium lines to keep per failed/aborted session (default: 25).",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv or sys.argv[1:])
    default_name = "failure-debug-summary.log"

    ignored: set[Path] = set()
    if args.output:
        ignored.add(args.output)
    else:
        ignored.add(args.report_or_logs_dir / default_name)
        ignored.add(args.report_or_logs_dir / "logs" / default_name)

    try:
        loc = resolve_locations(args.report_or_logs_dir, ignored)
    except FileNotFoundError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    output_path = args.output.resolve() if args.output else (loc.logs_dir / default_name)
    report = build_report(loc, stall_seconds=args.stall_seconds, tail_commands=args.tail_commands)

    if args.stdout:
        sys.stdout.write(report)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(report, encoding="utf-8")
    out_stream = sys.stderr if args.stdout else sys.stdout
    print(f"Wrote failure debug summary: {output_path} ({os.path.getsize(output_path):,} bytes)", file=out_stream)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
