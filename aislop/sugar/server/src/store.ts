import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type SensorState = 'active' | 'ended';
export type ReadingKind = 'realtime' | 'historic' | 'clinical';
export type UserRole = 'admin' | 'member';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  accountId: string | null;
  issuer: string | null;
  subject: string | null;
  bootstrap: boolean;
  createdAt: number;
  lastSeenAt: number | null;
}

/** A device credential issued by a completed device sign-in (stored hashed in `api_tokens`). */
export interface DeviceToken {
  id: string;
  userId: string;
  name: string;
  deviceName: string | null;
  client: string | null;
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number;
  revokedAt: number | null;
}

export interface Session {
  id: string;
  userId: string;
  csrf: string;
  createdAt: number;
  expiresAt: number;
  lastSeenAt: number | null;
}

export interface DataDocument {
  namespace: string;
  key: string;
  value: unknown;
  version: number;
  updatedAt: number;
}

export interface AllowedEmail {
  email: string;
  role: UserRole;
  createdAt: number;
}

export type DeviceSigninStatus = 'started' | 'pending' | 'approved' | 'denied' | 'consumed';

/** One device sign-in from /auth/device/start through the browser confirmation to the issued device credential. */
export interface DeviceSignin {
  id: string;
  deviceCodeHash: string;
  deviceName: string | null;
  client: string | null;
  ipHash: string;
  userId: string | null;
  status: DeviceSigninStatus;
  createdAt: number;
  expiresAt: number;
  decidedAt: number | null;
}

export interface NewDeviceSignin {
  id: string;
  deviceCodeHash: string;
  deviceName: string | null;
  client: string | null;
  ipHash: string;
  userId?: string | null;
  status?: 'started' | 'pending';
  createdAt: number;
  expiresAt: number;
}

export interface Sensor {
  serial: string;
  accountId: string;
  receiverId: number;
  kAuth: string;
  blePin: string;
  activationTime: number;
  wearDurationDays: number;
  warmupMinutes: number;
  label: string | null;
  state: SensorState;
  lastReadingAt: number | null;
}

export interface Lease {
  sensorSerial: string;
  deviceId: string;
  deviceName: string | null;
  grantedAt: number;
  expiresAt: number;
}

export interface Reading {
  sensorSerial: string;
  valueMgdl: number;
  measuredAt: number;
  kind: ReadingKind;
  lifeCount: number;
  quality: number | null;
}

/** A reading together with the user that owns its sensor, as exported to the metrics store. */
export interface ExportedReading extends Reading {
  userId: string;
}

export interface NewSensor {
  serial: string;
  accountId: string;
  receiverId: number;
  kAuth: string;
  blePin: string;
  activationTime: number;
  label: string | null;
}

export interface SensorPatch {
  label?: string | null;
  state?: SensorState;
  kAuth?: string;
  blePin?: string;
}

export interface ReadingsQuery {
  sensor?: string;
  from?: number;
  to?: number;
  limit: number;
}

export interface SummaryQuery {
  sensor: string;
  from: number;
  kind?: ReadingKind;
}

export interface Summary {
  min: number | null;
  max: number | null;
  avg: number | null;
  count: number;
  firstAt: number | null;
  lastAt: number | null;
  readings: Reading[];
}

export interface NewUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  issuer: string | null;
  subject: string | null;
}

export type PutDataResult =
  | { status: 'ok'; doc: DataDocument }
  | { status: 'conflict'; current: DataDocument | null }
  | { status: 'too_large' }
  | { status: 'quota' };

export interface UserMetrics {
  userId: string;
  activeSensors: number;
  endedSensors: number;
  readings: number;
  pendingExport: number;
  dataKeys: number;
}

export interface MetricsSnapshot {
  users: number;
  activeDeviceTokens: number;
  activeSessions: number;
  perUser: UserMetrics[];
}

export const BOOTSTRAP_USER_ID = 'household';
export const MAX_DATA_VALUE_BYTES = 64 * 1024;
export const MAX_DATA_KEYS_PER_USER = 2000;
export const MAX_DATA_TOTAL_BYTES = 16 * 1024 * 1024;

/**
 * What the HTTP app and the metrics exporter need from storage. `Store` is the SQLite
 * implementation; a different backend (PostgreSQL, a time-series store) implements this
 * interface instead. Every user-scoped method takes the owning user's id.
 */
export interface SugarStorage {
  close(): void;

  ensureBootstrapUser(now: number): User;
  getUser(id: string): User | null;
  getUserByOidc(issuer: string, subject: string): User | null;
  listUsers(): User[];
  countOidcUsers(): number;
  createUser(input: NewUser, now: number): User | null;
  claimBootstrapUser(issuer: string, subject: string, email: string, name: string, now: number): User | null;
  touchUser(id: string, now: number): void;
  setUserAccountId(id: string, accountId: string | null): User | null;

  createDeviceToken(input: {
    id: string;
    userId: string;
    name: string;
    deviceName: string | null;
    client: string | null;
    hash: string;
    createdAt: number;
    expiresAt: number;
  }): DeviceToken | null;
  findDeviceTokenByHash(hash: string, now: number): { token: DeviceToken; user: User } | null;
  listDevices(userId: string, now: number): DeviceToken[];
  countActiveDeviceTokens(userId: string, now: number): number;
  revokeDeviceToken(userId: string, tokenId: string, now: number): boolean;
  touchDeviceToken(id: string, now: number): void;

