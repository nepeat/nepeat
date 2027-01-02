import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type SensorState = 'active' | 'ended';
export type ReadingKind = 'realtime' | 'historic' | 'clinical';

export interface Sensor {
  serial: string;
  lingoId: string;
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

export interface ReadingInput {
  sensorSerial: string;
  valueMgdl: number;
  measuredAt?: number | null;
  kind: ReadingKind;
  lifeCount: number;
  quality?: number | null;
}

export interface NewSensor {
  serial: string;
  lingoId: string;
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
  to: number;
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

const MIGRATIONS = [
  `
  CREATE TABLE sensors (
    serial TEXT PRIMARY KEY,
    lingo_id TEXT NOT NULL,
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
    PRIMARY KEY (sensor_serial, life_count, kind)
  );
  CREATE INDEX readings_by_time ON readings (sensor_serial, measured_at);
  `,
];

type Row = Record<string, unknown>;

const toSensor = (row: Row): Sensor => ({
  serial: row['serial'] as string,
  lingoId: row['lingo_id'] as string,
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

export class Store {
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
      const sql = MIGRATIONS[version]!;
      this.transaction(() => {
        this.db.exec(sql);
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

  listSensors(): Sensor[] {
    const rows = this.db.prepare('SELECT * FROM sensors ORDER BY activation_time, serial').all() as Row[];
    return rows.map(toSensor);
  }

  getSensor(serial: string): Sensor | null {
    const row = this.db.prepare('SELECT * FROM sensors WHERE serial = ?').get(serial) as Row | undefined;
    return row ? toSensor(row) : null;
  }

  createSensor(input: NewSensor): Sensor | null {
    const result = this.db
      .prepare(
        `INSERT INTO sensors (serial, lingo_id, receiver_id, k_auth, ble_pin, activation_time, label)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (serial) DO NOTHING`,
      )
      .run(input.serial, input.lingoId, input.receiverId, input.kAuth, input.blePin, input.activationTime, input.label);
    if (result.changes === 0) return null;
    return this.getSensor(input.serial);
  }

  patchSensor(serial: string, patch: SensorPatch): Sensor | null {
    const current = this.getSensor(serial);
    if (!current) return null;
    const next = {
      label: patch.label === undefined ? current.label : patch.label,
      state: patch.state ?? current.state,
      kAuth: patch.kAuth ?? current.kAuth,
      blePin: patch.blePin ?? current.blePin,
    };
    this.db
      .prepare('UPDATE sensors SET label = ?, state = ?, k_auth = ?, ble_pin = ? WHERE serial = ?')
      .run(next.label, next.state, next.kAuth, next.blePin, serial);
    return this.getSensor(serial);
  }

  endSensor(serial: string): boolean {
    const result = this.db.prepare("UPDATE sensors SET state = 'ended' WHERE serial = ?").run(serial);
    return result.changes > 0;
  }

  getLease(serial: string): Lease | null {
    const row = this.db.prepare('SELECT * FROM leases WHERE sensor_serial = ?').get(serial) as Row | undefined;
    return row ? toLease(row) : null;
  }

  /** Grants when free, expired, or already held by the same device. Returns the holder otherwise. */
  acquireLease(serial: string, deviceId: string, deviceName: string | null, ttlSeconds: number, now: number): Lease {
    return this.transaction(() => {
      const current = this.getLease(serial);
      if (current && current.expiresAt > now && current.deviceId !== deviceId) return current;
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
  ingest(readings: Reading[], now: number): Reading[] {
    return this.transaction(() => {
      const insert = this.db.prepare(
        `INSERT INTO readings (sensor_serial, life_count, kind, value_mgdl, measured_at, quality, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (sensor_serial, life_count, kind) DO NOTHING`,
      );
      const touch = this.db.prepare(
        `UPDATE sensors SET last_reading_at = MAX(COALESCE(last_reading_at, 0), ?) WHERE serial = ?`,
      );
      const lastBySensor = new Map<string, number>();
      const inserted: Reading[] = [];
      for (const reading of readings) {
        const result = insert.run(
          reading.sensorSerial,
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
      for (const [serial, last] of lastBySensor) touch.run(last, serial);
      return inserted;
    });
  }

  queryReadings(query: ReadingsQuery): Reading[] {
    const clauses: string[] = [];
    const values: (string | number)[] = [];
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
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM readings ${where} ORDER BY measured_at ASC, life_count ASC, kind ASC LIMIT ?`)
      .all(...values, query.limit) as Row[];
    return rows.map(toReading);
  }

  latestRealtime(sensorSerial: string): Reading | null {
    const row = this.db
      .prepare(
        `SELECT * FROM readings WHERE sensor_serial = ? AND kind = 'realtime'
         ORDER BY measured_at DESC, life_count DESC LIMIT 1`,
      )
      .get(sensorSerial) as Row | undefined;
    return row ? toReading(row) : null;
  }

  summary(query: SummaryQuery): Summary {
    const rows = this.db
      .prepare(
        `SELECT * FROM readings WHERE sensor_serial = ? AND measured_at >= ? AND measured_at <= ?
         ORDER BY measured_at ASC, life_count ASC, kind ASC`,
      )
      .all(query.sensor, query.from, query.to) as Row[];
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
}
