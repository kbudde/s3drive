#!/usr/bin/env python3
"""Run Renovate locally and apply its proposed updates to files.

Renovate's local platform is read-only, so this script runs Renovate in debug
mode, parses the "packageFiles with updates" debug block, and applies each
update's replaceString in place.

Usage:
  scripts/renovate-apply.py [--dry-run] [--all] [LOG_FILE]

With --dry-run the proposed updates are only printed. Major updates are
skipped unless --all is given. LOG_FILE re-parses a previous Renovate debug
log instead of running Renovate again.
"""
import json
import os
import shutil
import subprocess
import sys

ROOT = os.path.abspath(os.path.dirname(os.path.dirname(__file__)))
LOG = os.path.join(ROOT, ".renovate-run.log")
DEFAULT_IMAGE = "ghcr.io/renovatebot/renovate:latest"


def get_github_token() -> str:
    # An explicitly set (even empty) variable wins, so callers can disable the
    # token when the environment only provides an unusable placeholder.
    for name in ("GITHUB_COM_TOKEN", "RENOVATE_TOKEN", "GH_TOKEN"):
        if name in os.environ:
            return os.environ[name]
    try:
        out = subprocess.run(["gh", "auth", "token"], capture_output=True, text=True, check=False)
        if out.returncode == 0:
            return out.stdout.strip()
    except FileNotFoundError:
        pass
    return ""


def run_renovate() -> str:
    if not shutil.which("docker"):
        raise SystemExit("docker is required to run Renovate")
    token = get_github_token()
    image = os.environ.get("RENOVATE_IMAGE", DEFAULT_IMAGE)
    cmd = [
        "docker",
        "run",
        "--rm",
        "-v",
        f"{ROOT}:/usr/src/app",
        "-w",
        "/usr/src/app",
        "-e",
        f"GITHUB_COM_TOKEN={token}",
        "-e",
        f"RENOVATE_TOKEN={token}",
        "-e",
        "RENOVATE_CONFIG_FILE=/usr/src/app/renovate.json5",
        "-e",
        "LOG_LEVEL=debug",
        image,
        "--platform=local",
        "--dry-run=full",
    ]
    result = subprocess.run(cmd, capture_output=True, text=True)
    return result.stdout + "\n" + result.stderr


def extract_package_files(text: str) -> dict:
    marker = "DEBUG: packageFiles with updates"
    idx = text.find(marker)
    if idx == -1:
        raise SystemExit("Could not find 'packageFiles with updates' in Renovate output")
    start = text.find("{", idx)
    if start == -1:
        raise SystemExit("Could not find JSON after marker")
    depth = 0
    end = None
    for i in range(start, len(text)):
        ch = text[i]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                end = i
                break
    if end is None:
        raise SystemExit("Unterminated JSON in Renovate output")
    return json.loads(text[start : end + 1])


def updated_replace_string(dep: dict, update: dict) -> str | None:
    replace = dep.get("replaceString")
    if not replace:
        return None
    new = replace
    for old, value in (
        (dep.get("currentValue"), update.get("newValue")),
        (dep.get("currentDigest"), update.get("newDigest")),
    ):
        if old and value and old != value and old in new:
            new = new.replace(old, value, 1)
    return new if new != replace else None


def main() -> int:
    args = sys.argv[1:]
    dry_run = "--dry-run" in args
    include_major = "--all" in args
    logs = [arg for arg in args if arg not in ("--dry-run", "--all")]

    if logs:
        text = open(logs[0]).read()
    else:
        text = run_renovate()
        open(LOG, "w").write(text)

    data = extract_package_files(text)

    changes = 0
    for manager, files in data.items():
        for pf in files or []:
            rel_path = pf.get("packageFile")
            if not rel_path:
                continue
            for dep in pf.get("deps", []) or []:
                updates = dep.get("updates") or []
                if not updates:
                    continue
                # Renovate orders updates from the smallest to the largest
                # bump; apply the largest allowed one.
                allowed = [u for u in updates if include_major or u.get("updateType") != "major"]
                if not allowed:
                    largest = updates[-1]
                    print(
                        f"skip (major): {rel_path} {dep.get('depName')} "
                        f"{dep.get('currentValue')} -> {largest.get('newValue') or largest.get('newVersion')}"
                    )
                    continue
                update = allowed[-1]
                new_replace = updated_replace_string(dep, update)
                if not new_replace:
                    continue
                print(
                    f"update: {rel_path} {dep.get('depName')} "
                    f"{dep.get('currentValue')} -> {update.get('newValue') or update.get('newVersion')}"
                    f" ({update.get('updateType')})"
                )
                changes += 1
                if dry_run:
                    continue
                full_path = os.path.join(ROOT, rel_path)
                content = open(full_path).read()
                replace = dep.get("replaceString")
                if replace not in content:
                    print(f"warn: replaceString not found in {rel_path}")
                    continue
                open(full_path, "w").write(content.replace(replace, new_replace, 1))

    if dry_run:
        print(f"renovate proposed {changes} update(s) (dry run)")
    else:
        print(f"applied {changes} update(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