  createSession(input: { id: string; userId: string; csrf: string; createdAt: number; expiresAt: number }): Session;
  getSession(id: string, now: number): { session: Session; user: User } | null;
  deleteSession(id: string): void;
  deleteSessionsForUser(userId: string): number;

  listAllowedEmails(): AllowedEmail[];
  getAllowedEmail(email: string): AllowedEmail | null;
  addAllowedEmail(email: string, role: UserRole, now: number): AllowedEmail | null;
  removeAllowedEmail(email: string): boolean;

  createDeviceSignin(input: NewDeviceSignin): DeviceSignin | null;
  getDeviceSignin(id: string): DeviceSignin | null;
  getDeviceSigninByCodeHash(hash: string): DeviceSignin | null;
  countDeviceSigninsByIp(ipHash: string, since: number): number;
  countActiveDeviceSigninsByIp(ipHash: string, now: number): number;
  countPendingDeviceSigninsForUser(userId: string, now: number): number;
  startDeviceSigninConfirmation(id: string, userId: string, deviceName: string | null, expiresAt: number, now: number): DeviceSignin | null;
  decideDeviceSignin(id: string, decision: 'approved' | 'denied', now: number): DeviceSignin | null;
  consumeDeviceSignin(id: string, now: number): boolean;
  deleteExpiredDeviceSignins(now: number): number;

  listSensors(userId: string): Sensor[];
  getSensor(userId: string, serial: string): Sensor | null;
  createSensor(userId: string, input: NewSensor): Sensor | null;
  patchSensor(userId: string, serial: string, patch: SensorPatch): Sensor | null;
  endSensor(userId: string, serial: string): boolean;

  getLease(serial: string, now: number): Lease | null;
  acquireLease(serial: string, deviceId: string, deviceName: string | null, ttlSeconds: number, now: number): Lease;
  releaseLease(serial: string, deviceId: string): void;

  ingest(userId: string, readings: Reading[], now: number): Reading[];
  pendingExport(limit: number): ExportedReading[];
  markExported(readings: Reading[]): void;
  queryReadings(userId: string, query: ReadingsQuery): Reading[];
  latestMeasuredAt(userId: string, sensorSerial: string): number | null;
  latestRealtime(userId: string, sensorSerial: string): Reading | null;
  summary(userId: string, query: SummaryQuery): Summary;

  getData(userId: string, namespace: string, key: string): DataDocument | null;
  putData(userId: string, namespace: string, key: string, json: string, now: number, ifVersion?: number): PutDataResult;
  deleteData(userId: string, namespace: string, key: string): boolean;
  listData(userId: string, namespace?: string, since?: number): DataDocument[];

  metricsSnapshot(now: number): MetricsSnapshot;
}

const DEVICE_SIGNIN_TOKEN_PREFIX = 'Device sign-in: ';

