#!/usr/bin/env python3
"""Build one Markdown note per installed app, shortcut, System Settings pane, Tinycast command and Switchblade command for the qmd `tinycast` index.

Standard library only. Network and subprocess lookups sit behind small
functions so the tests can pass data in instead.
"""

from __future__ import annotations

import argparse
import json
import plistlib
import re
import subprocess
import sys
import time
import tomllib
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from xml.parsers.expat import ExpatError

APP_DIRS = (
    "/Applications",
    "/Applications/Utilities",
    "/System/Applications",
    "/System/Applications/Utilities",
    "~/Applications",
)
DEFAULT_OUT = "~/.local/share/tinycast-semantic/apps"
SHORTCUTS_OUT = "~/.local/share/tinycast-semantic/shortcuts"
SETTINGS_OUT = "~/.local/share/tinycast-semantic/settings"
SETTINGS_DIR = Path("/System/Library/ExtensionKit/Extensions")
SETTINGS_POINT = "com.apple.Settings.extension.ui"
COMMANDS_OUT = "~/.local/share/tinycast-semantic/commands"
TINYCAST_APP = Path("/Applications/Tinycast.app")
TINYCAST_EXTENSIONS = "~/Library/Application Support/com.abueammar.tinycast/extensions"
OWN_EXTENSION = "tinycast-semantic"
SWITCHBLADE_OUT = "~/.local/share/tinycast-semantic/switchblade"
SWITCHBLADE = "/opt/homebrew/bin/switchblade"
SHORTCUTS = "/usr/bin/shortcuts"
SHORTCUT_LINE = re.compile(r"(.+) \(([0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12})\)")
CACHE_DIR = Path("~/.cache/tinycast-semantic").expanduser()
CASK_API = "https://formulae.brew.sh/api/cask.json"
LOOKUP_URL = "https://itunes.apple.com/lookup?bundleId={}&country=au&entity=macSoftware"
BREW = "/opt/homebrew/bin/brew"
APPSTORE_TTL = 30 * 86400
CATALOGUE_TTL = 7 * 86400
SOURCES = ("curated", "appstore", "cask-installed", "cask-catalogue", "cask-token", "none")


def warn(message: str) -> None:
    print(message, file=sys.stderr)


# --- app bundles ----------------------------------------------------------


def discover_apps(dirs=APP_DIRS) -> list[Path]:
    """Every *.app in the C1 folders, deduped by resolved path."""
    seen: set[Path] = set()
    found: list[Path] = []
    for directory in dirs:
        base = Path(directory).expanduser()
        try:
            entries = sorted(base.glob("*.app"))
        except OSError:
            continue
        for app in entries:
            resolved = app.resolve()
            if resolved in seen:
                continue
            seen.add(resolved)
            found.append(app)
    return found


def _text(value) -> str | None:
    return value.strip() or None if isinstance(value, str) else None


def read_plist(path: Path) -> dict:
    """A plist file's top-level dict, or {} when it is missing, unreadable or not a dict."""
    try:
        with open(path, "rb") as handle:
            data = plistlib.load(handle)
    # macOS ships plists plistlib rejects as XML (`NeptuneOneWallpaper.appex`).
    except (OSError, ValueError, ExpatError, plistlib.InvalidFileException):
        return {}
    return data if isinstance(data, dict) else {}


def read_app(path: Path) -> dict:
    """Identity from Info.plist. `*UsageDescription` keys are never touched."""
    info = read_plist(path / "Contents" / "Info.plist")
    name = _text(info.get("CFBundleDisplayName")) or _text(info.get("CFBundleName")) or path.stem
    return {
        "path": path,
        "file_name": path.name,
        "bundle_id": _text(info.get("CFBundleIdentifier")),
        "name": name,
        "category_type": _text(info.get("LSApplicationCategoryType")),
    }


# --- System Settings panes ------------------------------------------------


def read_pane(path: Path) -> dict | None:
    """A System Settings pane's bundle ID and English name; None for any other extension."""
    info = read_plist(path / "Contents" / "Info.plist")
    attributes = info.get("EXAppExtensionAttributes")
    legacy = info.get("NSExtension")
    point = (attributes.get("EXExtensionPointIdentifier") if isinstance(attributes, dict) else None) or (
        legacy.get("NSExtensionPointIdentifier") if isinstance(legacy, dict) else None
    )
    bundle_id = _text(info.get("CFBundleIdentifier"))
    if point != SETTINGS_POINT or not bundle_id:
        return None
    # Some panes carry an internal name (`MouseExtension`); the English table holds the shown one.
    english = read_plist(path / "Contents" / "Resources" / "InfoPlist.loctable").get("en")
    english = english if isinstance(english, dict) else {}
    name = (
        _text(english.get("CFBundleDisplayName"))
        or _text(info.get("CFBundleDisplayName"))
        or _text(info.get("CFBundleName"))
        or path.stem
    )
    return {"id": bundle_id, "key": bundle_id, "name": name}


