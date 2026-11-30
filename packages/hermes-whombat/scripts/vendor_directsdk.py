#!/usr/bin/env python3
"""``pnpm hermes:directsdk``: vendor Nous's DirectSDK provider at the version the pinned Hermes release names.

Every Hermes release carries a plugin catalog (``plugin-catalog/claude-subscription-directsdk.yaml``) naming the
DirectSDK commit Nous reviewed for it. Whombat follows that catalog, so DirectSDK moves whenever Hermes does: the
latest-tested Hermes job runs this script after it moves the Hermes pin, and both are tested and shipped in one commit.

    vendor_directsdk.py              the catalog of the Hermes tag in agent-runtime/src/hermes/pin.ts
    vendor_directsdk.py --hermes vX  the catalog of that Hermes tag (the job passes the tag it is pinning)
    vendor_directsdk.py --check      offline: the vendored files match UPSTREAM.json, which names pin.ts's Hermes tag

The provider's own files are copied unchanged (its runtime modules, licence, readme, changelog, manifest and
pyproject; never its tests, evals, assets or agent notes), and ``UPSTREAM.json`` records the Hermes tag, the commit,
the version and every file's sha256. Whombat's own changes live in ``whombat_hermes/directsdk.py``, never here.
Needs only the standard library and the network (GitHub). ``GITHUB_TOKEN`` is used when set.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import shutil
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path

PACKAGE = Path(__file__).resolve().parent.parent
REPO = PACKAGE.parent.parent
PIN_FILE = REPO / "packages" / "agent-runtime" / "src" / "hermes" / "pin.ts"
VENDOR = PACKAGE / "vendor" / "claude-subscription-directsdk"
HERMES = "NousResearch/hermes-agent"
CATALOG = "plugin-catalog/claude-subscription-directsdk.yaml"
# The provider's runtime and the files that describe it; everything else in its folder stays upstream.
KEEP = {"LICENSE", "README.md", "CHANGELOG.md", "plugin.yaml", "pyproject.toml"}
SKIP = {"conftest.py"}
SHA = re.compile(r"[0-9a-f]{40}")
TAG = re.compile(r"v[0-9A-Za-z][0-9A-Za-z._-]*")


def pinned_tag() -> str:
    found = re.search(r"tag:\s*'([^']+)'", PIN_FILE.read_text())
    if not found:
        raise SystemExit(f"no Hermes tag in {PIN_FILE}")
    return found.group(1)


def fetch(url: str) -> bytes:
    headers = {"User-Agent": "whombat-vendor-directsdk"}
    token = os.environ.get("GITHUB_TOKEN")
    if token and url.startswith("https://api.github.com/"):
        headers["Authorization"] = f"Bearer {token}"
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=60) as response:
        return response.read()


def field(text: str, name: str) -> str:
    """One top-level scalar of the catalog's YAML (the file is flat key: value; no YAML library needed)."""
    found = re.search(rf"^{name}:\s*\"?([^\"\n]+?)\"?\s*$", text, re.MULTILINE)
    if not found:
        raise SystemExit(f"the catalog has no {name}")
    return found.group(1)


def catalog(tag: str) -> dict[str, str]:
    if not TAG.fullmatch(tag):
        raise SystemExit(f"not a Hermes tag: {tag}")
    text = fetch(f"https://raw.githubusercontent.com/{HERMES}/{tag}/{CATALOG}").decode()
    entry = {name: field(text, name) for name in ("repo", "sha", "subdir", "version")}
    repo = re.fullmatch(r"https://github\.com/([\w.-]+/[\w.-]+?)(?:\.git)?/?", entry["repo"])
    if not repo or not SHA.fullmatch(entry["sha"]) or not re.fullmatch(r"[\w.-]+", entry["subdir"]):
        raise SystemExit(f"unexpected catalog entry for {tag}: {entry}")
    entry["slug"] = repo.group(1)
    return entry


