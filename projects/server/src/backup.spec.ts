import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store';

const script = fileURLToPath(new URL('./backup.mjs', import.meta.url));
const now = '2026-01-01T00:00:00.000Z';

describe('backup.mjs', () => {
  let dir: string;
  let dbPath: string;
  let backups: string;
  let store: Store;

  const run = (...args: string[]) =>
    execFileSync(process.execPath, [script, ...args], {
      env: { ...process.env, DB_PATH: dbPath },
      encoding: 'utf8',
      stdio: 'pipe',
    });
  const list = () => readdirSync(backups).sort();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'backup-spec-'));
    dbPath = join(dir, 'roadtrip.sqlite');
    backups = join(dir, 'backups');
    store = new Store(dbPath, 1_000_000);
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('backs up and restores a database that stays open', () => {
    const kept = store.create('share', 'kept', now);
    run('backup', backups);
    const [name] = list();
    expect(name).toMatch(/^roadtrip-\d{8}T\d{6}Z\.sqlite$/);
    expect(statSync(join(backups, name)).mode & 0o777).toBe(0o600);

    store.delete('share', kept.id, kept.token);
    const later = store.create('share', 'later', now);
    run('restore', join(backups, name));

    expect(store.get('share', kept.id)).toBe('kept');
    expect(() => store.get('share', later.id)).toThrow();
    // What was there before is kept beside the database.
    expect(readdirSync(dir).some((file) => file.startsWith('before-restore-'))).toBe(true);
  });

  it('restores onto an empty volume', () => {
    const kept = store.create('share', 'kept', now);
    run('backup', backups);
    store.close();
    dbPath = join(dir, 'new', 'roadtrip.sqlite');
    store = new Store(dbPath, 1_000_000);
    run('restore', join(backups, list()[0]));
    expect(store.get('share', kept.id)).toBe('kept');
  });

  it('keeps the newest backups and leaves other files alone', () => {
    mkdirSync(backups);
    for (const day of ['01', '02', '03']) {
      writeFileSync(join(backups, `roadtrip-200001${day}T000000Z.sqlite`), '');
    }
    writeFileSync(join(backups, 'notes.txt'), '');
    run('backup', backups, '--keep', '2');
    const names = list();
    expect(names).toEqual([
      'notes.txt',
      'roadtrip-20000103T000000Z.sqlite',
      expect.stringMatching(/^roadtrip-2\d{7}T\d{6}Z\.sqlite$/),
    ]);
  });

  it('refuses to restore a file that is not a sound backup', () => {
    const kept = store.create('share', 'kept', now);
    const bad = join(dir, 'bad.sqlite');
    writeFileSync(bad, 'not a database'.repeat(100));
    expect(() => run('restore', bad)).toThrow();
    expect(store.get('share', kept.id)).toBe('kept');
  });

  it('fails, and writes nothing, without a database', () => {
    dbPath = join(dir, 'missing.sqlite');
    expect(() => run('backup', backups)).toThrow();
    expect(readdirSync(dir)).not.toContain('missing.sqlite');
    expect(readdirSync(dir)).not.toContain('backups');
  });
});