def discover_panes(base: Path = SETTINGS_DIR) -> list[dict]:
    try:
        entries = sorted(base.glob("*.appex"))
    except OSError:
        return []
    return [pane for pane in map(read_pane, entries) if pane]


# --- Tinycast commands ----------------------------------------------------


def extension_commands(base: Path) -> list[dict] | None:
    """One item per command of each installed Tinycast extension but this one; None without the folder."""
    if not base.is_dir():
        return None
    items = []
    for manifest_path in sorted(base.glob("*/package.json")):
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            warn(f"{manifest_path}: {exc}")
            continue
        extension = manifest.get("name") if isinstance(manifest, dict) else None
        if not isinstance(extension, str) or extension == OWN_EXTENSION:
            continue
        for command in manifest.get("commands") or []:
            command_name = _text(command.get("name")) if isinstance(command, dict) else None
            if not command_name:
                continue
            item_id = f"extension.{extension}.{command_name}"
            # The extension's own line often names what the command's leaves out, such as the app it drives.
            parts = (_text(command.get("description")), _text(manifest.get("description")))
            parts = (p if p[-1] in ".!?" else f"{p}." for p in parts if p)
            items.append(
                {
                    "id": item_id,
                    "key": item_id,
                    "name": _text(command.get("title")) or command_name,
                    "description": " ".join(dict.fromkeys(parts)) or None,
                }
            )
    return items


def tinycast_commands(curated: dict) -> list[dict]:
    """Tinycast's own commands, which exist only as curated `command.<slug>` entries.

    ponytail: hand-kept from Tinycast 0.19.1's CommandID.swift; a new Tinycast command needs a curated entry.
    """
    return [
        {"id": key, "key": key, "name": _text(config.get("name")) or key}
        for key, config in curated.items()
        if key.startswith("command.")
    ]


# --- Switchblade commands -------------------------------------------------


def parse_switchblade(text: str) -> list[dict]:
    """One item per command in `switchblade commands`, less the `deny` ones, which its links refuse to run."""
    return [
        {"id": command["id"], "key": command["id"], "name": command["title"]}
        for command in json.loads(text)["data"]["commands"]
        if command["policy"] != "deny"
    ]


def list_switchblade() -> list[dict] | None:
    """Switchblade's own commands, or None when it is missing or its answer cannot be read."""
    try:
        done = subprocess.run([SWITCHBLADE, "commands"], capture_output=True, text=True, timeout=60, check=True)
        return parse_switchblade(done.stdout)
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as exc:
        warn(f"switchblade commands failed ({exc})")
        return None


def category_label(category_type: str | None) -> str | None:
    """`public.app-category.developer-tools` -> `Developer Tools`."""
    if not category_type:
        return None
    return category_type.rsplit(".", 1)[-1].replace("-", " ").title() or None


def mdls_category(path: Path) -> str | None:
    try:
        done = subprocess.run(
            ["mdls", "-raw", "-name", "kMDItemAppStoreCategory", str(path)],
            capture_output=True,
            text=True,
            timeout=30,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    value = done.stdout.strip()
    return None if not value or value == "(null)" else value


# --- caches ---------------------------------------------------------------


def _cache_read(path: Path, ttl: int):
    """(payload, fresh). payload is None when there is no usable cache."""
    try:
        age = time.time() - path.stat().st_mtime
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None, False
    return payload, age <= ttl


def _cache_write(path: Path, payload) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload), encoding="utf-8")
    except OSError as exc:
        warn(f"cache write failed for {path}: {exc}")


def _get_json(url: str, timeout: int):
    with urllib.request.urlopen(url, timeout=timeout) as response:
        return json.load(response)


