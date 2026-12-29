/**
 * Shared trips, API trips, co-edited trips, and account trips and vehicles in SQLite, through
 * Node's own `node:sqlite`: no native module to build, and the few statements here need nothing
 * more.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ApiError, notFound } from './errors';

export type ItemKind = 'share' | 'trip';

/** 128 random bits: an id is all it takes to read an item, so it must not be guessable. */
const ID_BYTES = 16;
const TOKEN_BYTES = 32;
export const ID_PATTERN = /^[\w-]{22}$/;
/** Random, not counted: a trip deleted and saved again must not repeat an old revision. */
const REVISION_BYTES = 12;

export interface AccountTripSummary {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly stopCount: number;
  readonly revision: string;
}

export interface AccountVehicleEntry {
  readonly id: string;
  /** As stored. A newer version may have saved what this one cannot read, so it is not parsed here. */
  readonly vehicle: unknown;
  readonly revision: string;
}

const stale = () =>
  new ApiError(409, 'stale-revision', 'This trip was changed elsewhere since you last had it.');

const digest = (token: string) => createHash('sha256').update(token).digest();

export class Store {
  private readonly db: DatabaseSync;
  /** Bytes stored: summed once at start, as this process is the only writer. */
  private used: number;

  constructor(
    path: string,
    private readonly maxBytes: number,
    private readonly maxUserBytes = maxBytes,
  ) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    // `secure_delete` overwrites what is revoked, rather than leaving it in free pages.
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS items (
        kind TEXT NOT NULL,
        id TEXT NOT NULL,
        token_hash BLOB NOT NULL,
        data TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (kind, id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS rooms (
        id TEXT PRIMARY KEY,
        key_hash BLOB NOT NULL,
        owner_hash BLOB NOT NULL,
        state BLOB NOT NULL,
        activity TEXT NOT NULL,
        revision INTEGER NOT NULL,
        bytes INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS account_trips (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        data TEXT NOT NULL,
        revision TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS account_vehicles (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        data TEXT NOT NULL,
        revision TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      ) STRICT;
    `);
    // Who was signed in when the item was made; null for no one. Databases from before lack it.
    for (const table of ['items', 'rooms']) {
      const columns = this.db.prepare(`PRAGMA table_info(${table})`).all();
      if (!columns.some((column) => column['name'] === 'user_id')) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN user_id TEXT`);
      }
    }
    const sum = this.db
      .prepare(
        `SELECT COALESCE(SUM(bytes), 0) AS used FROM (SELECT bytes FROM items
          UNION ALL SELECT bytes FROM rooms UNION ALL SELECT bytes FROM account_trips
          UNION ALL SELECT bytes FROM account_vehicles)`,
      )
      .get()!;
    this.used = Number(sum['used']);
  }

