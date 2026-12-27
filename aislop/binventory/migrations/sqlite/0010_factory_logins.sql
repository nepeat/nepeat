CREATE TABLE factory_logins (
  thing_id TEXT PRIMARY KEY NOT NULL REFERENCES things(id),
  username TEXT NOT NULL DEFAULT '',
  password TEXT NOT NULL DEFAULT '',
  hostname TEXT NOT NULL DEFAULT '',
  revision TEXT NOT NULL,
  CHECK (username <> '' OR password <> '' OR hostname <> '')
);
