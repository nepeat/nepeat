CREATE TABLE factory_logins (
  thing_id TEXT COLLATE pg_c_utf8 PRIMARY KEY REFERENCES things(id),
  username TEXT COLLATE pg_c_utf8 NOT NULL DEFAULT '',
  password TEXT COLLATE pg_c_utf8 NOT NULL DEFAULT '',
  hostname TEXT COLLATE pg_c_utf8 NOT NULL DEFAULT '',
  revision TEXT NOT NULL,
  CHECK (username <> '' OR password <> '' OR hostname <> '')
);
