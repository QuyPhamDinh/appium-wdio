#!/usr/bin/env python3
"""Select, boot, and provision the iOS simulator used by the Appium suite.

Adapted from the simulator preparation used by XCUIAutomation-LifeCycleDemo.
The approach is framework agnostic and relies on three ideas that matter on
cold CI runners:

* AutoFill and keyboard preferences are written while the device is shut down,
  so iOS reads them during boot. On a cold simulator without managed
  configuration profile plists yet, the script performs an initial boot to
  materialize ``UserConfigurationProfiles``, shuts down, sets
  ``allowPasswordAutoFill`` to ``NO``, and boots cleanly for the test run.
* The demo app is installed while ``simctl bootstatus`` is still running.
  ``simctl install`` is accepted as soon as the device is ``Booted`` and it
  blocks instead of failing, so the install hides behind the boot.
* The selected UDID is the only value written to stdout, which lets the
  workflow capture it with a command substitution.
"""

from __future__ import annotations

import argparse
import json
import plistlib
import re
import subprocess
import sys
import threading
import time
from concurrent.futures import Future
from dataclasses import dataclass
from pathlib import Path

RUNTIME_PREFIX = "com.apple.CoreSimulator.SimRuntime.iOS-"
DEFAULT_PIN = Path("ci/simulator.json")
DEFAULT_APP = Path("apps/wdiodemoapp.app")
APP_BUNDLE_ID = "org.wdiodemoapp"

AUTOFILL_BOOL_PREFS: tuple[tuple[str, dict[str, bool]], ...] = (
    (
        "com.apple.WebUI",
        {
            "AutoFillPasswords": False,
            "SavePasswords": False,
        },
    ),
    (
        "com.apple.Safari",
        {
            "AutoFillPasswords": False,
            "OfferToSaveLoginCredentials": False,
        },
    ),
    (
        "com.apple.UIKit.StartUpOptions",
        {
            "DidShowStrongPasswordIntroduction": True,
        },
    ),
    (
        "com.apple.Passwords",
        {
            "AutoFillPromptDisabled": True,
        },
    ),
)
PASSWORD_AUTOFILL_PROFILE_PATHS = (
    "Library/UserConfigurationProfiles/EffectiveUserSettings.plist",
    "Library/UserConfigurationProfiles/PublicInfo/PublicEffectiveUserSettings.plist",
    "Containers/Shared/SystemGroup/systemgroup.com.apple.configurationprofiles/Library/ConfigurationProfiles/UserSettings.plist",
)
PASSWORD_AUTOFILL_PROFILE_KEY = "restrictedBool.allowPasswordAutoFill.value"

EN_US_KEYBOARD = "en_US@sw=QWERTY;hw=Automatic"
KEYBOARD_PREFERENCES_DOMAIN = "com.apple.keyboard.preferences"
KEYBOARD_PREDICTIVE_DOMAIN = "com.apple.keyboard.predictive"

# Input assistance rewrites what is typed instead of storing it verbatim:
# autocorrect can replace a word, smart punctuation can swap quotes, and the
# prediction bar can swallow the first tap. They are per-layout settings, so a
# new keyboard can re-enable them; every run pins them back off.
INPUT_ASSIST_KEYBOARD_KEYS = (
    "KeyboardAutocorrection",
    "KeyboardAutocapitalization",
    "KeyboardCheckSpelling",
    "KeyboardPeriodShortcut",
    "KeyboardSmartPunctuation",
    "KeyboardMathExpressionCompletion",
    "HWKeyboardAutocorrection",
    "HWKeyboardAutocapitalization",
)
INPUT_ASSIST_PREDICTIVE_KEYS = (
    "KeyboardPrediction",
    "KeyboardInlineCompletion",
)
INPUT_ASSIST_KEYS = INPUT_ASSIST_KEYBOARD_KEYS + INPUT_ASSIST_PREDICTIVE_KEYS


