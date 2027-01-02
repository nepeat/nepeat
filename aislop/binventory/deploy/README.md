# Running inventory on your own server

This folder runs one copy of inventory for one group, such as a hackerspace: the app, its data,
HTTPS and a daily backup. It needs no other service than your sign-in provider.

It keeps its data in SQLite. That is one file, which makes backup, restore and going back simple. With
5,000 things a search takes about 0.1 seconds, and it grows with the number of things. 50 members are no
problem. PostgreSQL searches about twice as fast and is meant for several separate inventories on one
server, but it needs a backup of its own, which is not in this folder. There is no tool that moves the
data from one to the other.

## What you need

- A server with a 64-bit Intel or AMD processor, 2 GB of memory and Docker 27 or newer with Compose.
  The image does not run on a Raspberry Pi.
- A name such as `inventory.example.org` that points to the server, and ports 80 and 443 open from the
  internet. Caddy gets the certificate by itself. Phones need HTTPS for the camera.
- A sign-in provider: your own Authentik, or any other with OpenID Connect.
- A place for backups that is not the disk of the server.

## Set it up

```sh
mkdir inventory && cd inventory
curl -L https://github.com/nepeat/nepeat/archive/refs/heads/master.tar.gz |
  tar -xz --strip-components=4 nepeat-master/aislop/binventory/deploy
cp .env.example .env && chmod 600 .env
sudo install -d -o 1000 -g 1000 -m 700 backup
```

The app runs as user 1000, so the folder for backups has to belong to that user, also when you choose
another one with `BACKUP_DIR`. Set up the sign-in as below, fill in `.env`, and start it:

```sh
docker compose up -d
docker compose ps
```

After a minute, `app` and `backup` should be `healthy`. If not, `docker compose logs` says why.

### Sign-in with Authentik

Tested with Authentik 2026.11.1 as the only provider.

1. **Directory → Groups**: create `inventory-members` and add the people who may use it.
2. **Applications → Applications → New Application**: name `Inventory`, slug `inventory`.
3. Choose **OAuth2/OpenID Provider**, then:
   - Authorization flow: `default-provider-authorization-implicit-consent`
   - Client type: **Confidential**
   - Grant types: **Authorization Code** and **Refresh Token**
   - Redirect URI: **Strict**, `https://inventory.example.org/auth/callback`
   - Signing key: `authentik Self-signed Certificate`. It must not be empty.
   - Scopes: `openid`, `email`, `profile` and `offline_access`
4. **Configure Bindings**: bind the group `inventory-members`.
5. Copy the client ID and secret to `.env`. The issuer is
   `https://auth.example.org/application/o/inventory/`, with the slash at the end.
6. `OIDC_GROUP=inventory-members` in `.env` is the same group again. Authentik looks at the binding only when somebody
   signs in; with this, inventory also notices when somebody leaves the group.

Authentik calls every email address unverified, and inventory accepts only verified ones for the first
owner and for invites. `OIDC_TRUST_EMAILS=1` in `.env` changes that. Set it only if people cannot change
their own address in Authentik: **System → Settings → Allow users to change email** must be off.

**Other providers.** `OIDC_EVERYBODY_JOINS` lets in everybody who has an account there, so leave it empty unless only your
people do. With Google it does not start. Create a web client with the same redirect URI, and put its issuer, ID and secret in
`.env`. Remove `OIDC_TRUST_EMAILS` if the provider verifies addresses itself. For Google the issuer is
`https://accounts.google.com`. These are not tested with this folder.

## The first owner, and everybody else

Inventory is closed from the start. Only the address in `FIRST_USER_EMAILS` can sign in, and that person
becomes the owner. Do this first sign-in yourself, right after the start. After it the two settings have no
effect any more. If the address was wrong, allow another one for the same person:

```sh
docker compose exec app node dist/server/users.js approve Ada ada@example.org
```

Then open **Account → People and settings** and change the name from `Home` to yours, and the country.

Everybody else who is in the group just signs in and becomes a member. `OIDC_WRITER_GROUP` names a group whose people join
as writers instead. An owner can change that later for each person under **People and settings**:

