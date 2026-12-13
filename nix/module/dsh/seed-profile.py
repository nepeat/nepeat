"""Seed a DeepSeek Harness profile's user patch layer (cordis.patch.yml).

Adds the OpenCode Go provider route and, only when the profile has no default
model of its own yet, makes DeepSeek V4 Pro on it the default. Everything else
in the file, comments and `!!js` tags included, is left as it is: dsh's own
Settings pages write this file too.

Routes in the optional <managed routes JSON> are owned by Nix: each launch
writes them over whatever the file holds under the same key, and a route given
as null is removed.

usage: dsh-seed-profile <cordis.patch.yml> <provider> <apiKeyEnv> <model> [managed routes JSON]
"""

import json
import sys
import tempfile
from pathlib import Path

from ruamel.yaml import YAML
from ruamel.yaml.comments import CommentedMap, CommentedSeq

path, provider, key_env, model = Path(sys.argv[1]), *sys.argv[2:5]
managed = json.loads(Path(sys.argv[5]).read_text()) if len(sys.argv) > 5 else {}

yaml = YAML()
yaml.preserve_quotes = True
doc = yaml.load(path.read_text()) if path.exists() else None
if doc is None:
    doc = CommentedSeq()
if not isinstance(doc, list):
    sys.exit(f"dsh-seed-profile: {path} is not a patch list; leaving it alone")


def entry(entry_id):
    for item in doc:
        if isinstance(item, dict) and item.get("id") == entry_id:
            return item, False
    item = CommentedMap(id=entry_id)
    doc.append(item)
    return item, True


changed = False

pi_ai, _ = entry("llm-pi-ai")
config = pi_ai.setdefault("config", CommentedMap())
providers = config.setdefault("providers", CommentedMap())
if provider not in providers:
    # A catalog route: the installed catalog supplies endpoint, protocol and
    # models; only the credential reference is ours.
    providers[provider] = CommentedMap(apiKeyEnv=key_env)
    changed = True

for name, route in managed.items():
    if route is None:
        if name in providers:
            del providers[name]
            changed = True
    elif providers.get(name) != route:
        providers[name] = route
        changed = True

default_model, created = entry("agent-default-model")
if created:
    default_model["config"] = CommentedMap(provider=provider, model=model)
    changed = True

if changed:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as tmp:
        yaml.dump(doc, tmp)
    Path(tmp.name).chmod(path.stat().st_mode & 0o777 if path.exists() else 0o600)
    Path(tmp.name).replace(path)
    print(f"dsh-seed-profile: added {provider} to {path}", file=sys.stderr)
