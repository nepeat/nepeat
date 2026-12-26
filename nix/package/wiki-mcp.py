"""Connect an agent that starts MCP servers as commands to the wiki.

The wiki answers every request on its own and never calls back, so this only has
to send each line on and print the answer. The token stays out of every
configuration file: it is read from Vault when the agent starts this.
"""

import json
import os
import subprocess
import sys
import urllib.error
import urllib.request

URL = os.environ.get("WIKI_MCP_URL", "https://wiki.tail285d8f.ts.net/_mcp")


def token(agent):
    if value := os.environ.get("WIKI_MCP_TOKEN"):
        return value
    result = subprocess.run(
        ["bao", "kv", "get", "-mount=secret", f"-field={agent}", "infra/wiki"],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        sys.exit(f"wiki-mcp: no token for {agent} from Vault (bao login?): {result.stderr.strip()}")
    return result.stdout.strip()


def failure(id, code, reason):
    return json.dumps(
        {"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": reason}}
    )


def send(line, headers):
    try:
        message = json.loads(line)
    except ValueError:
        return failure(None, -32700, "The message is not valid JSON.")
    request = urllib.request.Request(URL, data=line.encode(), headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            return response.read().decode()
    except urllib.error.HTTPError as error:
        body = error.read().decode()
        try:
            reason = json.loads(body)["error"]["message"]
        except (ValueError, KeyError, TypeError):
            reason = f"HTTP {error.code}"
    except OSError as error:
        reason = f"{URL} is not reachable: {error}"
    if not isinstance(message, dict) or "id" not in message:
        return ""
    return failure(message["id"], -32000, reason)


def main():
    if len(sys.argv) != 2:
        sys.exit("usage: wiki-mcp <agent>, such as claude-code")
    headers = {
        "Authorization": f"Bearer {token(sys.argv[1])}",
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
    }
    for line in sys.stdin:
        if line.strip() and (answer := send(line, headers)):
            print(answer.replace("\n", " "), flush=True)


main()