def appstore_lookup(bundle_id: str) -> dict | None:
    """App Store record for a bundle ID. Misses are cached too."""
    cache = CACHE_DIR / "appstore" / f"{urllib.parse.quote(bundle_id, safe='')}.json"
    payload, fresh = _cache_read(cache, APPSTORE_TTL)
    if payload is not None and fresh:
        return payload.get("result")
    url = LOOKUP_URL.format(urllib.parse.quote(bundle_id, safe=""))
    try:
        results = (_get_json(url, 15) or {}).get("results") or []
    except (OSError, ValueError) as exc:
        if payload is not None:
            warn(f"App Store lookup failed for {bundle_id} ({exc}); using stale cache")
            return payload.get("result")
        warn(f"App Store lookup failed for {bundle_id} ({exc}); no cache, skipping that source")
        return None
    result = results[0] if results and isinstance(results[0], dict) else None
    _cache_write(cache, {"result": result})
    return result


def cask_app_names(cask: dict):
    for artifact in cask.get("artifacts") or []:
        if not isinstance(artifact, dict):
            continue
        for entry in artifact.get("app") or []:
            if isinstance(entry, str):
                yield Path(entry).name


def index_casks(casks) -> tuple[dict, dict]:
    """(desc by app file name, desc by cask token)."""
    by_app: dict[str, str] = {}
    by_token: dict[str, str] = {}
    for cask in casks or []:
        if not isinstance(cask, dict):
            continue
        desc = _text(cask.get("desc"))
        if not desc:
            continue
        token = _text(cask.get("token"))
        if token:
            by_token.setdefault(token, desc)
        for name in cask_app_names(cask):
            by_app.setdefault(name, desc)
    return by_app, by_token