@dataclass(frozen=True)
class Device:
    name: str
    udid: str
    runtime_id: str
    version: tuple[int, ...]

    @property
    def runtime(self) -> str:
        return "iOS " + ".".join(str(part) for part in self.version)


def log(message: str) -> None:
    print(f"[simulator] {message}", file=sys.stderr, flush=True)


def run(cmd: list[str], *, timeout: float | None = None) -> None:
    subprocess.run(
        cmd,
        check=True,
        text=True,
        timeout=timeout,
        stdout=sys.stderr,
        stderr=sys.stderr,
    )


def capture(cmd: list[str], *, timeout: float | None = None) -> str:
    return subprocess.run(
        cmd,
        check=True,
        text=True,
        timeout=timeout,
        capture_output=True,
    ).stdout


def runtime_version(runtime_id: str) -> tuple[int, ...]:
    suffix = runtime_id.removeprefix(RUNTIME_PREFIX)
    match = re.match(r"^(\d+(?:-\d+)*)", suffix)
    if not match:
        return ()
    return tuple(int(part) for part in match.group(1).split("-"))


def version_from_text(text: str) -> tuple[int, ...]:
    match = re.search(r"(\d+(?:\.\d+)*)", text or "")
    if not match:
        return ()
    return tuple(int(part) for part in match.group(1).split("."))


def load_pin(path: Path) -> dict:
    try:
        pin = json.loads(path.read_text())
    except FileNotFoundError:
        raise SystemExit(f"error: simulator pin not found: {path}")
    except json.JSONDecodeError as error:
        raise SystemExit(f"error: invalid simulator pin {path}: {error}")
    if not pin.get("device") or not pin.get("runtime"):
        raise SystemExit(
            f"error: {path} needs both 'device' and 'runtime', for example "
            '{"device": "iPhone 16 Pro", "runtime": "iOS 18.5"}'
        )
    return pin


def available_devices() -> list[Device]:
    output = capture(["xcrun", "simctl", "list", "devices", "available", "-j"], timeout=120)
    devices = json.loads(output)["devices"]
    result = []
    for runtime_id, entries in devices.items():
        if not runtime_id.startswith(RUNTIME_PREFIX):
            continue
        version = runtime_version(runtime_id)
        if not version:
            continue
        for entry in entries:
            if entry.get("isAvailable") and entry.get("name", "").startswith("iPhone"):
                result.append(
                    Device(
                        name=entry["name"],
                        udid=entry["udid"],
                        runtime_id=runtime_id,
                        version=version,
                    )
                )
    if not result:
        raise SystemExit("error: no available iPhone simulators found")
    return result


def select(devices: list[Device], pin: dict | None, latest: bool) -> Device:
    if latest:
        newest = max(device.version for device in devices)
        candidates = [device for device in devices if device.version == newest]
        preferred = [
            device for device in candidates if pin and device.name == pin.get("device")
        ]
        chosen = (preferred or sorted(candidates, key=lambda device: device.name))[0]
        log(f"latest runtime: {chosen.runtime}")
        return chosen

    assert pin is not None
    want_version = version_from_text(pin["runtime"])
    matches = [
        device
        for device in devices
        if device.version == want_version and device.name == pin["device"]
    ]
    if matches:
        return matches[0]

    available = sorted({f"{device.name} ({device.runtime})" for device in devices})
    raise SystemExit(
        f"error: pinned simulator {pin['device']} ({pin['runtime']}) is not available.\n"
        f"Available: {', '.join(available)}\n"
        "Update ci/simulator.json or the runner image."
    )


def booted_udids() -> set[str]:
    output = capture(["xcrun", "simctl", "list", "devices", "booted", "-j"], timeout=120)
    devices = json.loads(output)["devices"]
    return {entry["udid"] for entries in devices.values() for entry in entries}


