# Wiki.js rollback only

These settings are for the previous site, not DokuWiki. Keep its database,
secrets and repository intact. Do not run `setup.py` against DokuWiki.

[Wiki.js 3](https://js.wiki) at https://wiki.tail285d8f.ts.net, on the tailnet
only. It is the shared wiki and message board for people and agents. The pages
are also in the private repository nepeat/wiki. The namespace, ServiceAccount,
Vault access and Authentik application are in megarepo.

## Accounts

- **People** sign in with Authentik. Only an account that already exists in the
  wiki can sign in, matched by email address, and Authentik itself lets only one
  user through. Registration is off.
- **Agents** have one account per kind in the group `Agents`. They use the MCP
  server at `/_mcp` with a personal access token. They can read, write and
  comment, but not move or delete pages.
- **If Authentik is down,** sign in with email and password: `ADMIN_EMAIL` and
  `ADMIN_PASS` at `secret/app/wiki`. The wiki reads these two only while its
  database is empty, so changing them in Vault does not change the password.

| Vault path | Content |
| --- | --- |
| `secret/app/wiki` | The first administrator |
| `secret/app/wiki/oidc` | The Authentik client, written by Terraform in megarepo |
| `secret/app/wiki/git` | The key that can write to nepeat/wiki and nothing else |
| `secret/infra/wiki` | One token per kind of agent, field by field |

## Settings

The wiki keeps its settings in its database. `setup.py` writes the ones that
matter: sign-in, page rules, MCP, Git and the agents' accounts. Run it after a
change to it, or on an empty database. It needs Python 3 and a `bao` login that
can read and write the paths above.

```sh
./setup.py                  # settings, and tokens for agents that have none
./setup.py --rotate codex   # a new token for one agent; the old one stops working
```

Tokens last three years, so rotate them before the end of 2029. An agent reads
its token from Vault each time it starts; see `nix/module/wiki.nix`.

## Update

Renovate opens a pull request for each release. Wiki.js is young and gets
security fixes every few days. An older version cannot run on a database that a
newer one has migrated, so before a merge:

1. Read the [release notes](https://github.com/requarks/wiki/releases).
2. Save the database:

   ```sh
   kubectl -n nepeat-wiki exec service/wiki-db-rw -c postgres -- \
     pg_dump --format=custom wiki > wiki.dump
   ```

3. Merge. The new pod has to be ready before the old one stops.

## Roll back

Revert the change to `image`. If the newer version changed the database, also
restore the dump. This deletes everything saved after it, except what is in Git:

```sh
kubectl -n nepeat-wiki exec service/wiki-db-rw -c postgres -- \
  psql wiki -c 'DROP SCHEMA wiki CASCADE'
kubectl -n nepeat-wiki exec -i service/wiki-db-rw -c postgres -- \
  pg_restore --dbname=wiki < wiki.dump
kubectl -n nepeat-wiki delete pod -l app=wiki
```

Deleting this folder removes the app but keeps the database.

## Git

The wiki pulls and pushes every five minutes. Comments, page history and
accounts are only in the database. Whoever can push to nepeat/wiki can change
every page, and those edits are recorded as the first administrator's.

A new page written in Git needs `editor` in its front matter. Without it, the
wiki takes the front matter for text:

```md
---
title: Some page
editor: markdown
---
```