const MIGRATIONS: Array<string | ((db: DatabaseSync) => void)> = [
  `
  CREATE TABLE sensors (
    serial TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    receiver_id INTEGER NOT NULL,
    k_auth TEXT NOT NULL,
    ble_pin TEXT NOT NULL,
    activation_time INTEGER NOT NULL,
    wear_duration_days INTEGER NOT NULL DEFAULT 14,
    warmup_minutes INTEGER NOT NULL DEFAULT 60,
    label TEXT,
    state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'ended')),
    last_reading_at INTEGER
  );

  CREATE TABLE leases (
    sensor_serial TEXT PRIMARY KEY REFERENCES sensors(serial),
    device_id TEXT NOT NULL,
    device_name TEXT,
    granted_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE readings (
    sensor_serial TEXT NOT NULL REFERENCES sensors(serial),
    life_count INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('realtime', 'historic', 'clinical')),
    value_mgdl REAL NOT NULL,
    measured_at INTEGER NOT NULL,
    quality INTEGER,
    received_at INTEGER NOT NULL,
    exported INTEGER NOT NULL DEFAULT 0 CHECK (exported IN (0, 1)),
    PRIMARY KEY (sensor_serial, life_count, kind)
  );
  CREATE INDEX readings_by_time ON readings (sensor_serial, measured_at);
  CREATE INDEX readings_pending_export ON readings (exported) WHERE exported = 0;
  `,
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
    issuer TEXT,
    subject TEXT,
    bootstrap INTEGER NOT NULL DEFAULT 0 CHECK (bootstrap IN (0, 1)),
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER
  );
  CREATE UNIQUE INDEX users_by_oidc ON users (issuer, subject) WHERE issuer IS NOT NULL AND subject IS NOT NULL;
  CREATE UNIQUE INDEX users_by_email ON users (lower(email)) WHERE email <> '';

  -- The household account that the legacy SUGAR_TOKEN belongs to. Existing sensors and
  -- readings keep working under it after the upgrade.
  INSERT INTO users (id, email, name, role, bootstrap, created_at)
  VALUES ('${BOOTSTRAP_USER_ID}', '', 'Household', 'admin', 1, CAST(strftime('%s', 'now') AS INTEGER));

  ALTER TABLE sensors ADD COLUMN user_id TEXT REFERENCES users(id);
  UPDATE sensors SET user_id = '${BOOTSTRAP_USER_ID}' WHERE user_id IS NULL;
  CREATE INDEX sensors_by_user ON sensors (user_id, activation_time, serial);

  ALTER TABLE readings ADD COLUMN user_id TEXT REFERENCES users(id);
  UPDATE readings SET user_id = (SELECT user_id FROM sensors WHERE sensors.serial = readings.sensor_serial) WHERE user_id IS NULL;
  CREATE INDEX readings_by_user_time ON readings (user_id, measured_at);
  UPDATE sensors SET last_reading_at = (SELECT MAX(measured_at) FROM readings WHERE readings.sensor_serial = sensors.serial)
  WHERE last_reading_at IS NULL;

  -- Device credentials issued by /auth/device/token after browser confirmation (table name kept).
  CREATE TABLE api_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    expires_at INTEGER,
    revoked_at INTEGER
  );
  CREATE INDEX api_tokens_by_user ON api_tokens (user_id, created_at);

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    csrf TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    last_seen_at INTEGER
  );

  CREATE TABLE allowed_emails (
    email TEXT PRIMARY KEY,
    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
    created_at INTEGER NOT NULL
  );

  CREATE TABLE user_data (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    namespace TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    version INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, namespace, key)
  );
  CREATE INDEX user_data_by_update ON user_data (user_id, updated_at);
  `,
  `
  CREATE TABLE device_signins (
    id TEXT PRIMARY KEY,
    device_code_hash TEXT NOT NULL UNIQUE,
    device_name TEXT,
    client TEXT,
    ip_hash TEXT NOT NULL,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'started' CHECK (status IN ('started', 'pending', 'approved', 'denied', 'consumed')),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    decided_at INTEGER
  );
  CREATE INDEX device_signins_by_ip ON device_signins (ip_hash, created_at);
  CREATE INDEX device_signins_by_user ON device_signins (user_id, status, expires_at);
  CREATE INDEX device_signins_by_expiry ON device_signins (expires_at);
  `,
  `
  ALTER TABLE users ADD COLUMN account_id TEXT;
  `,
  (db: DatabaseSync) => {
    db.exec(`
      ALTER TABLE api_tokens ADD COLUMN device_name TEXT;
      ALTER TABLE api_tokens ADD COLUMN client TEXT;
    `);
    // Device credentials minted before this migration carry the device in their name
    // ('Device sign-in: <deviceName>'); personal access tokens created before the PAT feature
    // was removed are revoked so device sign-in is the only way to hold a credential.
    const rows = db.prepare('SELECT id, user_id, name FROM api_tokens WHERE revoked_at IS NULL').all() as Row[];
    for (const row of rows) {
      const id = String(row['id']);
      const userId = String(row['user_id']);
      const name = String(row['name']);
      const deviceName = name === 'Device sign-in' ? null : name.startsWith(DEVICE_SIGNIN_TOKEN_PREFIX) ? name.slice(DEVICE_SIGNIN_TOKEN_PREFIX.length) : undefined;
      if (deviceName === undefined) {
        db.prepare("UPDATE api_tokens SET revoked_at = CAST(strftime('%s', 'now') AS INTEGER) WHERE id = ? AND revoked_at IS NULL").run(id);
        continue;
      }
      const signin = db
        .prepare("SELECT client FROM device_signins WHERE user_id = ? AND status = 'consumed' AND device_name IS ? ORDER BY decided_at DESC LIMIT 1")
        .get(userId, deviceName) as Row | undefined;
      const client = typeof signin?.['client'] === 'string' ? (signin['client'] as string) : null;
      db.prepare('UPDATE api_tokens SET device_name = ?, client = ? WHERE id = ?').run(deviceName, client, id);
    }
  },
];

type Row = Record<string, unknown>;

const toSensor = (row: Row): Sensor => ({
  serial: row['serial'] as string,
  accountId: row['account_id'] as string,
  receiverId: Number(row['receiver_id']),
  kAuth: row['k_auth'] as string,
  blePin: row['ble_pin'] as string,
  activationTime: Number(row['activation_time']),
  wearDurationDays: Number(row['wear_duration_days']),
  warmupMinutes: Number(row['warmup_minutes']),
  label: (row['label'] as string | null) ?? null,
  state: row['state'] as SensorState,
  lastReadingAt: row['last_reading_at'] === null ? null : Number(row['last_reading_at']),
});

const toLease = (row: Row): Lease => ({
  sensorSerial: row['sensor_serial'] as string,
  deviceId: row['device_id'] as string,
  deviceName: (row['device_name'] as string | null) ?? null,
  grantedAt: Number(row['granted_at']),
  expiresAt: Number(row['expires_at']),
});

const toReading = (row: Row): Reading => ({
  sensorSerial: row['sensor_serial'] as string,
  valueMgdl: Number(row['value_mgdl']),
  measuredAt: Number(row['measured_at']),
  kind: row['kind'] as ReadingKind,
  lifeCount: Number(row['life_count']),
  quality: row['quality'] === null ? null : Number(row['quality']),
});

const toExportedReading = (row: Row): ExportedReading => ({
  ...toReading(row),
  userId: row['user_id'] as string,
});

const toUser = (row: Row): User => ({
  id: row['id'] as string,
  email: row['email'] as string,
  name: row['name'] as string,
  role: row['role'] as UserRole,
  accountId: (row['account_id'] as string | null) ?? null,
  issuer: (row['issuer'] as string | null) ?? null,
  subject: (row['subject'] as string | null) ?? null,
  bootstrap: Number(row['bootstrap']) === 1,
  createdAt: Number(row['created_at']),
  lastSeenAt: row['last_seen_at'] === null || row['last_seen_at'] === undefined ? null : Number(row['last_seen_at']),
});

const toDeviceToken = (row: Row): DeviceToken => ({
  id: row['id'] as string,
  userId: row['user_id'] as string,
  name: row['name'] as string,
  deviceName: (row['device_name'] as string | null) ?? null,
  client: (row['client'] as string | null) ?? null,
  createdAt: Number(row['created_at']),
  lastUsedAt: row['last_used_at'] === null || row['last_used_at'] === undefined ? null : Number(row['last_used_at']),
  expiresAt: Number(row['expires_at']),
  revokedAt: row['revoked_at'] === null || row['revoked_at'] === undefined ? null : Number(row['revoked_at']),
});

const toSession = (row: Row): Session => ({
  id: row['id'] as string,
  userId: row['user_id'] as string,
  csrf: row['csrf'] as string,
  createdAt: Number(row['created_at']),
  expiresAt: Number(row['expires_at']),
  lastSeenAt: row['last_seen_at'] === null || row['last_seen_at'] === undefined ? null : Number(row['last_seen_at']),
});

const toAllowedEmail = (row: Row): AllowedEmail => ({
  email: row['email'] as string,
  role: row['role'] as UserRole,
  createdAt: Number(row['created_at']),
});

const toDeviceSignin = (row: Row): DeviceSignin => ({
  id: row['id'] as string,
  deviceCodeHash: row['device_code_hash'] as string,
  deviceName: (row['device_name'] as string | null) ?? null,
  client: (row['client'] as string | null) ?? null,
  ipHash: row['ip_hash'] as string,
  userId: (row['user_id'] as string | null) ?? null,
  status: row['status'] as DeviceSigninStatus,
  createdAt: Number(row['created_at']),
  expiresAt: Number(row['expires_at']),
  decidedAt: row['decided_at'] === null || row['decided_at'] === undefined ? null : Number(row['decided_at']),
});

const toData = (row: Row): DataDocument => ({
  namespace: row['namespace'] as string,
  key: row['key'] as string,
  value: JSON.parse(row['value'] as string) as unknown,
  version: Number(row['version']),
  updatedAt: Number(row['updated_at']),
});

export class Store implements SugarStorage {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  private migrate() {
    const row = this.db.prepare('PRAGMA user_version').get() as Row;
    let version = Number(row['user_version']);
    while (version < MIGRATIONS.length) {
      const step = MIGRATIONS[version]!;
      this.transaction(() => {
        if (typeof step === 'string') this.db.exec(step);
        else step(this.db);
        this.db.exec(`PRAGMA user_version = ${version + 1}`);
      });
      version += 1;
    }
  }

  close() {
    this.db.close();
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // Users

  ensureBootstrapUser(now: number): User {
    this.db
      .prepare(
        `INSERT INTO users (id, email, name, role, bootstrap, created_at)
         VALUES (?, '', 'Household', 'admin', 1, ?)
         ON CONFLICT (id) DO NOTHING`,
      )
      .run(BOOTSTRAP_USER_ID, now);
    return this.getUser(BOOTSTRAP_USER_ID)!;
  }

  getUser(id: string): User | null {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Row | undefined;
    return row ? toUser(row) : null;
  }

  getUserByOidc(issuer: string, subject: string): User | null {
    const row = this.db.prepare('SELECT * FROM users WHERE issuer = ? AND subject = ?').get(issuer, subject) as Row | undefined;
    return row ? toUser(row) : null;
  }

  listUsers(): User[] {
    const rows = this.db.prepare('SELECT * FROM users ORDER BY created_at ASC, id ASC').all() as Row[];
    return rows.map(toUser);
  }

  countOidcUsers(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS total FROM users WHERE issuer IS NOT NULL').get() as Row;
    return Number(row['total']);
  }

  createUser(input: NewUser, now: number): User | null {
    const result = this.db
      .prepare(
        `INSERT INTO users (id, email, name, role, issuer, subject, bootstrap, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?)
         ON CONFLICT DO NOTHING`,
      )
      .run(input.id, input.email.toLowerCase(), input.name, input.role, input.issuer, input.subject, now);
    if (result.changes === 0) return null;
    return this.getUser(input.id);
  }

  /**
   * Attaches an OIDC identity to the unclaimed household bootstrap user so its migrated
   * sensors and readings belong to the first admin.
   */
  claimBootstrapUser(issuer: string, subject: string, email: string, name: string, now: number): User | null {
    const result = this.db
      .prepare(
        `UPDATE users SET issuer = ?, subject = ?, email = ?, name = ?, role = 'admin', last_seen_at = ?
         WHERE id = ? AND issuer IS NULL AND subject IS NULL`,
      )
      .run(issuer, subject, email.toLowerCase(), name, now, BOOTSTRAP_USER_ID);
    if (result.changes === 0) return null;
    return this.getUser(BOOTSTRAP_USER_ID);
  }

  touchUser(id: string, now: number): void {
    this.db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(now, id);
  }

  setUserAccountId(id: string, accountId: string | null): User | null {
    const result = this.db.prepare('UPDATE users SET account_id = ? WHERE id = ?').run(accountId, id);
    if (result.changes === 0) return null;
    return this.getUser(id);
  }

  // Device credentials (issued only by a confirmed device sign-in)

  createDeviceToken(input: {
    id: string;
    userId: string;
    name: string;
    deviceName: string | null;
    client: string | null;
    hash: string;
    createdAt: number;
    expiresAt: number;
  }): DeviceToken | null {
    const result = this.db
      .prepare(
        `INSERT INTO api_tokens (id, user_id, name, device_name, client, token_hash, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
      )
      .run(input.id, input.userId, input.name, input.deviceName, input.client, input.hash, input.createdAt, input.expiresAt);
    if (result.changes === 0) return null;
    const row = this.db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(input.id) as Row | undefined;
    return row ? toDeviceToken(row) : null;
  }

  findDeviceTokenByHash(hash: string, now: number): { token: DeviceToken; user: User } | null {
    const row = this.db
      .prepare('SELECT * FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?')
      .get(hash, now) as Row | undefined;
    if (!row) return null;
    const user = this.getUser(row['user_id'] as string);
    if (!user) return null;
    return { token: toDeviceToken(row), user };
  }

  /** Active (unrevoked, unexpired) device credentials of a user, newest first. */
  listDevices(userId: string, now: number): DeviceToken[] {
    const rows = this.db
      .prepare('SELECT * FROM api_tokens WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC, id DESC')
      .all(userId, now) as Row[];
    return rows.map(toDeviceToken);
  }

  countActiveDeviceTokens(userId: string, now: number): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS total FROM api_tokens WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?')
      .get(userId, now) as Row;
    return Number(row['total']);
  }

  revokeDeviceToken(userId: string, tokenId: string, now: number): boolean {
    const result = this.db
      .prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
      .run(now, tokenId, userId);
    return result.changes > 0;
  }

  touchDeviceToken(id: string, now: number): void {
    this.db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(now, id);
  }

  // Web sessions

  createSession(input: { id: string; userId: string; csrf: string; createdAt: number; expiresAt: number }): Session {
    this.db
      .prepare('INSERT INTO sessions (id, user_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(input.id, input.userId, input.csrf, input.createdAt, input.expiresAt);
    return { ...input, lastSeenAt: null };
  }

  getSession(id: string, now: number): { session: Session; user: User } | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Row | undefined;
    if (!row) return null;
    const session = toSession(row);
    if (session.expiresAt <= now) {
      this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
      return null;
    }
    const user = this.getUser(session.userId);
    if (!user) return null;
    return { session, user };
  }

  deleteSession(id: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  }

  deleteSessionsForUser(userId: string): number {
    const result = this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    return Number(result.changes);
  }

  // Allowed emails for OIDC sign-up

  listAllowedEmails(): AllowedEmail[] {
    const rows = this.db.prepare('SELECT * FROM allowed_emails ORDER BY created_at ASC, email ASC').all() as Row[];
    return rows.map(toAllowedEmail);
  }

  getAllowedEmail(email: string): AllowedEmail | null {
    const row = this.db.prepare('SELECT * FROM allowed_emails WHERE lower(email) = ?').get(email.toLowerCase()) as Row | undefined;
    return row ? toAllowedEmail(row) : null;
  }

  addAllowedEmail(email: string, role: UserRole, now: number): AllowedEmail | null {
    const result = this.db
      .prepare('INSERT INTO allowed_emails (email, role, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
      .run(email.toLowerCase(), role, now);
    if (result.changes === 0) return null;
    return this.getAllowedEmail(email);
  }

  removeAllowedEmail(email: string): boolean {
    const result = this.db.prepare('DELETE FROM allowed_emails WHERE lower(email) = ?').run(email.toLowerCase());
    return result.changes > 0;
  }

  // Device sign-in confirmations

  createDeviceSignin(input: NewDeviceSignin): DeviceSignin | null {
    const result = this.db
      .prepare(
        `INSERT INTO device_signins (id, device_code_hash, device_name, client, ip_hash, user_id, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
      )
      .run(
        input.id,
        input.deviceCodeHash,
        input.deviceName,
        input.client,
        input.ipHash,
        input.userId ?? null,
        input.status ?? 'started',
        input.createdAt,
        input.expiresAt,
      );
    if (result.changes === 0) return null;
    return this.getDeviceSignin(input.id);
  }

  getDeviceSignin(id: string): DeviceSignin | null {
    const row = this.db.prepare('SELECT * FROM device_signins WHERE id = ?').get(id) as Row | undefined;
    return row ? toDeviceSignin(row) : null;
  }

  getDeviceSigninByCodeHash(hash: string): DeviceSignin | null {
    const row = this.db.prepare('SELECT * FROM device_signins WHERE device_code_hash = ?').get(hash) as Row | undefined;
    return row ? toDeviceSignin(row) : null;
  }

  countDeviceSigninsByIp(ipHash: string, since: number): number {
    const row = this.db.prepare('SELECT COUNT(*) AS total FROM device_signins WHERE ip_hash = ? AND created_at > ?').get(ipHash, since) as Row;
    return Number(row['total']);
  }

  countActiveDeviceSigninsByIp(ipHash: string, now: number): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS total FROM device_signins WHERE ip_hash = ? AND status IN ('started', 'pending') AND expires_at > ?")
      .get(ipHash, now) as Row;
    return Number(row['total']);
  }

  countPendingDeviceSigninsForUser(userId: string, now: number): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS total FROM device_signins WHERE user_id = ? AND status = 'pending' AND expires_at > ?")
      .get(userId, now) as Row;
    return Number(row['total']);
  }

  startDeviceSigninConfirmation(id: string, userId: string, deviceName: string | null, expiresAt: number, now: number): DeviceSignin | null {
    const result = this.db
      .prepare(
        `UPDATE device_signins
         SET status = 'pending', user_id = ?, device_name = COALESCE(device_name, ?), expires_at = ?, decided_at = NULL
         WHERE id = ? AND status = 'started' AND expires_at > ?`,
      )
      .run(userId, deviceName, expiresAt, id, now);
    if (result.changes === 0) return null;
    return this.getDeviceSignin(id);
  }

  decideDeviceSignin(id: string, decision: 'approved' | 'denied', now: number): DeviceSignin | null {
    const result = this.db
      .prepare("UPDATE device_signins SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending' AND expires_at > ?")
      .run(decision, now, id, now);
    if (result.changes === 0) return null;
    return this.getDeviceSignin(id);
  }

  consumeDeviceSignin(id: string, now: number): boolean {
    const result = this.db
      .prepare("UPDATE device_signins SET status = 'consumed' WHERE id = ? AND status = 'approved' AND expires_at > ?")
      .run(id, now);
    return result.changes > 0;
  }

  deleteExpiredDeviceSignins(now: number): number {
    const result = this.db.prepare('DELETE FROM device_signins WHERE expires_at <= ?').run(now);
    return Number(result.changes);
  }

  // Sensors, leases, readings

  listSensors(userId: string): Sensor[] {
    const rows = this.db
      .prepare('SELECT * FROM sensors WHERE user_id = ? ORDER BY activation_time, serial')
      .all(userId) as Row[];
    return rows.map(toSensor);
  }

  getSensor(userId: string, serial: string): Sensor | null {
    const row = this.db.prepare('SELECT * FROM sensors WHERE serial = ? AND user_id = ?').get(serial, userId) as Row | undefined;
    return row ? toSensor(row) : null;
  }

  createSensor(userId: string, input: NewSensor): Sensor | null {
    const result = this.db
      .prepare(
        `INSERT INTO sensors (serial, user_id, account_id, receiver_id, k_auth, ble_pin, activation_time, label)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (serial) DO NOTHING`,
      )
      .run(input.serial, userId, input.accountId, input.receiverId, input.kAuth, input.blePin, input.activationTime, input.label);
    if (result.changes === 0) return null;
    return this.getSensor(userId, input.serial);
  }

  patchSensor(userId: string, serial: string, patch: SensorPatch): Sensor | null {
    const current = this.getSensor(userId, serial);
    if (!current) return null;
    const next = {
      label: patch.label === undefined ? current.label : patch.label,
      state: patch.state ?? current.state,
      kAuth: patch.kAuth ?? current.kAuth,
      blePin: patch.blePin ?? current.blePin,
    };
    this.db
      .prepare('UPDATE sensors SET label = ?, state = ?, k_auth = ?, ble_pin = ? WHERE serial = ? AND user_id = ?')
      .run(next.label, next.state, next.kAuth, next.blePin, serial, userId);
    return this.getSensor(userId, serial);
  }

  /** Soft-deletes the sensor and drops any lease it held. */
  endSensor(userId: string, serial: string): boolean {
    return this.transaction(() => {
      const result = this.db.prepare("UPDATE sensors SET state = 'ended' WHERE serial = ? AND user_id = ?").run(serial, userId);
      if (result.changes === 0) return false;
      this.db.prepare('DELETE FROM leases WHERE sensor_serial = ?').run(serial);
      return true;
    });
  }

  /** The active lease, or null when there is none or it has expired. */
  getLease(serial: string, now: number): Lease | null {
    const row = this.db.prepare('SELECT * FROM leases WHERE sensor_serial = ?').get(serial) as Row | undefined;
    if (!row) return null;
    const lease = toLease(row);
    return lease.expiresAt > now ? lease : null;
  }

  /** Grants when free, expired, or already held by the same device. Returns the holder otherwise. */
  acquireLease(serial: string, deviceId: string, deviceName: string | null, ttlSeconds: number, now: number): Lease {
    return this.transaction(() => {
      const current = this.getLease(serial, now);
      if (current && current.deviceId !== deviceId) return current;
      const grantedAt = now;
      const expiresAt = now + ttlSeconds;
      this.db
        .prepare(
          `INSERT INTO leases (sensor_serial, device_id, device_name, granted_at, expires_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (sensor_serial) DO UPDATE SET
             device_id = excluded.device_id,
             device_name = excluded.device_name,
             granted_at = excluded.granted_at,
             expires_at = excluded.expires_at`,
        )
        .run(serial, deviceId, deviceName, grantedAt, expiresAt);
      return { sensorSerial: serial, deviceId, deviceName, grantedAt, expiresAt };
    });
  }

  releaseLease(serial: string, deviceId: string): void {
    this.db.prepare('DELETE FROM leases WHERE sensor_serial = ? AND device_id = ?').run(serial, deviceId);
  }

  /**
   * Inserts readings idempotently per (sensorSerial, lifeCount, kind).
   * Returns the readings that were new, so the caller can export only those.
   */
  ingest(userId: string, readings: Reading[], now: number): Reading[] {
    return this.transaction(() => {
      const insert = this.db.prepare(
        `INSERT INTO readings (sensor_serial, user_id, life_count, kind, value_mgdl, measured_at, quality, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (sensor_serial, life_count, kind) DO NOTHING`,
      );
      const touch = this.db.prepare(
        `UPDATE sensors SET last_reading_at = MAX(COALESCE(last_reading_at, 0), ?) WHERE serial = ? AND user_id = ?`,
      );
      const lastBySensor = new Map<string, number>();
      const inserted: Reading[] = [];
      for (const reading of readings) {
        const result = insert.run(
          reading.sensorSerial,
          userId,
          reading.lifeCount,
          reading.kind,
          reading.valueMgdl,
          reading.measuredAt,
          reading.quality,
          now,
        );
        if (result.changes === 0) continue;
        inserted.push(reading);
        const previous = lastBySensor.get(reading.sensorSerial) ?? -Infinity;
        if (reading.measuredAt > previous) lastBySensor.set(reading.sensorSerial, reading.measuredAt);
      }
      for (const [serial, last] of lastBySensor) touch.run(last, serial, userId);
      return inserted;
    });
  }

  /** Readings that have not been confirmed written to the metrics store, oldest first. */
  pendingExport(limit: number): ExportedReading[] {
    const rows = this.db
      .prepare('SELECT * FROM readings WHERE exported = 0 ORDER BY measured_at ASC, life_count ASC, kind ASC LIMIT ?')
      .all(limit) as Row[];
    return rows.map(toExportedReading);
  }

  markExported(readings: Reading[]): void {
    if (readings.length === 0) return;
    this.transaction(() => {
      const mark = this.db.prepare(
        'UPDATE readings SET exported = 1 WHERE sensor_serial = ? AND life_count = ? AND kind = ?',
      );
      for (const reading of readings) mark.run(reading.sensorSerial, reading.lifeCount, reading.kind);
    });
  }

  queryReadings(userId: string, query: ReadingsQuery): Reading[] {
    const clauses = ['user_id = ?'];
    const values: (string | number)[] = [userId];
    if (query.sensor !== undefined) {
      clauses.push('sensor_serial = ?');
      values.push(query.sensor);
    }
    if (query.from !== undefined) {
      clauses.push('measured_at >= ?');
      values.push(query.from);
    }
    if (query.to !== undefined) {
      clauses.push('measured_at <= ?');
      values.push(query.to);
    }
    const rows = this.db
      .prepare(`SELECT * FROM readings WHERE ${clauses.join(' AND ')} ORDER BY measured_at ASC, life_count ASC, kind ASC LIMIT ?`)
      .all(...values, query.limit) as Row[];
    return rows.map(toReading);
  }

  latestMeasuredAt(userId: string, sensorSerial: string): number | null {
    const row = this.db
      .prepare('SELECT MAX(measured_at) AS latest FROM readings WHERE user_id = ? AND sensor_serial = ?')
      .get(userId, sensorSerial) as Row | undefined;
    return row?.['latest'] === null || row?.['latest'] === undefined ? null : Number(row['latest']);
  }

  latestRealtime(userId: string, sensorSerial: string): Reading | null {
    const row = this.db
      .prepare(
        `SELECT * FROM readings WHERE user_id = ? AND sensor_serial = ? AND kind = 'realtime'
         ORDER BY measured_at DESC, life_count DESC LIMIT 1`,
      )
      .get(userId, sensorSerial) as Row | undefined;
    return row ? toReading(row) : null;
  }

  summary(userId: string, query: SummaryQuery): Summary {
    const clauses = ['user_id = ?', 'sensor_serial = ?', 'measured_at >= ?'];
    const values: (string | number)[] = [userId, query.sensor, query.from];
    if (query.kind !== undefined) {
      clauses.push('kind = ?');
      values.push(query.kind);
    }
    const rows = this.db
      .prepare(`SELECT * FROM readings WHERE ${clauses.join(' AND ')} ORDER BY measured_at ASC, life_count ASC, kind ASC`)
      .all(...values) as Row[];
    const readings = rows.map(toReading);
    if (readings.length === 0) {
      return { min: null, max: null, avg: null, count: 0, firstAt: null, lastAt: null, readings };
    }
    let min = Infinity;
    let max = -Infinity;
    let total = 0;
    for (const reading of readings) {
      if (reading.valueMgdl < min) min = reading.valueMgdl;
      if (reading.valueMgdl > max) max = reading.valueMgdl;
      total += reading.valueMgdl;
    }
    return {
      min,
      max,
      avg: Math.round((total / readings.length) * 100) / 100,
      count: readings.length,
      firstAt: readings[0]!.measuredAt,
      lastAt: readings[readings.length - 1]!.measuredAt,
      readings,
    };
  }

  // Per-user key/value documents

  getData(userId: string, namespace: string, key: string): DataDocument | null {
    const row = this.db
      .prepare('SELECT * FROM user_data WHERE user_id = ? AND namespace = ? AND key = ?')
      .get(userId, namespace, key) as Row | undefined;
    return row ? toData(row) : null;
  }

  putData(userId: string, namespace: string, key: string, json: string, now: number, ifVersion?: number): PutDataResult {
    const bytes = Buffer.byteLength(json, 'utf8');
    if (bytes > MAX_DATA_VALUE_BYTES) return { status: 'too_large' };
    return this.transaction(() => {
      const current = this.getData(userId, namespace, key);
      if (ifVersion !== undefined && (current?.version ?? 0) !== ifVersion) {
        return { status: 'conflict', current };
      }
      if (!current) {
        const totals = this.db
          .prepare('SELECT COUNT(*) AS keys, COALESCE(SUM(LENGTH(CAST(value AS BLOB))), 0) AS bytes FROM user_data WHERE user_id = ?')
          .get(userId) as Row;
        if (Number(totals['keys']) >= MAX_DATA_KEYS_PER_USER || Number(totals['bytes']) + bytes > MAX_DATA_TOTAL_BYTES) {
          return { status: 'quota' };
        }
        this.db
          .prepare('INSERT INTO user_data (user_id, namespace, key, value, version, updated_at) VALUES (?, ?, ?, ?, 1, ?)')
          .run(userId, namespace, key, json, now);
      } else {
        const totals = this.db
          .prepare('SELECT COALESCE(SUM(LENGTH(CAST(value AS BLOB))), 0) AS bytes FROM user_data WHERE user_id = ?')
          .get(userId) as Row;
        const previous = Buffer.byteLength(JSON.stringify(current.value), 'utf8');
        if (Number(totals['bytes']) - previous + bytes > MAX_DATA_TOTAL_BYTES) return { status: 'quota' };
        this.db
          .prepare('UPDATE user_data SET value = ?, version = version + 1, updated_at = ? WHERE user_id = ? AND namespace = ? AND key = ?')
          .run(json, now, userId, namespace, key);
      }
      return { status: 'ok', doc: this.getData(userId, namespace, key)! };
    });
  }

  deleteData(userId: string, namespace: string, key: string): boolean {
    const result = this.db.prepare('DELETE FROM user_data WHERE user_id = ? AND namespace = ? AND key = ?').run(userId, namespace, key);
    return result.changes > 0;
  }

  listData(userId: string, namespace?: string, since?: number): DataDocument[] {
    const clauses = ['user_id = ?'];
    const values: (string | number)[] = [userId];
    if (namespace !== undefined) {
      clauses.push('namespace = ?');
      values.push(namespace);
    }
    if (since !== undefined) {
      clauses.push('updated_at > ?');
      values.push(since);
    }
    const rows = this.db
      .prepare(`SELECT * FROM user_data WHERE ${clauses.join(' AND ')} ORDER BY namespace ASC, key ASC LIMIT ?`)
      .all(...values, MAX_DATA_KEYS_PER_USER) as Row[];
    return rows.map(toData);
  }

  // Monitoring

  metricsSnapshot(now: number): MetricsSnapshot {
    const users = this.listUsers();
    const activeDeviceTokens = this.db
      .prepare('SELECT COUNT(*) AS total FROM api_tokens WHERE revoked_at IS NULL AND expires_at > ?')
      .get(now) as Row;
    const activeSessions = this.db.prepare('SELECT COUNT(*) AS total FROM sessions WHERE expires_at > ?').get(now) as Row;
    const perUser: UserMetrics[] = users.map((user) => {
      const sensors = this.db
        .prepare("SELECT state, COUNT(*) AS total FROM sensors WHERE user_id = ? GROUP BY state")
        .all(user.id) as Row[];
      const readings = this.db.prepare('SELECT COUNT(*) AS total FROM readings WHERE user_id = ?').get(user.id) as Row;
      const pending = this.db
        .prepare('SELECT COUNT(*) AS total FROM readings WHERE user_id = ? AND exported = 0')
        .get(user.id) as Row;
      const data = this.db.prepare('SELECT COUNT(*) AS total FROM user_data WHERE user_id = ?').get(user.id) as Row;
      const active = sensors.find((row) => row['state'] === 'active');
      const ended = sensors.find((row) => row['state'] === 'ended');
      return {
        userId: user.id,
        activeSensors: Number(active?.['total'] ?? 0),
        endedSensors: Number(ended?.['total'] ?? 0),
        readings: Number(readings['total']),
        pendingExport: Number(pending['total']),
        dataKeys: Number(data['total']),
      };
    });
    return {
      users: users.length,
      activeDeviceTokens: Number(activeDeviceTokens['total']),
      activeSessions: Number(activeSessions['total']),
      perUser,
    };
  }
}
