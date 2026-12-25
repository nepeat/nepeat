CREATE TABLE users (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at INTEGER NOT NULL
);

CREATE TABLE logins (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  issuer       TEXT NOT NULL,
  subject      TEXT NOT NULL,
  email        TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  UNIQUE (issuer, subject)
);
CREATE INDEX idx_logins_user ON logins(user_id);

CREATE TABLE approvals (
  issuer     TEXT NOT NULL,
  email      TEXT NOT NULL,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (issuer, email)
);

CREATE TABLE sessions (
  token_hash   TEXT PRIMARY KEY NOT NULL,
  login_id     INTEGER NOT NULL REFERENCES logins(id) ON DELETE CASCADE,
  signed_in_at INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL
);

CREATE TABLE things (
  code             TEXT PRIMARY KEY NOT NULL,
  type             TEXT NOT NULL CHECK (type IN ('location', 'bin', 'asset', 'consumable')),
  name             TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  parent           TEXT REFERENCES things(code),
  portable         INTEGER NOT NULL CHECK (portable IN (0, 1)),
  elevation        TEXT NOT NULL DEFAULT '',
  state            TEXT NOT NULL DEFAULT 'stored'
                   CHECK (state IN ('stored', 'in_use', 'for_sale', 'sold', 'given_away', 'thrown_out')),
  misses           INTEGER NOT NULL DEFAULT 0,
  last_seen_at     INTEGER NOT NULL,
  last_counted_at  INTEGER,
  serial_number    TEXT NOT NULL DEFAULT '',
  asset_tag        TEXT NOT NULL DEFAULT '',
  barcode          TEXT NOT NULL DEFAULT '',
  purchase_date    TEXT,
  price_cents      INTEGER,
  seller           TEXT NOT NULL DEFAULT '',
  quantity         INTEGER CHECK (quantity >= 0),
  level            TEXT CHECK (level IN ('plenty', 'low', 'out')),
  sold_price_cents INTEGER,
  disposed_on      TEXT,
  created_at       INTEGER NOT NULL,
  removed_at       INTEGER,
  CHECK (parent IS NULL OR parent <> code),
  CHECK (type IN ('location', 'bin') OR portable = 1),
  CHECK (type IN ('asset', 'consumable') OR state = 'stored'),
  CHECK (CASE type WHEN 'consumable' THEN (quantity IS NULL) <> (level IS NULL)
                   ELSE quantity IS NULL AND level IS NULL END)
);
CREATE INDEX idx_things_parent ON things(parent);
CREATE UNIQUE INDEX idx_things_asset_tag ON things(asset_tag COLLATE NOCASE)
  WHERE asset_tag <> '' AND removed_at IS NULL;

CREATE TABLE files (
  id           TEXT PRIMARY KEY NOT NULL,
  thing        TEXT NOT NULL REFERENCES things(code),
  kind         TEXT NOT NULL CHECK (kind IN ('photo', 'receipt')),
  name         TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size         INTEGER NOT NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_files_thing ON files(thing);

CREATE TABLE events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         INTEGER NOT NULL,
  actor      INTEGER NOT NULL REFERENCES users(id),
  type       TEXT NOT NULL,
  thing      TEXT NOT NULL REFERENCES things(code),
  from_place TEXT REFERENCES things(code),
  to_place   TEXT REFERENCES things(code),
  detail     TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_events_thing ON events(thing);
CREATE INDEX idx_events_from ON events(from_place);
CREATE INDEX idx_events_to ON events(to_place);

CREATE TABLE backups (
  at INTEGER NOT NULL
);