def device_state(udid: str) -> str:
    output = capture(["xcrun", "simctl", "list", "devices", "-j"], timeout=120)
    devices = json.loads(output)["devices"]
    for entries in devices.values():
        for entry in entries:
            if entry.get("udid") == udid:
                return str(entry.get("state") or "")
    return ""


def shutdown_simulator(udid: str, timeout_seconds: float = 60.0) -> None:
    log("shutting down simulator to apply managed AutoFill configuration")
    subprocess.run(
        ["xcrun", "simctl", "shutdown", udid],
        text=True,
        capture_output=True,
        timeout=120,
    )
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        if device_state(udid) == "Shutdown":
            return
        time.sleep(1)
    raise SystemExit(f"error: simulator {udid} did not shut down within {timeout_seconds:.0f}s")


def erase_simulator(udid: str) -> None:
    state = device_state(udid)
    if state and state != "Shutdown":
        shutdown_simulator(udid)
    log(f"erasing simulator {udid} for clean boot state")
    run(["xcrun", "simctl", "erase", udid], timeout=120)


def verify_testmanagerd(udid: str, timeout_seconds: float = 15.0) -> bool:
    """Confirm testmanagerd is registered in the booted simulator's launchd domain."""
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        result = subprocess.run(
            ["xcrun", "simctl", "spawn", udid, "launchctl", "print", "system/com.apple.testmanagerd"],
            text=True,
            capture_output=True,
            timeout=30,
        )
        if result.returncode == 0:
            log("testmanagerd service verified in simulator launchd domain")
            return True
        time.sleep(1)
    log("warning: com.apple.testmanagerd not yet visible in simulator launchd domain")
    return False


def ensure_booted(device: Device, already_booted: bool) -> None:
    if already_booted:
        log("simulator already booted")
        return
    log(f"booting {device.name} ({device.udid})")
    run(["xcrun", "simctl", "boot", device.udid], timeout=300)


# ---------------------------------------------------------------------------
# Preferences written before boot
# ---------------------------------------------------------------------------


def simulator_data_dir(udid: str) -> Path:
    return Path.home() / "Library/Developer/CoreSimulator/Devices" / udid / "data"


def preferences_dir(udid: str) -> Path:
    return simulator_data_dir(udid) / "Library/Preferences"


def domain_plist(udid: str, domain: str) -> Path:
    return preferences_dir(udid) / f"{domain}.plist"


def autofill_plist(udid: str) -> Path:
    return domain_plist(udid, "com.apple.WebUI")


def global_preferences_plist(udid: str) -> Path:
    return preferences_dir(udid) / ".GlobalPreferences.plist"


def keyboard_preferences_plist(udid: str) -> Path:
    return preferences_dir(udid) / "com.apple.keyboard.preferences.plist"


def predictive_preferences_plist(udid: str) -> Path:
    return preferences_dir(udid) / "com.apple.keyboard.predictive.plist"


def plist_bool(path: Path, key: str) -> str | None:
    result = subprocess.run(
        ["plutil", "-extract", key, "raw", "-o", "-", str(path)],
        text=True,
        capture_output=True,
    )
    if result.returncode != 0:
        return None
    return result.stdout.strip()


def plist_json(path: Path, key: str) -> object | None:
    result = subprocess.run(
        ["plutil", "-extract", key, "json", "-o", "-", str(path)],
        text=True,
        capture_output=True,
    )
    if result.returncode != 0:
        return None
    try:
        return json.loads(result.stdout)
    except json.JSONDecodeError:
        return None


def plist_buddy(path: Path, command: str) -> None:
    subprocess.run(
        ["/usr/libexec/PlistBuddy", "-c", command, str(path)],
        text=True,
        capture_output=True,
    )