| | Member | Writer | Owner |
| --- | --- | --- | --- |
| Look at and search everything | yes | yes | yes |
| Move things, count, take stock and put it back | yes | yes | yes |
| Lend things and bring them back | yes | yes | yes |
| Print the label of something that exists | yes | yes | yes |
| Undo | their own | everybody's | everybody's |
| Create, edit, split, merge, sell, throw away or delete | no | yes | yes |
| Types, orders, photos, receipts, tags, scripts | no | yes | yes |
| See factory logins, pairing codes, receipts and the addresses on orders | no | yes | yes |
| Invite and remove people, set roles, set up printers and sign-in | no | no | yes |

Members do see orders with their sellers and prices. Have two owners, so that one can stand in for the other.

To let people in only with an invite, set `OIDC_EVERYBODY_JOINS=` to nothing: **Account → Create invite**. Each link works
for one person and seven days, and makes them a member or a writer. The group is then no longer checked.

**When somebody leaves,** take them out of the group or disable them in Authentik. Within about 15 minutes they are signed out
of inventory, and their assistants are disconnected. They stay in the list of people until you remove them. Whom you remove
only in inventory does not come back by signing in again; they are listed under **Removed**, where you can let them in again.

**When Authentik is down,** nobody can sign in, and who is signed in stays so for 24 hours after its last answer. After
that they wait until it is back. Nothing is lost.

## Backup

Every day the container `backup` copies the database and new photos to `BACKUP_DIR` and checks the copy.
`docker compose ps` shows `unhealthy` if the last good backup is older than 26 hours. Copies of the database
are deleted after `BACKUP_DAYS`, photos never. Copy the folder to another place too, and keep `.env` with your
other passwords: it is not in the backup.

To make one now:

```sh
docker compose exec backup sh /backup.sh now
```

To restore, here or on a new server, **before** the first `docker compose up`:

```sh
docker compose stop app backup
docker compose run --rm backup restore            # lists the backups
docker compose run --rm backup restore 2026-01-31T04-00-00-000Z.db
docker compose up -d
```

What was added after that backup is gone. The database from before the restore stays in the volume, in a
folder `before-restore-…`. Try this once before you need it.

## Update

Every change to inventory makes a new image, and there are no release notes. The
[list of images](https://github.com/nepeat/nepeat/pkgs/container/nepeat%2Fbinventory) also has one for
each night, such as `nightly-20270101`. Update every month or two, and not on the evening of an event:

1. Make a backup as above, and note its name and the present `INVENTORY_IMAGE`.
2. Put the new image in `.env`, such as `ghcr.io/nepeat/nepeat/binventory:nightly-20270101`.
3. `docker compose pull && docker compose up -d`. It is away for some seconds.

**Way back:** put the old image back in `.env`. An update can change the database, and then the older
version does not start. So stop it, restore the backup from step 1 and start it, as above.

## Good to know

- **Labels** need a Zebra printer, or a 2 inch tape printer that understands TSPL2. Others do not work,
  and there is no sheet to print on paper. Until one is connected, the printer is shown as offline.
- **Claude** is off without `ANTHROPIC_API_KEY`. Photos of labels are then only searched for barcodes and dates.
- **Look up** sends the words or the barcode of a product to public catalogs, with `CONTACT_EMAIL`.
- **Another proxy** instead of Caddy: remove the service `proxy`, send the traffic to port 8080 of `app`, allow
  WebSockets, and replace the header `X-Real-IP` with the address of the visitor. Nothing else may reach that port.
- `icon.svg` and `apple-touch-icon.png` are the app's icon. Put your own there if you like.
- **Licenses**: if you pass the image on, they are in it. `docker compose exec app ls licenses` shows `LICENSE` for the app,
  `THIRD-PARTY.md` for the libraries and fonts, and `SYSTEM-PACKAGES.txt` for Alpine Linux. The models that read dates are
  described in `/opt/ocr/NOTICE`.
- All settings are in the [README of the app](../README.md#settings).
