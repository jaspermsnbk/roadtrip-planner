/**
 * Copies of the server's database, safe to take while the server is running.
 *
 *   node backup.mjs backup [directory] [--keep N]
 *   node backup.mjs restore <file>
 *
 * The database is DB_PATH; the directory and N can also come from BACKUP_DIR and BACKUP_KEEP.
 */
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';

const BACKUP_NAME = /^roadtrip-\d{8}T\d{6}Z\.sqlite$/;
const PARTIAL_NAME = /^\.roadtrip-\d{8}T\d{6}Z\.sqlite\.partial$/;
/** In every release's database. The server adds any others when it starts. */
const TABLES = ['items', 'rooms'];

/** Throws unless the file is a sound database of this server's. */
function verify(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const result = db.prepare('PRAGMA integrity_check').get()['integrity_check'];
    if (result !== 'ok') throw new Error(`${path} is damaged: ${result}`);
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all();
    const missing = TABLES.filter((name) => !tables.some((table) => table['name'] === name));
    if (missing.length) throw new Error(`${path} is not a roadtrip database`);
  } finally {
    db.close();
  }
}

/**
 * One transaction's view of the database, written to `directory` under its final name only once it
 * is whole and checked. It is made on local disk first: SQLite does not get along with network
 * file systems.
 */
function snapshot(dbPath, directory, name) {
  const work = mkdtempSync(join(tmpdir(), 'roadtrip-backup-'));
  const partial = join(directory, `.${name}.partial`);
  try {
    const copy = join(work, name);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 30000');
      db.prepare('VACUUM INTO ?').run(copy);
    } finally {
      db.close();
    }
    verify(copy);
    mkdirSync(directory, { recursive: true });
    copyFileSync(copy, partial);
    // It holds stored trips and who they belong to.
    chmodSync(partial, 0o600);
    const file = openSync(partial, 'r+');
    try {
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    const target = join(directory, name);
    renameSync(partial, target);
    return target;
  } finally {
    rmSync(partial, { force: true });
    rmSync(work, { recursive: true, force: true });
  }
}

const stamp = () => new Date().toISOString().replace(/\.\d+|[-:]/g, '');

/**
 * Keeps `made`, just written, and the last `keep - 1` others by name, so that a file dated in the
 * future cannot push it out. Also removes what an interrupted run left, once no run can still be
 * writing it. Only files this script names are touched.
 */
function prune(directory, keep, made) {
  const all = readdirSync(directory);
  const others = all.filter((name) => BACKUP_NAME.test(name) && name !== made).sort();
  for (const name of others.slice(0, Math.max(0, others.length - keep + 1))) {
    rmSync(join(directory, name));
  }
  for (const name of all.filter((name) => PARTIAL_NAME.test(name))) {
    const path = join(directory, name);
    const age = Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
    if (age > 60 * 60 * 1000) rmSync(path, { force: true });
  }
}

async function restore(file, dbPath) {
  verify(file);
  if (existsSync(dbPath)) {
    const saved = snapshot(dbPath, dirname(dbPath), `before-restore-${stamp()}.sqlite`);
    console.log(`Saved the current database as ${saved}`);
  }
  // SQLite's own online backup, into the live file: it takes the locks a running server respects.
  const source = new DatabaseSync(file, { readOnly: true });
  try {
    await backup(source, dbPath);
  } finally {
    source.close();
  }
  verify(dbPath);
  console.log(`Restored ${dbPath} from ${file}. Restart the server now.`);
}

const { values, positionals } = parseArgs({
  options: { keep: { type: 'string' } },
  allowPositionals: true,
});
const [command, argument] = positionals;
const dbPath = resolve(process.env['DB_PATH'] || 'data/roadtrip.sqlite');

if (command === 'backup') {
  const directory = argument || process.env['BACKUP_DIR'];
  const keep = Number(values.keep ?? (process.env['BACKUP_KEEP'] || 14));
  if (!directory) throw new Error('Name a directory, or set BACKUP_DIR');
  if (!Number.isInteger(keep) || keep < 1) throw new Error('Keep at least one backup');
  const target = snapshot(dbPath, resolve(directory), `roadtrip-${stamp()}.sqlite`);
  prune(resolve(directory), keep, basename(target));
  console.log(`Backed up to ${target}`);
} else if (command === 'restore' && argument) {
  await restore(resolve(argument), dbPath);
} else {
  console.error('Usage: node backup.mjs backup [directory] [--keep N] | restore <file>');
  process.exitCode = 2;
}
