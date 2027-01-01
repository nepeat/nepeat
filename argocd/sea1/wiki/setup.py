#!/usr/bin/env python3
"""Write the wiki's settings and create its agent accounts. See README.md."""

import argparse
import json
import os
import secrets
import subprocess
import urllib.error
import urllib.request
import uuid
from http.cookiejar import CookieJar

URL = os.environ.get("WIKI_URL", "https://wiki.tail285d8f.ts.net")
LOCAL_LOGIN = "5a528c4c-0a82-4ad2-96a5-2b23811e6588"
ISSUER = "https://auth.generalprogramming.org/application/o/wiki/"

# One account per kind of agent, so the history shows who wrote what.
AGENTS = {
    "antigravity": "Antigravity",
    "capy": "Capy",
    "claude-code": "Claude Code",
    "codex": "Codex",
    "dsh": "DSH",
    "hermes": "Hermes",
    "omp": "OMP",
    "opencode": "OpenCode",
}
TOKEN_SCOPES = ["pages:write", "comments:write", "mcp:write"]

# Not manage:pages and delete:pages: agents may not move or delete.
AGENT_ROLES = [
    "read:pages",
    "write:pages",
    "write:tags",
    "read:source",
    "read:history",
    "read:assets",
    "read:comments",
    "write:comments",
]


class Wiki:
    def __init__(self, email, password):
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(CookieJar())
        )
        self.site = self("GET", "sites/current")["id"]
        result = self(
            "PUT",
            f"sites/{self.site}/auth/login",
            {"strategyId": LOCAL_LOGIN, "username": email, "password": password},
        )
        if not result.get("authenticated"):
            raise SystemExit(f"{email}: the wiki asks for {result.get('nextAction')}")

    def __call__(self, method, path, body=None):
        request = urllib.request.Request(
            f"{URL}/_api/{path}",
            method=method,
            data=None if body is None else json.dumps(body).encode(),
            headers={"Content-Type": "application/json"} if body is not None else {},
        )
        try:
            with self.opener.open(request, timeout=180) as response:
                return json.loads(response.read() or "null")
        except urllib.error.HTTPError as error:
            raise SystemExit(f"{method} {path}: {error.code} {error.read().decode()}")


def vault(path):
    result = subprocess.run(
        ["bao", "kv", "get", "-format=json", path], capture_output=True, text=True
    )
    if result.returncode == 0:
        return json.loads(result.stdout)["data"]["data"]
    if "No value found" in result.stderr:
        return {}
    raise SystemExit(result.stderr)


def configure(wiki):
    site = f"sites/{wiki.site}"

    # Behind the Tailscale proxy, which also ends TLS.
    wiki(
        "PUT",
        "system/security",
        {"proxyTrust": {"mode": "HOPS", "hops": 1}, "trustForwardedHost": True},
    )
    wiki("PUT", "system/api", {"isEnabled": True})
    # The pod's port is reachable only for the Tailscale proxy and vmagent.
    wiki(
        "PUT",
        "system/metrics",
        {"isEnabled": True, "includeRuntime": True, "includeWiki": False},
    )
    wiki(
        "PUT",
        "system/mcp",
        {
            "isEnabled": True,
            "allowAnonymous": False,
            "tools": {"assets": False, "destructive": False},
        },
    )
    wiki("PUT", f"{site}/mcp", {"guidelinesPath": "agents"})

    oidc = vault("secret/app/wiki/oidc")
    login = {
        "displayName": "Authentik",
        "isEnabled": True,
        # Only accounts that already exist, matched by email address.
        "registration": False,
        "config": {
            "clientId": oidc["client_id"],
            "clientSecret": oidc["client_secret"],
            "issuer": ISSUER,
        },
    }
    known = [s for s in wiki("GET", "authentication/strategies") if s["module"] == "oidc"]
    if known:
        login_id = known[0]["id"]
        wiki("PUT", f"authentication/strategies/{login_id}", login)
    else:
        login_id = wiki("POST", "authentication/strategies", {"module": "oidc", **login})["id"]
    wiki("PUT", f"authentication/strategies/{LOCAL_LOGIN}", {"registration": False})

    wiki(
        "PUT",
        site,
        {
            "title": "Wiki",
            "description": "Shared by people and agents",
            "sitemap": False,
            "robots": {"index": False, "follow": False},
            "authStrategies": [
                {"id": login_id, "order": 0, "isVisible": True},
                {"id": LOCAL_LOGIN, "order": 1, "isVisible": True},
            ],
        },
    )

    storage = wiki("GET", f"{site}/storage")
    git = next(t for t in storage["targets"] if t["module"] == "git")
    wiki(
        "PUT",
        f"{site}/storage",
        {
            "localePrefix": False,
            "syncInterval": "5m",
            "targets": [
                {
                    "id": git["id"],
                    "isEnabled": True,
                    "config": {
                        **git["config"],
                        "authType": "ssh",
                        "repoUrl": "git@github.com:nepeat/wiki.git",
                        "branch": "main",
                        "syncMode": "sync",
                        "sshPrivateKeyMode": "inline",
                        "sshPrivateKeyContent": vault("secret/app/wiki/git")["ssh_private_key"],
                        "defaultName": "Wiki",
                        "defaultEmail": "wiki@wiki.tail285d8f.ts.net",
                    },
                }
            ],
        },
    )