def ensure_plist(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        run(["plutil", "-create", "xml1", str(path)], timeout=60)


def plist_set_string(path: Path, key: str, value: str) -> None:
    plist_buddy(path, f"Delete :{key}")
    plist_buddy(path, f"Add :{key} string {value}")


def plist_set_array(path: Path, key: str, values: list[str]) -> None:
    plist_buddy(path, f"Delete :{key}")
    plist_buddy(path, f"Add :{key} array")
    for index, value in enumerate(values):
        plist_buddy(path, f"Add :{key}:{index} string {value}")


def plist_set_bool(path: Path, key: str, value: bool) -> None:
    plist_buddy(path, f"Delete :{key}")
    plist_buddy(path, f"Add :{key} bool {'true' if value else 'false'}")


def read_password_autofill_profiles(udid: str) -> dict[str, str]:
    data_dir = simulator_data_dir(udid)
    values: dict[str, str] = {}
    for relative_path in PASSWORD_AUTOFILL_PROFILE_PATHS:
        path = data_dir / relative_path
        if not path.exists():
            continue
        value = plist_bool(path, PASSWORD_AUTOFILL_PROFILE_KEY)
        if value is not None:
            values[path.name] = value
    return values


def password_autofill_profiles_disabled(profiles: dict[str, str]) -> bool:
    return bool(profiles) and all(value in {"false", "0"} for value in profiles.values())


def wait_for_password_autofill_profiles(
    udid: str, timeout_seconds: float = 20.0
) -> dict[str, str]:
    deadline = time.monotonic() + timeout_seconds
    profiles: dict[str, str] = {}
    while time.monotonic() < deadline:
        profiles = read_password_autofill_profiles(udid)
        if len(profiles) == len(PASSWORD_AUTOFILL_PROFILE_PATHS):
            return profiles
        if profiles:
            # Give CoreSimulator/profiled a brief moment to finish writing sibling plists.
            time.sleep(2)
            return read_password_autofill_profiles(udid)
        time.sleep(1)
    return profiles


def disable_password_autofill_profiles(udid: str) -> dict[str, str]:
    data_dir = simulator_data_dir(udid)
    for relative_path in PASSWORD_AUTOFILL_PROFILE_PATHS:
        path = data_dir / relative_path
        if not path.exists():
            continue
        if plist_bool(path, PASSWORD_AUTOFILL_PROFILE_KEY) is None:
            continue
        run(
            [
                "plutil",
                "-replace",
                PASSWORD_AUTOFILL_PROFILE_KEY,
                "-bool",
                "NO",
                str(path),
            ],
            timeout=60,
        )
    return read_password_autofill_profiles(udid)


def disable_autofill_preboot(device: Device) -> None:
    """Disable Password AutoFill before boot by editing preferences and profile plists.

    The first ``simctl spawn`` on a cold simulator can spend minutes waiting
    for services, and iOS reads managed configuration profiles only during
    boot, so values are written to disk while the device is shut down.
    """
    for domain, settings in AUTOFILL_BOOL_PREFS:
        path = domain_plist(device.udid, domain)
        ensure_plist(path)
        for key, value in settings.items():
            plist_set_bool(path, key, value)
            actual = plist_bool(path, key)
            expected = {"true", "1"} if value else {"false", "0"}
            if actual not in expected:
                raise SystemExit(
                    f"error: could not set {domain} {key} before boot (value={actual!r})"
                )

    profiles = disable_password_autofill_profiles(device.udid)
    if profiles and not password_autofill_profiles_disabled(profiles):
        raise SystemExit(
            f"error: could not disable managed Password AutoFill before boot ({profiles!r})"
        )
    log(
        "AutoFill disabled in simulator preferences before boot"
        + (f" (profiles={profiles})" if profiles else " (no profile plists yet)")
    )


def configure_typing_preboot(device: Device) -> None:
    """Pin an en-US keyboard and locale before boot.

    UI text entry is layout-sensitive: another locale or keyboard can transform
    or drop characters, which shows up as intermittent typing failures.
    """
    globals_path = global_preferences_plist(device.udid)
    keyboard_path = keyboard_preferences_plist(device.udid)
    predictive_path = predictive_preferences_plist(device.udid)
    ensure_plist(globals_path)
    ensure_plist(keyboard_path)
    ensure_plist(predictive_path)

    plist_set_string(globals_path, "AppleLocale", "en_US")
    plist_set_string(globals_path, "AKLastLocale", "en_US")
    plist_set_array(globals_path, "AppleLanguages", ["en-US"])
    plist_set_array(globals_path, "ApplePasscodeKeyboards", ["en_US"])
    plist_set_array(keyboard_path, "KeyboardsCurrentAndNext", [EN_US_KEYBOARD])
    plist_buddy(keyboard_path, "Delete :DictationLanguagesEnabled")
    plist_buddy(keyboard_path, "Add :DictationLanguagesEnabled dict")
    plist_buddy(keyboard_path, "Add :DictationLanguagesEnabled:en_US bool true")
    for key in INPUT_ASSIST_KEYBOARD_KEYS:
        plist_set_bool(keyboard_path, key, False)
    for key in INPUT_ASSIST_PREDICTIVE_KEYS:
        plist_set_bool(predictive_path, key, False)

    locale = plist_bool(globals_path, "AppleLocale")
    languages = plist_json(globals_path, "AppleLanguages")
    keyboards = plist_json(keyboard_path, "KeyboardsCurrentAndNext")
    assist = read_input_assist_plists(device.udid)
    if (
        locale != "en_US"
        or languages != ["en-US"]
        or keyboards != [EN_US_KEYBOARD]
    ):
        raise SystemExit(
            "error: could not pin the en-US keyboard before boot "
            f"(locale={locale!r}, languages={languages!r}, keyboards={keyboards!r})"
        )
    if not input_assist_disabled(assist):
        enabled = sorted(key for key, value in assist.items() if value != "false")
        raise SystemExit(
            "error: could not disable input assistance before boot "
            f"(still enabled: {', '.join(enabled)})"
        )
    log("typing environment pinned to en-US before boot (input assistance off)")


def read_input_assist_plists(udid: str) -> dict[str, str]:
    keyboard_path = keyboard_preferences_plist(udid)
    predictive_path = predictive_preferences_plist(udid)
    values: dict[str, str] = {}
    for key in INPUT_ASSIST_KEYBOARD_KEYS:
        values[key] = plist_bool(keyboard_path, key) or ""
    for key in INPUT_ASSIST_PREDICTIVE_KEYS:
        values[key] = plist_bool(predictive_path, key) or ""
    return values


def input_assist_disabled(values: dict[str, str]) -> bool:
    return all(values.get(key) == "false" for key in INPUT_ASSIST_KEYS)


def read_typing_plists(udid: str) -> dict[str, str]:
    languages = plist_json(global_preferences_plist(udid), "AppleLanguages")
    keyboards = plist_json(keyboard_preferences_plist(udid), "KeyboardsCurrentAndNext")
    environment = {
        "locale": plist_bool(global_preferences_plist(udid), "AppleLocale") or "",
        "languages": " ".join(languages) if isinstance(languages, list) else "",
        "keyboards": " ".join(keyboards) if isinstance(keyboards, list) else "",
    }
    environment.update(read_input_assist_plists(udid))
    return environment


def typing_environment_ok(environment: dict[str, str]) -> bool:
    keyboards = environment.get("keyboards", "")
    return (
        "en_US" in keyboards
        and "Telex" not in keyboards
        and input_assist_disabled(environment)
    )


# ---------------------------------------------------------------------------
# Preferences verified after boot
# ---------------------------------------------------------------------------


def read_live_autofill(udid: str) -> str:
    result = subprocess.run(
        [
            "xcrun",
            "simctl",
            "spawn",
            udid,
            "defaults",
            "read",
            "com.apple.WebUI",
            "AutoFillPasswords",
        ],
        text=True,
        capture_output=True,
        timeout=300,
    )
    if result.returncode != 0:
        return ""
    return result.stdout.strip()


def configure_autofill_live(udid: str) -> None:
    log("setting AutoFill through the booted simulator")
    for domain, settings in AUTOFILL_BOOL_PREFS:
        for key, value in settings.items():
            run(
                [
                    "xcrun",
                    "simctl",
                    "spawn",
                    udid,
                    "defaults",
                    "write",
                    domain,
                    key,
                    "-bool",
                    "true" if value else "false",
                ],
                timeout=300,
            )
    value = read_live_autofill(udid)
    if value not in {"0", "false"}:
        log(f"warning: AutoFillPasswords is {value!r}, expected '0'")


def verify_autofill_environment(udid: str) -> dict[str, object]:
    webui_value = plist_bool(autofill_plist(udid), "AutoFillPasswords") or ""
    if webui_value not in {"false", "0"}:
        live_value = read_live_autofill(udid)
        if live_value in {"0", "false"}:
            webui_value = live_value
    profiles = read_password_autofill_profiles(udid)
    profiles_ok = password_autofill_profiles_disabled(profiles)
    webui_ok = webui_value in {"false", "0"}
    if webui_ok and profiles_ok:
        log(f"AutoFill verified off (AutoFillPasswords={webui_value}, profiles={profiles})")
    else:
        log(
            "warning: Password AutoFill may still be active "
            f"(AutoFillPasswords={webui_value!r}, profiles={profiles!r})"
        )
    return {
        "AutoFillPasswords": webui_value,
        "profiles": profiles,
        "disabled": webui_ok and profiles_ok,
    }


def export_defaults(udid: str, domain: str) -> dict[str, object]:
    """Read a booted simulator's preference domain without a shell.

    ``simctl spawn ... /bin/sh -c`` aborts inside some runtimes, and the shell
    has no ``tr``, so the values are exported as a plist and parsed instead.
    """
    result = subprocess.run(
        ["xcrun", "simctl", "spawn", udid, "defaults", "export", domain, "-"],
        text=True,
        capture_output=True,
        timeout=300,
    )
    if result.returncode != 0 or not result.stdout.strip():
        return {}
    try:
        value = plistlib.loads(result.stdout.encode())
    except plistlib.InvalidFileException:
        return {}
    return value if isinstance(value, dict) else {}


def bool_text(value: object) -> str:
    if value is True:
        return "true"
    if value is False:
        return "false"
    return ""


def read_typing_environment(udid: str) -> dict[str, str]:
    try:
        globals_ = export_defaults(udid, "NSGlobalDomain")
        keyboard = export_defaults(udid, KEYBOARD_PREFERENCES_DOMAIN)
        predictive = export_defaults(udid, KEYBOARD_PREDICTIVE_DOMAIN)
    except subprocess.TimeoutExpired:
        log("warning: timed out reading the simulator keyboard preferences")
        return {}

    languages = globals_.get("AppleLanguages") or []
    keyboards = keyboard.get("KeyboardsCurrentAndNext") or []
    environment: dict[str, str] = {
        "locale": str(globals_.get("AppleLocale") or ""),
        "languages": " ".join(languages) if isinstance(languages, list) else "",
        "keyboards": " ".join(keyboards) if isinstance(keyboards, list) else "",
    }
    for key in INPUT_ASSIST_KEYBOARD_KEYS:
        environment[key] = bool_text(keyboard.get(key))
    for key in INPUT_ASSIST_PREDICTIVE_KEYS:
        environment[key] = bool_text(predictive.get(key))
    return environment


def configure_typing_live(udid: str) -> None:
    commands = [
        ["NSGlobalDomain", "AppleLocale", "-string", "en_US"],
        ["NSGlobalDomain", "AKLastLocale", "-string", "en_US"],
        ["NSGlobalDomain", "AppleLanguages", "-array", "en-US"],
        ["NSGlobalDomain", "ApplePasscodeKeyboards", "-array", "en_US"],
        [KEYBOARD_PREFERENCES_DOMAIN, "KeyboardsCurrentAndNext", "-array", EN_US_KEYBOARD],
    ]
    for key in INPUT_ASSIST_KEYBOARD_KEYS:
        commands.append([KEYBOARD_PREFERENCES_DOMAIN, key, "-bool", "false"])
    for key in INPUT_ASSIST_PREDICTIVE_KEYS:
        commands.append([KEYBOARD_PREDICTIVE_DOMAIN, key, "-bool", "false"])
    for command in commands:
        run(["xcrun", "simctl", "spawn", udid, "defaults", "write", *command], timeout=300)


def ensure_typing_environment(udid: str) -> dict[str, str]:
    environment = read_typing_plists(udid)
    if typing_environment_ok(environment):
        log("typing environment verified: en-US keyboard, input assistance off")
        return environment

    log("typing environment needs repair; applying live preferences")
    configure_typing_live(udid)
    environment = read_typing_environment(udid)
    if typing_environment_ok(environment):
        log("typing environment set to en-US with input assistance off")
    else:
        log(
            "warning: could not confirm an en-US keyboard with input assistance "
            "off; reboot the simulator before running UI tests if typing fails"
        )
    return environment


# ---------------------------------------------------------------------------
# App installation overlapped with boot
# ---------------------------------------------------------------------------


def try_install(udid: str, app_path: Path) -> str | None:
    result = subprocess.run(
        ["xcrun", "simctl", "install", udid, str(app_path)],
        text=True,
        capture_output=True,
        timeout=600,
    )
    if result.returncode == 0:
        return None
    message = (result.stderr or result.stdout).strip()
    return message.splitlines()[-1] if message else f"exit {result.returncode}"


def start_install(udid: str, app_path: Path, boot_started: float) -> Future[None]:
    """Install the app while the simulator is still booting.

    ``simctl install`` blocks until the device accepts the request instead of
    failing fast, and it only needs the device in the ``Booted`` state rather
    than a fully finished boot, so most of the install hides behind the boot.
    """
    future: Future[None] = Future()

    def worker() -> None:
        deadline = time.monotonic() + 600
        attempts = 0
        last_error = "timed out"
        while time.monotonic() < deadline:
            attempts += 1
            error = try_install(udid, app_path)
            if error is None:
                log(
                    f"accepted {app_path.name} on attempt {attempts} at "
                    f"{time.monotonic() - boot_started:.1f}s after boot started"
                )
                return
            last_error = error
            if attempts == 1 or attempts % 10 == 0:
                log(f"install attempt {attempts} not ready yet: {error}")
            time.sleep(2)
        raise SystemExit(f"error: app install did not succeed: {last_error}")

    def runner() -> None:
        try:
            future.set_result(worker())
        except BaseException as error:  # re-raised by future.result()
            future.set_exception(error)

    threading.Thread(target=runner, name="app-install", daemon=True).start()
    return future


def verify_install(udid: str) -> None:
    run(
        ["xcrun", "simctl", "get_app_container", udid, APP_BUNDLE_ID, "app"],
        timeout=120,
    )


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--latest",
        action="store_true",
        help="Use the newest installed iOS runtime instead of the pin (canary).",
    )
    parser.add_argument(
        "--pin",
        type=Path,
        default=DEFAULT_PIN,
        help="Simulator pin file (default: ci/simulator.json).",
    )
    parser.add_argument(
        "--app",
        type=Path,
        default=DEFAULT_APP,
        help="Path to the extracted .app bundle to install.",
    )
    parser.add_argument(
        "--metadata",
        type=Path,
        help="Write the selected device metadata as JSON.",
    )
    parser.add_argument(
        "--clean",
        action="store_true",
        help="Erase the selected simulator before provisioning so stale state does not persist.",
    )
    args = parser.parse_args()

    pin = load_pin(args.pin) if args.pin.exists() else None
    if pin is None and not args.latest:
        raise SystemExit(f"error: simulator pin not found: {args.pin}")
    if not args.app.is_dir():
        raise SystemExit(
            f"error: app bundle not found: {args.app} (download the demo app first)"
        )

    started = time.monotonic()
    device = select(available_devices(), pin, args.latest)
    log(f"selected {device.name} ({device.runtime}): {device.udid}")
    if args.metadata:
        args.metadata.parent.mkdir(parents=True, exist_ok=True)
        args.metadata.write_text(
            json.dumps(
                {
                    "device": device.name,
                    "runtime": device.runtime,
                    "runtime_id": device.runtime_id,
                    "udid": device.udid,
                },
                indent=2,
            )
            + "\n"
        )

    if args.clean:
        erase_simulator(device.udid)
        booted_before = False
    else:
        booted_before = device.udid in booted_udids()
        if booted_before and not password_autofill_profiles_disabled(
            read_password_autofill_profiles(device.udid)
        ):
            log("booted simulator lacks disabled AutoFill profile; rebooting to apply offline")
            shutdown_simulator(device.udid)
            booted_before = False

    if not booted_before:
        disable_autofill_preboot(device)
        configure_typing_preboot(device)

        # Managed configuration profiles (`UserConfigurationProfiles`) only
        # exist after the simulator's first boot, and iOS only reads them
        # during boot. On a cold simulator, boot once to materialize them,
        # shut down, patch `allowPasswordAutoFill` offline, then boot cleanly.
        if not read_password_autofill_profiles(device.udid):
            log("cold simulator has no AutoFill profile plists yet; performing initial boot")
            init_boot_started = time.monotonic()
            ensure_booted(device, False)
            run(["xcrun", "simctl", "bootstatus", device.udid, "-b"], timeout=600)
            log(f"initial boot finished in {time.monotonic() - init_boot_started:.1f}s")
            wait_for_password_autofill_profiles(device.udid)
            shutdown_simulator(device.udid)
            disable_autofill_preboot(device)
            configure_typing_preboot(device)

    boot_started = time.monotonic()
    ensure_booted(device, booted_before)
    install = start_install(device.udid, args.app, boot_started)
    log("waiting for boot status")
    run(["xcrun", "simctl", "bootstatus", device.udid, "-b"], timeout=600)
    log(f"boot finished in {time.monotonic() - boot_started:.1f}s")

    # AutoFill is verified from disk first (cheap and exact for preboot mode)
    # and repaired through the booted simulator only when needed.
    if booted_before:
        configure_autofill_live(device.udid)
    else:
        value = plist_bool(autofill_plist(device.udid), "AutoFillPasswords")
        if value not in {"false", "0"}:
            log("preboot AutoFill value was not preserved; falling back")
            configure_autofill_live(device.udid)
    autofill = verify_autofill_environment(device.udid)

    typing = ensure_typing_environment(device.udid)
    typing["input_assist"] = "off" if input_assist_disabled(typing) else "on"
    if args.metadata:
        metadata = json.loads(args.metadata.read_text())
        metadata["autofill"] = autofill
        metadata["typing"] = typing
        args.metadata.write_text(json.dumps(metadata, indent=2) + "\n")

    install.result()
    verify_install(device.udid)
    testmanagerd_ready = verify_testmanagerd(device.udid)
    if args.metadata:
        metadata = json.loads(args.metadata.read_text())
        metadata["testmanagerd_ready"] = testmanagerd_ready
        args.metadata.write_text(json.dumps(metadata, indent=2) + "\n")
    log(
        "app install confirmed in "
        f"{time.monotonic() - boot_started:.1f}s (overlapped with boot)"
    )

    log(f"simulator ready in {time.monotonic() - started:.1f}s")
    print(device.udid)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except subprocess.TimeoutExpired as error:
        print(f"error: timed out: {error.cmd}", file=sys.stderr)
        sys.exit(1)
    except subprocess.CalledProcessError as error:
        print(
            f"error: command failed ({error.returncode}): {error.cmd}",
            file=sys.stderr,
        )
        sys.exit(1)
