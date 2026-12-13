#!/usr/bin/env python3
"""Refresh OMP's public Ark context metadata; credentials stay in memory."""

import argparse
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request


BASE_URL = "https://ark.cn-beijing.volces.com/api/coding/v3"
DEFAULT_OUTPUT = Path(__file__).resolve().parents[1] / "module/omp/ark-context.json"


def resolve_key():
    key = os.environ.get("ARK_API_KEY", "").strip()
    if key:
        return key

    try:
        contents = Path("/run/secrets/ark.env").read_text()
    except (FileNotFoundError, PermissionError):
        contents = ""
    for line in contents.splitlines():
        words = shlex.split(line, comments=True)
        if words and words[0] == "export":
            words = words[1:]
        if len(words) == 1 and words[0].startswith("ARK_API_KEY="):
            key = words[0].partition("=")[2].strip()
            if key:
                return key

    env = dict(
        os.environ,
        # package/vault: the shell's VAULT_ADDR/VAULT_CACERT point at the current cluster.
        VAULT_ADDR=os.environ.get("OMP_VAULT_ADDR") or os.environ.get("VAULT_ADDR") or "https://10.3.2.24:8200",
        VAULT_CLIENT_TIMEOUT="5s",
        VAULT_MAX_RETRIES="0",
    )
    result = subprocess.run(
        ["bao", "kv", "get", "-mount=secret", "-field=key", "infra/ai/volcengine_ark"],
        env=env, capture_output=True, text=True, timeout=10,
    )
    if result.returncode or not result.stdout.strip():
        raise ValueError("Ark key lookup failed; check your bao login and OMP_VAULT_ADDR")
    return result.stdout.strip()


def fetch_models(key):
    request = urllib.request.Request(
        BASE_URL + "/models", headers={"Authorization": "Bearer " + key},
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def context_overrides(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("data"), list):
        raise ValueError("Ark response must contain a data array")
    overrides = {}
    skipped = 0
    for model in payload["data"]:
        if not isinstance(model, dict):
            raise ValueError("Ark returned a malformed model entry")
        apis = model.get("api_supported", {})
        if not isinstance(apis, dict):
            raise ValueError("Ark returned malformed API capabilities")
        if apis.get("chat/completions") is not True:
            continue
        model_id = model.get("id")
        if not isinstance(model_id, str) or not model_id.strip():
            raise ValueError("Ark returned a chat model without an ID")
        context = model.get("context_window")
        if context is None:
            limits = model.get("token_limits", {})
            if not isinstance(limits, dict):
                raise ValueError("Ark returned malformed token limits")
            context = limits.get("context_window")
        if context is None:
            skipped += 1
            continue
        if type(context) is not int or not 0 < context <= 2**53 - 1:
            raise ValueError("Ark returned an invalid context window")
        override = {"contextWindow": context}
        if model_id in overrides and overrides[model_id] != override:
            raise ValueError("Ark returned conflicting context windows for one model")
        overrides[model_id] = override
    if not overrides:
        raise ValueError("Ark returned no chat models with context windows; keeping existing overrides")
    return overrides, skipped


def write_overrides(output, overrides):
    rendered = json.dumps(overrides, indent=2, sort_keys=True) + "\n"
    if output.exists() and output.read_text() == rendered:
        return False
    output.parent.mkdir(parents=True, exist_ok=True)
    mode = output.stat().st_mode & 0o777 if output.exists() else 0o644
    with tempfile.NamedTemporaryFile(mode="w", dir=output.parent, delete=False) as handle:
        temporary = Path(handle.name)
        try:
            handle.write(rendered)
            handle.close()
            temporary.chmod(mode)
            temporary.replace(output)
        finally:
            temporary.unlink(missing_ok=True)
    return True


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args(argv)
    try:
        overrides, skipped = context_overrides(fetch_models(resolve_key()))
        changed = write_overrides(args.output, overrides)
    except urllib.error.HTTPError as error:
        # Error bodies can echo credentials. Do not log them.
        print(f"error: Ark model lookup returned HTTP {error.code}", file=sys.stderr)
        return 1
    except (OSError, ValueError, subprocess.SubprocessError):
        # Avoid logging subprocess output, request headers, or untrusted payloads.
        print("error: could not refresh Ark contexts; check credentials, connectivity, and model metadata; existing overrides kept", file=sys.stderr)
        return 1
    status = "updated" if changed else "unchanged"
    print(f"{status}: {len(overrides)} context overrides in {args.output}")
    if skipped:
        print(f"skipped {skipped} chat model(s) without an advertised context window")
    print("apply with your normal home-manager/NixOS rebuild, then restart omp")
    return 0


if __name__ == "__main__":
    sys.exit(main())
