CREATE TABLE users (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       TEXT COLLATE pg_c_utf8 NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX idx_users_name ON users(lower(name));

CREATE TABLE logins (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      BIGINT NOT NULL REFERENCES users(id),
  issuer       TEXT NOT NULL,
  subject      TEXT NOT NULL,
  email        TEXT NOT NULL,
  created_at   BIGINT NOT NULL,
  last_used_at BIGINT NOT NULL,
  UNIQUE (issuer, subject)
);
CREATE INDEX idx_logins_user ON logins(user_id);

CREATE TABLE approvals (
  issuer     TEXT NOT NULL,
  email      TEXT COLLATE pg_c_utf8 NOT NULL,
  user_id    BIGINT NOT NULL REFERENCES users(id),
  created_at BIGINT NOT NULL,
  PRIMARY KEY (issuer, email)
);

CREATE TABLE sessions (
  token_hash   TEXT PRIMARY KEY,
  login_id     BIGINT NOT NULL REFERENCES logins(id) ON DELETE CASCADE,
  signed_in_at BIGINT NOT NULL,
  expires_at   BIGINT NOT NULL
);

CREATE TABLE things (
  code             TEXT COLLATE pg_c_utf8 PRIMARY KEY,
  type             TEXT NOT NULL CHECK (type IN ('location', 'bin', 'asset', 'consumable')),
  name             TEXT COLLATE pg_c_utf8 NOT NULL,
  description      TEXT COLLATE pg_c_utf8 NOT NULL DEFAULT '',
  parent           TEXT COLLATE pg_c_utf8 REFERENCES things(code),
  portable         INTEGER NOT NULL CHECK (portable IN (0, 1)),
  elevation        TEXT COLLATE pg_c_utf8 NOT NULL DEFAULT '',
  state            TEXT NOT NULL DEFAULT 'stored'
                   CHECK (state IN ('stored', 'in_use', 'for_sale', 'sold', 'given_away', 'thrown_out')),
  misses           INTEGER NOT NULL DEFAULT 0,
  last_seen_at     BIGINT NOT NULL,
  last_counted_at  BIGINT,
  serial_number    TEXT COLLATE pg_c_utf8 NOT NULL DEFAULT '',
  asset_tag        TEXT COLLATE pg_c_utf8 NOT NULL DEFAULT '',
  barcode          TEXT COLLATE pg_c_utf8 NOT NULL DEFAULT '',
  purchase_date    TEXT,
  price_cents      BIGINT,
  seller           TEXT COLLATE pg_c_utf8 NOT NULL DEFAULT '',
  quantity         BIGINT CHECK (quantity >= 0),
  level            TEXT CHECK (level IN ('plenty', 'low', 'out')),
  sold_price_cents BIGINT,
  disposed_on      TEXT,
  created_at       BIGINT NOT NULL,
  removed_at       BIGINT,
  CHECK (parent IS NULL OR parent <> code),
  CHECK (type IN ('location', 'bin') OR portable = 1),
  CHECK (type IN ('asset', 'consumable') OR state = 'stored'),
  CHECK (CASE type WHEN 'consumable' THEN (quantity IS NULL) <> (level IS NULL)
                   ELSE quantity IS NULL AND level IS NULL END)
);
CREATE INDEX idx_things_parent ON things(parent);
CREATE UNIQUE INDEX idx_things_asset_tag ON things(lower(asset_tag))
  WHERE asset_tag <> '' AND removed_at IS NULL;

CREATE TABLE files (
  id           TEXT COLLATE pg_c_utf8 PRIMARY KEY,
  thing        TEXT COLLATE pg_c_utf8 NOT NULL REFERENCES things(code),
  kind         TEXT NOT NULL CHECK (kind IN ('photo', 'receipt')),
  name         TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size         BIGINT NOT NULL,
  created_at   BIGINT NOT NULL
);
CREATE INDEX idx_files_thing ON files(thing);

CREATE TABLE events (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at         BIGINT NOT NULL,
  actor      BIGINT NOT NULL REFERENCES users(id),
  type       TEXT NOT NULL,
  thing      TEXT COLLATE pg_c_utf8 NOT NULL REFERENCES things(code),
  from_place TEXT COLLATE pg_c_utf8 REFERENCES things(code),
  to_place   TEXT COLLATE pg_c_utf8 REFERENCES things(code),
  detail     TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_events_thing ON events(thing);
CREATE INDEX idx_events_from ON events(from_place);
CREATE INDEX idx_events_to ON events(to_place);
