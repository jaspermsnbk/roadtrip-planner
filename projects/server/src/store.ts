/**
 * Shared trips and API trips in SQLite, through Node's own `node:sqlite`: no native module to build,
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
    `);
    const sum = this.db.prepare('SELECT COALESCE(SUM(bytes), 0) AS used FROM items').get()!;
    this.used = Number(sum['used']);
  }

  /** The token is returned once and only its hash is kept. */
  create(kind: ItemKind, data: string, now: string): { id: string; token: string } {
    const bytes = Buffer.byteLength(data);
    if (this.used + bytes > this.maxBytes) {
      throw new ApiError(507, 'storage-full', 'This server has no room for more trips.');
    }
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

  close(): void {
    this.db.close();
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