  /** The token is returned once and only its hash is kept. */
  create(
    kind: ItemKind,
    data: string,
    now: string,
    userId: string | null = null,
  ): { id: string; token: string } {
    const bytes = Buffer.byteLength(data);
    this.reserve(bytes);
    const id = randomBytes(ID_BYTES).toString('base64url');
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    this.db
      .prepare(
        `INSERT INTO items (kind, id, token_hash, data, bytes, created_at, user_id)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(kind, id, digest(token), data, bytes, now, userId);
    this.used += bytes;
    return { id, token };
  }

  get(kind: ItemKind, id: string): string {
    const row = this.row(kind, id);
    return row['data'] as string;
  }

  delete(kind: ItemKind, id: string, token: string): void {
    const row = this.row(kind, id);
    const stored = row['token_hash'] as Uint8Array;
    // Both are 32-byte digests, so the comparison takes the same time whatever was sent.
    if (!timingSafeEqual(stored, digest(token))) {
      throw new ApiError(403, 'wrong-token', 'That token cannot delete this.');
    }
    this.db.prepare('DELETE FROM items WHERE kind = ? AND id = ?').run(kind, id);
    this.used -= Number(row['bytes']);
  }

  /** The key lets its holders edit; the owner token ends the room. Only their hashes are kept. */
  createRoom(
    state: Uint8Array,
    activity: string,
    now: string,
    userId: string | null = null,
  ): { id: string; key: string; owner: string } {
    const bytes = state.length + Buffer.byteLength(activity);
    this.reserve(bytes);
    const id = randomBytes(ID_BYTES).toString('base64url');
    const key = randomBytes(TOKEN_BYTES).toString('base64url');
    const owner = randomBytes(TOKEN_BYTES).toString('base64url');
    this.db
      .prepare(
        `INSERT INTO rooms
          (id, key_hash, owner_hash, state, activity, revision, bytes, updated_at, user_id)
          VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .run(id, digest(key), digest(owner), state, activity, bytes, now, userId);
    this.used += bytes;
    return { id, key, owner };
  }

  /** The room's revision. A wrong key looks the same as no room. */
  checkRoomKey(id: string, key: string): number {
    const row = this.roomRow(id);
    if (!timingSafeEqual(row['key_hash'] as Uint8Array, digest(key))) throw notFound();
    return Number(row['revision']);
  }

  /** Check the key first. */
  roomContent(id: string): { state: Uint8Array; activity: string } {
    const row = this.db.prepare('SELECT state, activity FROM rooms WHERE id = ?').get(id);
    if (!row) throw notFound();
    return { state: row['state'] as Uint8Array, activity: row['activity'] as string };
  }

  /** Check the key first. Returns the new revision. */
  saveRoom(id: string, state: Uint8Array, activity: string, now: string): number {
    const row = this.roomRow(id);
    const bytes = state.length + Buffer.byteLength(activity);
    const growth = bytes - Number(row['bytes']);
    if (growth > 0) this.reserve(growth);
    const revision = Number(row['revision']) + 1;
    this.db
      .prepare(
        'UPDATE rooms SET state = ?, activity = ?, revision = ?, bytes = ?, updated_at = ? WHERE id = ?',
      )
      .run(state, activity, revision, bytes, now, id);
    this.used += growth;
    return revision;
  }

  deleteRoom(id: string, owner: string): void {
    const row = this.roomRow(id);
    if (!timingSafeEqual(row['owner_hash'] as Uint8Array, digest(owner))) {
      throw new ApiError(403, 'wrong-token', 'Only whoever started this can end it.');
    }
    this.db.prepare('DELETE FROM rooms WHERE id = ?').run(id);
    this.used -= Number(row['bytes']);
  }

  /** The user's trips, last changed first, without their contents. */
  listTrips(userId: string): AccountTripSummary[] {
    return this.db
      .prepare(
        `SELECT id, json_extract(data, '$.name') AS name,
          json_extract(data, '$.createdAt') AS createdAt,
          json_extract(data, '$.updatedAt') AS updatedAt,
          json_array_length(data, '$.stops') AS stopCount, revision
          FROM account_trips WHERE user_id = ? ORDER BY updatedAt DESC, id`,
      )
      .all(userId) as unknown as AccountTripSummary[];
  }

  getTrip(userId: string, id: string): { data: string; revision: string } {
    const row = this.tripRow(userId, id);
    if (!row) throw notFound();
    return { data: row['data'] as string, revision: row['revision'] as string };
  }

  /**
   * `expected` is the revision the caller last had, or null for a trip new to the account. Nothing
   * here waits, so no other request can write between the check and the write.
   */
  saveTrip(
    userId: string,
    id: string,
    data: string,
    expected: string | null,
  ): { revision: string; created: boolean } {
    const row = this.tripRow(userId, id);
    if (!row && expected !== null) throw notFound();
    // Saying again what is stored overwrites nothing, as when the answer to a save was lost.
    if (row?.['data'] === data) return { revision: row['revision'] as string, created: false };
    if (row && row['revision'] !== expected) throw stale();
    const bytes = Buffer.byteLength(data);
    const growth = bytes - Number(row?.['bytes'] ?? 0);
    if (growth > 0) {
      if (this.usage(userId).usedBytes + growth > this.maxUserBytes) {
        throw new ApiError(507, 'account-full', 'Your account has no room for this trip.');
      }
      this.reserve(growth);
    }
    const revision = randomBytes(REVISION_BYTES).toString('base64url');
    this.db
      .prepare(
        `INSERT INTO account_trips (user_id, id, data, revision, bytes) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (user_id, id) DO UPDATE
          SET data = excluded.data, revision = excluded.revision, bytes = excluded.bytes`,
      )
      .run(userId, id, data, revision, bytes);
    this.used += growth;
    return { revision, created: !row };
  }

  /** With `expected`, only the trip as the caller last had it is deleted. */
  deleteTrip(userId: string, id: string, expected?: string): void {
    const row = this.tripRow(userId, id);
    if (!row) throw notFound();
    if (expected !== undefined && row['revision'] !== expected) throw stale();
    this.db.prepare('DELETE FROM account_trips WHERE user_id = ? AND id = ?').run(userId, id);
    this.used -= Number(row['bytes']);
  }

  /** The user's vehicles, with their revisions. */
  listVehicles(userId: string): AccountVehicleEntry[] {
    return this.db
      .prepare('SELECT id, data, revision FROM account_vehicles WHERE user_id = ? ORDER BY id')
      .all(userId)
      .map((row) => ({
        id: row['id'] as string,
        vehicle: JSON.parse(row['data'] as string) as unknown,
        revision: row['revision'] as string,
      }));
  }

  /** As `saveTrip`: `expected` is the revision the caller last had, or null for a new vehicle. */
  saveVehicle(
    userId: string,
    id: string,
    data: string,
    expected: string | null,
  ): { revision: string; created: boolean } {
    const row = this.vehicleRow(userId, id);
    if (!row && expected !== null) throw notFound();
    if (row?.['data'] === data) return { revision: row['revision'] as string, created: false };
    if (row && row['revision'] !== expected) {
      throw new ApiError(
        409,
        'stale-revision',
        'This vehicle was changed elsewhere since you last had it.',
      );
    }
    const bytes = Buffer.byteLength(data);
    const growth = bytes - Number(row?.['bytes'] ?? 0);
    if (growth > 0) {
      if (this.usage(userId).usedBytes + growth > this.maxUserBytes) {
        throw new ApiError(507, 'account-full', 'Your account has no room for this vehicle.');
      }
      this.reserve(growth);
    }
    const revision = randomBytes(REVISION_BYTES).toString('base64url');
    this.db
      .prepare(
        `INSERT INTO account_vehicles (user_id, id, data, revision, bytes) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (user_id, id) DO UPDATE
          SET data = excluded.data, revision = excluded.revision, bytes = excluded.bytes`,
      )
      .run(userId, id, data, revision, bytes);
    this.used += growth;
    return { revision, created: !row };
  }

  /** With `expected`, only the vehicle as the caller last had it is deleted. */
  deleteVehicle(userId: string, id: string, expected?: string): void {
    const row = this.vehicleRow(userId, id);
    if (!row) throw notFound();
    if (expected !== undefined && row['revision'] !== expected) {
      throw new ApiError(
        409,
        'stale-revision',
        'This vehicle was changed elsewhere since you last had it.',
      );
    }
    this.db.prepare('DELETE FROM account_vehicles WHERE user_id = ? AND id = ?').run(userId, id);
    this.used -= Number(row['bytes']);
  }

  /** Bytes the user's account trips and vehicles take, and the most they may. */
  usage(userId: string): { usedBytes: number; maxBytes: number } {
    const row = this.db
      .prepare(
        `SELECT (SELECT COALESCE(SUM(bytes), 0) FROM account_trips WHERE user_id = ?1)
          + (SELECT COALESCE(SUM(bytes), 0) FROM account_vehicles WHERE user_id = ?1) AS used`,
      )
      .get(userId)!;
    return { usedBytes: Number(row['used']), maxBytes: this.maxUserBytes };
  }

  /** The contents of all the user's trips, as stored. */
  tripData(userId: string): string[] {
    return this.db
      .prepare('SELECT data FROM account_trips WHERE user_id = ? ORDER BY id')
      .all(userId)
      .map((row) => row['data'] as string);
  }

  /**
   * Deletes the user's trips and forgets who made their shares, API trips and rooms, which keep
   * working for whoever has the token or key. All or nothing.
   */
  deleteAccount(userId: string): void {
    const { usedBytes } = this.usage(userId);
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM account_trips WHERE user_id = ?').run(userId);
      this.db.prepare('DELETE FROM account_vehicles WHERE user_id = ?').run(userId);
      for (const table of ['items', 'rooms']) {
        this.db.prepare(`UPDATE ${table} SET user_id = NULL WHERE user_id = ?`).run(userId);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.used -= usedBytes;
  }

  close(): void {
    this.db.close();
  }

  private reserve(bytes: number): void {
    if (this.used + bytes > this.maxBytes) {
      throw new ApiError(507, 'storage-full', 'This server has no room for more trips.');
    }
  }

  private tripRow(userId: string, id: string) {
    return this.db
      .prepare('SELECT data, revision, bytes FROM account_trips WHERE user_id = ? AND id = ?')
      .get(userId, id);
  }

  private vehicleRow(userId: string, id: string) {
    return this.db
      .prepare('SELECT data, revision, bytes FROM account_vehicles WHERE user_id = ? AND id = ?')
      .get(userId, id);
  }

  private roomRow(id: string) {
    const row = ID_PATTERN.test(id)
      ? this.db
          .prepare('SELECT key_hash, owner_hash, revision, bytes FROM rooms WHERE id = ?')
          .get(id)
      : undefined;
    if (!row) throw notFound();
    return row;
  }

  private row(kind: ItemKind, id: string) {
    const row = ID_PATTERN.test(id)
      ? this.db
          .prepare('SELECT data, token_hash, bytes FROM items WHERE kind = ? AND id = ?')
          .get(kind, id)
      : undefined;
    if (!row) throw notFound();
    return row;
  }
}