def installed_cask_descs() -> dict[str, str]:
    try:
        done = subprocess.run(
            [BREW, "info", "--cask", "--installed", "--json=v2"],
            capture_output=True,
            text=True,
            timeout=180,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        warn(f"brew lookup failed ({exc}); carrying on without installed cask descriptions")
        return {}
    if done.returncode != 0:
        warn(f"brew exited {done.returncode}; carrying on without installed cask descriptions")
        return {}
    try:
        data = json.loads(done.stdout)
    except ValueError as exc:
        warn(f"brew output unreadable ({exc}); carrying on without installed cask descriptions")
        return {}
    by_app, _ = index_casks(data.get("casks"))
    return by_app


def cask_catalogue() -> tuple[dict, dict]:
    cache = CACHE_DIR / "cask.json"
    payload, fresh = _cache_read(cache, CATALOGUE_TTL)
    if payload is not None and fresh:
        return index_casks(payload)
    try:
        casks = _get_json(CASK_API, 60)
    except (OSError, ValueError) as exc:
        if payload is not None:
            warn(f"cask catalogue fetch failed ({exc}); using stale cache")
            return index_casks(payload)
        warn(f"cask catalogue fetch failed ({exc}); no cache, skipping that source")
        return {}, {}
    _cache_write(cache, casks)
    return index_casks(casks)


# --- curated --------------------------------------------------------------


def load_curated(path: Path, section: str = "apps") -> dict:
    try:
        with open(path, "rb") as handle:
            data = tomllib.load(handle)
    except FileNotFoundError:
        return {}
    entries = data.get(section) or {}
    return {k: v for k, v in entries.items() if isinstance(v, dict)}


# --- shortcuts ------------------------------------------------------------


def parse_shortcuts(text: str) -> list[dict]:
    """`Name (UUID)` lines, as `shortcuts list --show-identifiers` prints them."""
    found = []
    for line in text.splitlines():
        match = SHORTCUT_LINE.fullmatch(line)
        if match:
            found.append({"name": match[1], "id": match[2]})
    return found


def list_shortcuts() -> list[dict] | None:
    """The user's shortcuts, or None when `shortcuts list` fails."""
    try:
        done = subprocess.run(
            [SHORTCUTS, "list", "--show-identifiers"],
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        warn(f"shortcuts list failed ({exc})")
        return None
    if done.returncode != 0:
        warn(f"shortcuts list exited {done.returncode}: {done.stderr.strip()}")
        return None
    return parse_shortcuts(done.stdout)


# --- notes ----------------------------------------------------------------


def first_line(text) -> str | None:
    """First non-empty line, whitespace collapsed."""
    if not isinstance(text, str):
        return None
    for line in text.splitlines():
        collapsed = " ".join(line.split())
        if collapsed:
            return collapsed
    return None


def note_text(name: str, description: str | None, category: str | None, phrases) -> str:
    lines = [f"# {name}"]
    if description:
        lines.append(description)
    if category:
        lines.append(f"Category: {category}")
    if phrases:
        lines.append("Search phrases: " + "; ".join(phrases))
    return "\n".join(lines) + "\n"


def write_if_changed(path: Path, text: str) -> bool:
    try:
        if path.read_text(encoding="utf-8") == text:
            return False
    except (OSError, ValueError):
        pass
    path.write_text(text, encoding="utf-8")
    return True


def token_candidates(file_name: str):
    token = Path(file_name).stem.lower().replace(" ", "-")
    return (token, f"{token}-app")


def build(
    apps,
    curated,
    out_dir: Path,
    *,
    phrases: bool = True,
    appstore=lambda bundle_id: None,
    cask_installed=None,
    cask_by_app=None,
    cask_by_token=None,
    mdls=lambda path: None,
) -> dict:
    """Write the notes. Returns counts, the no-description and no-phrases lists and file stats."""
    cask_installed = cask_installed or {}
    cask_by_app = cask_by_app or {}
    cask_by_token = cask_by_token or {}
    out_dir.mkdir(parents=True, exist_ok=True)

    counts = dict.fromkeys(SOURCES, 0)
    missing: list[str] = []
    no_phrases: list[str] = []
    produced: set[str] = set()
    written = 0

    for app in apps:
        bundle_id = app["bundle_id"]
        config = curated.get(bundle_id) or {}
        if config.get("exclude"):
            continue

        store = None
        store_fetched = False

        def store_record():
            nonlocal store, store_fetched
            if not store_fetched:
                store = appstore(bundle_id)
                store_fetched = True
            return store or {}

        description = _text(config.get("description"))
        source = "curated" if description else None
        if not description:
            description = first_line(store_record().get("description"))
            source = "appstore" if description else None
        if not description:
            description = _text(cask_installed.get(app["file_name"]))
            source = "cask-installed" if description else None
        if not description:
            description = _text(cask_by_app.get(app["file_name"]))
            source = "cask-catalogue" if description else None
        if not description:
            for token in token_candidates(app["file_name"]):
                description = _text(cask_by_token.get(token))
                if description:
                    source = "cask-token"
                    break
        if not description:
            source = "none"
            missing.append(f"{app['name']} ({bundle_id})")
        counts[source] += 1

        category = category_label(app.get("category_type"))
        if not category:
            category = _text(mdls(app["path"]))
        if not category:
            category = _text(store_record().get("primaryGenreName"))

        app_phrases = [p for p in config.get("phrases") or [] if isinstance(p, str)]
        if not app_phrases:
            no_phrases.append(f"{app['name']} ({bundle_id})")
        note = note_text(app["name"], description, category, app_phrases if phrases else [])
        file_name = f"{bundle_id}.md"
        produced.add(file_name)
        if write_if_changed(out_dir / file_name, note):
            written += 1

    return {
        "counts": counts,
        "missing": missing,
        "no_phrases": no_phrases,
        "written": written,
        "removed": remove_stale(out_dir, produced),
        "notes": len(produced),
    }


def remove_stale(out_dir: Path, produced: set[str]) -> int:
    """Delete the notes this run did not write."""
    removed = 0
    for stale in out_dir.glob("*.md"):
        if stale.name not in produced:
            stale.unlink()
            removed += 1
    return removed


def build_items(items, curated, out_dir: Path, *, phrases: bool = True) -> dict | None:
    """Write one note per item, named `<id>.md`, with no Category line.

    Each item has `id`, `name`, `key` (its curated.toml key) and an optional
    `description`; a curated `name` or `description` replaces the item's.

    Returns None and touches no file when the list is None or empty: a failed or
    empty scan is far likelier than every item having gone, and deleting the
    notes would drop them from the index without an error.
    """
    if not items:
        return None
    out_dir.mkdir(parents=True, exist_ok=True)
    missing: list[str] = []
    no_phrases: list[str] = []
    produced: set[str] = set()
    written = 0
    for item in items:
        config = curated.get(item["key"]) or {}
        if config.get("exclude"):
            continue
        name = _text(config.get("name")) or item["name"]
        description = _text(config.get("description")) or _text(item.get("description"))
        if not description:
            missing.append(name)
        item_phrases = [p for p in config.get("phrases") or [] if isinstance(p, str)]
        if not item_phrases:
            no_phrases.append(name)
        file_name = f"{item['id']}.md"
        produced.add(file_name)
        note = note_text(name, description, None, item_phrases if phrases else [])
        if write_if_changed(out_dir / file_name, note):
            written += 1
    return {
        "missing": missing,
        "no_phrases": no_phrases,
        "written": written,
        "removed": remove_stale(out_dir, produced),
        "notes": len(produced),
    }


def build_commands(app: Path, extensions_dir: Path, curated, out_dir: Path, *, phrases: bool = True) -> dict | None:
    """Notes for Tinycast's commands. Without Tinycast they all go: nothing else can run them.

    Uninstalling the app leaves its extensions folder behind, so the folder cannot answer this.
    """
    if not app.exists():
        return {"missing": [], "no_phrases": [], "written": 0, "removed": remove_stale(out_dir, set()), "notes": 0}
    extensions = extension_commands(extensions_dir)
    if extensions is None:
        return None
    return build_items(extensions + tinycast_commands(curated), curated, out_dir, phrases=phrases)


def build_shortcuts(shortcuts, curated, out_dir: Path, *, phrases: bool = True) -> dict | None:
    """Shortcut notes are named by ID and curated by name. Curated text is the only description."""
    items = [{"id": s["id"], "key": s["name"], "name": s["name"]} for s in shortcuts or []]
    return build_items(items, curated, out_dir, phrases=phrases)


def report(label: str, result: dict | None) -> None:
    if result is None:
        warn(f"{label}: none found; kept the existing {label} notes")
        return
    warn(f"{label}: notes={result['notes']} written={result['written']} removed={result['removed']}")
    if result["missing"]:
        warn(f"{label} with no description: " + ", ".join(sorted(result["missing"])))
    if result["no_phrases"]:
        warn(f"{label} with no phrases: " + ", ".join(sorted(result["no_phrases"])))


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Build app, shortcut, pane and command notes for the tinycast index.")
    parser.add_argument("--no-phrases", action="store_true", help="leave out the search phrases line")
    parser.add_argument("--out", default=DEFAULT_OUT, help=f"output directory (default {DEFAULT_OUT})")
    args = parser.parse_args(argv)

    apps = []
    without_id = []
    for path in discover_apps():
        info = read_app(path)
        if info["bundle_id"]:
            apps.append(info)
        else:
            without_id.append(path.name)
    if without_id:
        warn(f"no CFBundleIdentifier ({len(without_id)}): " + ", ".join(sorted(without_id)))

    curated_path = Path(__file__).resolve().parent / "curated.toml"
    try:
        curated = load_curated(curated_path)
        curated_shortcuts = load_curated(curated_path, "shortcuts")
        curated_settings = load_curated(curated_path, "settings")
        curated_commands = load_curated(curated_path, "commands")
        curated_switchblade = load_curated(curated_path, "switchblade")
    except (tomllib.TOMLDecodeError, OSError) as exc:
        warn(f"{curated_path}: {exc}")
        return 2

    cask_by_app, cask_by_token = cask_catalogue()
    try:
        result = build(
            apps,
            curated,
            Path(args.out).expanduser(),
            phrases=not args.no_phrases,
            appstore=appstore_lookup,
            cask_installed=installed_cask_descs(),
            cask_by_app=cask_by_app,
            cask_by_token=cask_by_token,
            mdls=mdls_category,
        )
    except OSError as exc:
        warn(f"cannot write notes: {exc}")
        return 2

    counts = result["counts"]
    warn("sources: " + ", ".join(f"{name}={counts[name]}" for name in SOURCES))
    warn(f"notes={result['notes']} written={result['written']} removed={result['removed']}")
    if result["missing"]:
        warn("no description: " + ", ".join(sorted(result["missing"])))
    if result["no_phrases"]:
        warn("no phrases: " + ", ".join(sorted(result["no_phrases"])))

    phrases = not args.no_phrases
    try:
        report(
            "shortcuts",
            build_shortcuts(list_shortcuts(), curated_shortcuts, Path(SHORTCUTS_OUT).expanduser(), phrases=phrases),
        )
        report("settings", build_items(discover_panes(), curated_settings, Path(SETTINGS_OUT).expanduser(), phrases=phrases))
        extensions_dir, commands_out = Path(TINYCAST_EXTENSIONS).expanduser(), Path(COMMANDS_OUT).expanduser()
        report("commands", build_commands(TINYCAST_APP, extensions_dir, curated_commands, commands_out, phrases=phrases))
        report(
            "switchblade",
            build_items(list_switchblade(), curated_switchblade, Path(SWITCHBLADE_OUT).expanduser(), phrases=phrases),
        )
    except OSError as exc:
        warn(f"cannot write notes: {exc}")
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