def provider_files(slug: str, sha: str, subdir: str) -> dict[str, bytes]:
    """The provider's top-level files at that commit, from GitHub's tarball (read in memory, nothing extracted)."""
    archive = fetch(f"https://api.github.com/repos/{slug}/tarball/{sha}")
    files: dict[str, bytes] = {}
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as tar:
        for member in tar.getmembers():
            parts = member.name.split("/")
            # <root>/<subdir>/<file>: only regular files directly in the provider's folder.
            if len(parts) != 3 or parts[1] != subdir or not member.isfile():
                continue
            name = parts[2]
            if name in SKIP or not (name.endswith(".py") or name in KEEP):
                continue
            data = tar.extractfile(member)
            if data is not None:
                files[name] = data.read()
    if "__init__.py" not in files or "LICENSE" not in files:
        raise SystemExit(f"{slug}@{sha}/{subdir} has no provider here")
    return files


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def vendor(tag: str) -> dict:
    entry = catalog(tag)
    files = provider_files(entry["slug"], entry["sha"], entry["subdir"])
    manifest = re.search(r"^version:\s*\"?([^\"\n]+?)\"?\s*$", files["plugin.yaml"].decode(), re.MULTILINE)
    if not manifest or manifest.group(1) != entry["version"]:
        raise SystemExit(f"the catalog says {entry['version']}, the provider's manifest doesn't agree")
    upstream = {
        "repository": f"https://github.com/{entry['slug']}",
        "commit": entry["sha"],
        "directory": entry["subdir"],
        "version": entry["version"],
        "hermes": {"tag": tag, "catalog": CATALOG},
        "files": {name: digest(data) for name, data in sorted(files.items())},
    }
    # Written beside the folder first, then swapped in, so a failure never leaves half a provider.
    staging = Path(tempfile.mkdtemp(prefix=".directsdk-", dir=VENDOR.parent))
    try:
        for name, data in files.items():
            (staging / name).write_bytes(data)
        (staging / "UPSTREAM.json").write_text(json.dumps(upstream, indent=2) + "\n")
        old = VENDOR.with_name(VENDOR.name + ".old")
        if VENDOR.exists():
            VENDOR.rename(old)
        try:
            staging.rename(VENDOR)
        except OSError:
            if old.exists():
                old.rename(VENDOR)
            raise
        shutil.rmtree(old, ignore_errors=True)
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    return upstream


def check() -> list[str]:
    problems = []
    upstream = json.loads((VENDOR / "UPSTREAM.json").read_text())
    tag = pinned_tag()
    if upstream.get("hermes", {}).get("tag") != tag:
        problems.append(f"UPSTREAM.json follows Hermes {upstream.get('hermes', {}).get('tag')}, pin.ts pins {tag}: "
                        "run pnpm hermes:directsdk")
    present = {p.name for p in VENDOR.iterdir() if p.is_file() and p.name != "UPSTREAM.json"}
    for name in sorted(present ^ set(upstream["files"])):
        problems.append(f"{name}: {'not in UPSTREAM.json' if name in present else 'missing'}")
    for name, want in upstream["files"].items():
        if name in present and digest((VENDOR / name).read_bytes()) != want:
            problems.append(f"{name}: changed since it was vendored")
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--hermes", help="the Hermes tag whose catalog to follow (default: pin.ts's)")
    parser.add_argument("--check", action="store_true", help="check the vendored copy offline")
    args = parser.parse_args()
    if args.check:
        problems = check()
        for problem in problems:
            print(f"directsdk: {problem}", file=sys.stderr)
        return 1 if problems else 0
    upstream = vendor(args.hermes or pinned_tag())
    print(f"DirectSDK {upstream['version']} ({upstream['commit'][:10]}), as Hermes {upstream['hermes']['tag']} names it")
    return 0


if __name__ == "__main__":
    sys.exit(main())
