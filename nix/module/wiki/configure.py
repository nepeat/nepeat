"""Add the wiki to the agents whose configuration files have to stay writable.

usage: configure.py <path of wiki-mcp>
"""

import json
import sys
import tempfile
from pathlib import Path

import tomlkit

COMMAND = sys.argv[1]
HOME = Path.home()


def save(path, old, new):
    if new == old:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as file:
        file.write(new)
    if path.exists():
        Path(file.name).chmod(path.stat().st_mode & 0o777)
    Path(file.name).replace(path)


def json_file(path, sections, server):
    old = path.read_text() if path.exists() else ""
    try:
        config = json.loads(old or "{}")
    except ValueError:
        print(f"wiki: {path} has comments or is not JSON, so add the server there by hand", file=sys.stderr)
        return
    servers = config
    for section in sections:
        servers = servers.setdefault(section, {})
    if servers.get("wiki") == server:
        return
    servers["wiki"] = server
    save(path, old, json.dumps(config, indent=2, ensure_ascii=False) + "\n")


def toml_file(path, server):
    old = path.read_text() if path.exists() else ""
    config = tomlkit.parse(old)
    servers = config.setdefault("mcp_servers", tomlkit.table(is_super_table=True))
    if servers.get("wiki") == server:
        return
    servers["wiki"] = server
    save(path, old, tomlkit.dumps(config))


json_file(
    HOME / ".claude.json",
    ["mcpServers"],
    {"type": "stdio", "command": COMMAND, "args": ["claude-code"]},
)
json_file(
    HOME / ".omp/agent/mcp.json",
    ["mcpServers"],
    {"type": "stdio", "command": COMMAND, "args": ["omp"]},
)
opencode = HOME / ".config/opencode"
json_file(
    opencode / ("opencode.json" if (opencode / "opencode.json").exists() else "opencode.jsonc"),
    ["mcp", "servers"],
    {"type": "local", "command": [COMMAND, "opencode"]},
)
toml_file(HOME / ".codex/config.toml", {"command": COMMAND, "args": ["codex"]})
