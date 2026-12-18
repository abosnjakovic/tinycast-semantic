#!/usr/bin/env python3
"""Print the next release tag, then one release-note line per commit since the last tag.

Usage: next_version.py [auto|patch|minor|major]

`auto` reads the conventional commit types: a breaking change (`type!:` or a
`BREAKING CHANGE:` footer) bumps major, a `feat` bumps minor, anything else
bumps patch. With no `vX.Y.Z` tag yet, the base is v0.0.0.
"""

import re
import subprocess
import sys

TAG = re.compile(r"^v(\d+)\.(\d+)\.(\d+)$")
BREAKING = re.compile(r"^\w+(\([^)]*\))?!:|^BREAKING[ -]CHANGE:", re.MULTILINE)
FEATURE = re.compile(r"^feat(\([^)]*\))?:")


def next_version(last: str | None, messages: list[str], bump: str = "auto") -> str:
    if not messages:
        raise ValueError(f"nothing to release: no commits since {last}")
    major, minor, patch = map(int, TAG.match(last or "v0.0.0").groups())
    if bump == "auto":
        if any(BREAKING.search(m) for m in messages):
            bump = "major"
        elif any(FEATURE.match(m) for m in messages):
            bump = "minor"
        else:
            bump = "patch"
    if bump == "major":
        return f"v{major + 1}.0.0"
    if bump == "minor":
        return f"v{major}.{minor + 1}.0"
    if bump == "patch":
        return f"v{major}.{minor}.{patch + 1}"
    raise ValueError(f"unknown bump: {bump}")


def git(*args: str) -> str:
    return subprocess.run(["git", *args], check=True, capture_output=True, text=True).stdout


def main() -> None:
    bump = sys.argv[1] if len(sys.argv) > 1 else "auto"
    tags = [t for t in git("tag", "--merged", "HEAD", "--sort=-v:refname").split() if TAG.match(t)]
    last = tags[0] if tags else None
    log = git("log", "--no-merges", "--format=%B%x00", f"{last}..HEAD" if last else "HEAD")
    messages = [m.strip() for m in log.split("\0") if m.strip()]
    try:
        tag = next_version(last, messages, bump)
    except ValueError as error:
        sys.exit(str(error))
    print(tag)
    for message in messages:
        print(f"- {message.splitlines()[0]}")


if __name__ == "__main__":
    main()
