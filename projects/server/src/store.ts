/**
 * Shared trips, API trips and co-edited trips in SQLite, through Node's own `node:sqlite`: no native module to build,
 * and the few statements here need nothing more.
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

const digest = (token: string) => createHash('sha256').update(token).digest();

export class Store {
  private readonly db: DatabaseSync;
  /** Bytes stored: summed once at start, as this process is the only writer. */
  private used: number;

  constructor(
    path: string,
    private readonly maxBytes: number,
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
    `);
    const sum = this.db
      .prepare(
        'SELECT COALESCE(SUM(bytes), 0) AS used FROM (SELECT bytes FROM items UNION ALL SELECT bytes FROM rooms)',
      )
      .get()!;
    this.used = Number(sum['used']);
  }

  /** The token is returned once and only its hash is kept. */
  create(kind: ItemKind, data: string, now: string): { id: string; token: string } {
    const bytes = Buffer.byteLength(data);
    this.reserve(bytes);
    const id = randomBytes(ID_BYTES).toString('base64url');
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    this.db
      .prepare('INSERT INTO items VALUES (?, ?, ?, ?, ?, ?)')
      .run(kind, id, digest(token), data, bytes, now);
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
  ): { id: string; key: string; owner: string } {
    const bytes = state.length + Buffer.byteLength(activity);
    this.reserve(bytes);
    const id = randomBytes(ID_BYTES).toString('base64url');
    const key = randomBytes(TOKEN_BYTES).toString('base64url');
    const owner = randomBytes(TOKEN_BYTES).toString('base64url');
    this.db
      .prepare('INSERT INTO rooms VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
      .run(id, digest(key), digest(owner), state, activity, bytes, now);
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

  close(): void {
    this.db.close();
  }

  private reserve(bytes: number): void {
    if (this.used + bytes > this.maxBytes) {
      throw new ApiError(507, 'storage-full', 'This server has no room for more trips.');
    }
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