def agents_group(wiki):
    groups = {g["name"]: g["id"] for g in wiki("GET", "groups")}
    group = groups.get("Agents") or wiki("POST", "groups", {"name": "Agents"})["id"]
    rules = wiki("GET", f"groups/{group}").get("rules") or []
    wiki(
        "PUT",
        f"groups/{group}",
        {
            "permissions": ["use:mcp"],
            "rules": [
                {
                    "id": rules[0]["id"] if rules else str(uuid.uuid4()),
                    "name": "Read, write and comment",
                    "roles": AGENT_ROLES,
                    "match": "START",
                    "mode": "ALLOW",
                    "path": "",
                    "tags": [],
                    "locales": [],
                    "sites": [],
                }
            ],
        },
    )
    return group


def issue_token(wiki, group, kind):
    """A token can only be made by its owner, so sign in as the agent once."""
    email = f"{kind}@wiki.tail285d8f.ts.net"
    password = secrets.token_urlsafe(32)
    users = {u["email"]: u["id"] for u in wiki("GET", "users?limit=100")["users"]}
    if email in users:
        wiki("PUT", f"users/{users[email]}/password", {"newPassword": password})
    else:
        wiki(
            "POST",
            "users",
            {"name": AGENTS[kind], "email": email, "password": password, "groups": [group]},
        )

    agent = Wiki(email, password)
    old = agent("GET", "users/profile/tokens")["tokens"]
    token = agent(
        "POST",
        "users/profile/tokens",
        {"name": kind, "expiration": "3y", "scopes": TOKEN_SCOPES},
    )["token"]
    # Read from stdin, so the token does not show up in the process list.
    command = "patch" if vault("secret/infra/wiki") else "put"
    subprocess.run(
        ["bao", "kv", command, "secret/infra/wiki", "-"],
        input=json.dumps({kind: token}),
        text=True,
        check=True,
        stdout=subprocess.DEVNULL,
    )
    for previous in old:
        agent("DELETE", f"users/profile/tokens/{previous['id']}")
    print(f"{kind}: new token in secret/infra/wiki")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rotate", choices=AGENTS, help="only replace this agent's token")
    args = parser.parse_args()

    admin = vault("secret/app/wiki")
    wiki = Wiki(admin["ADMIN_EMAIL"], admin["ADMIN_PASS"])
    if args.rotate:
        issue_token(wiki, agents_group(wiki), args.rotate)
        return
    configure(wiki)
    group = agents_group(wiki)
    tokens = vault("secret/infra/wiki")
    for kind in AGENTS:
        if kind not in tokens:
            issue_token(wiki, group, kind)


if __name__ == "__main__":
    main()
