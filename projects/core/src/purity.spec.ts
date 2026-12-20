import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = import.meta.dirname;
const sources = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
  (file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'),
);
const forbidden =
  /from ['"](@angular|rxjs|node:)|\b(window|document|localStorage|indexedDB|navigator)\.|\bfetch\(|XMLHttpRequest/;

describe('core purity', () => {
  it.each(sources)('%s has no Angular, DOM or I/O use', (file) => {
    expect(readFileSync(join(root, file), 'utf8')).not.toMatch(forbidden);
  });
});
