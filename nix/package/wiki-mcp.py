"""DokuWiki stdio MCP bridge. OpenBao credentials never enter the wiki."""

import json
import re
import subprocess
import sys
import urllib.error
import urllib.request

URL = "https://wiki.tail285d8f.ts.net/agent"
TOOLS = {
    "list": ("List readable DokuWiki pages.", []),
    "read": ("Read source and version of any page.", ["id"]),
    "create": ("Create a new page. Start with {{tag>ai}} alone on line one.", ["id", "text"]),
    "edit": ("Replace an ai page. Keep {{tag>ai}} alone on line one.", ["id", "version", "text"]),
    "delete": ("Delete an ai page.", ["id", "version"]),
}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def call(agent, op, arguments):
    if op not in TOOLS or not isinstance(arguments, dict) or set(arguments) != set(TOOLS[op][1]):
        raise ValueError("Unknown tool or missing/unexpected arguments")
    token = subprocess.run(
        ["bao", "read", "-field=token", f"identity/oidc/token/wiki-{agent}"],
        capture_output=True, text=True, timeout=15,
    )
    if token.returncode or not token.stdout.strip():
        raise ValueError("Cannot obtain wiki credential; check bao login")
    request = urllib.request.Request(
        URL, data=json.dumps({"op": op, **arguments}).encode(),
        headers={"Authorization": "Bearer " + token.stdout.strip(), "Content-Type": "application/json"},
    )
    try:
        with urllib.request.build_opener(NoRedirect).open(request, timeout=60) as response:
            return response.read().decode()
    except urllib.error.HTTPError as exc:
        try:
            reason = json.load(exc)["error"]
        except (ValueError, TypeError, KeyError):
            reason = "request rejected"
        raise ValueError(f"HTTP {exc.code}: {reason}") from None


def answer(agent, request):
    method = request.get("method")
    params = request.get("params", {})
    if method == "initialize":
        return {
            "protocolVersion": params.get("protocolVersion", "2025-06-18"),
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "wiki", "version": "1.0.0"},
        }
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": [
            {
                "name": name, "description": description,
                "inputSchema": {
                    "type": "object", "additionalProperties": False, "required": keys,
                    "properties": {key: {"type": "string"} for key in keys},
                },
            }
            for name, (description, keys) in TOOLS.items()
        ]}
    if method == "tools/call":
        try:
            text = call(agent, params["name"], params.get("arguments", {}))
            failed = False
        except (OSError, subprocess.TimeoutExpired, ValueError) as exc:
            text, failed = str(exc), True
        return {"content": [{"type": "text", "text": text}], "isError": failed}
    raise LookupError


def main():
    if len(sys.argv) != 2 or not re.fullmatch("[a-z0-9-]+", sys.argv[1]):
        sys.exit("usage: wiki-mcp <agent>, such as claude-code")
    for line in sys.stdin:
        response = {"jsonrpc": "2.0", "id": None}
        try:
            request = json.loads(line)
            if "id" not in request:
                continue
            response["id"] = request["id"]
            response["result"] = answer(sys.argv[1], request)
        except (ValueError, TypeError, AttributeError, KeyError):
            response["error"] = {"code": -32600, "message": "Invalid request"}
        except LookupError:
            response["error"] = {"code": -32601, "message": "Unknown method"}
        print(json.dumps(response), flush=True)


if __name__ == "__main__":
    main()
