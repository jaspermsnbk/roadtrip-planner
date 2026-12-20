import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = import.meta.dirname;
const sources = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
  (file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'),
);
const forbiddenGlobals =
  /\b(window|document|localStorage|indexedDB|navigator|process)\.|\b(fetch|require)\(|\b(XMLHttpRequest|Buffer)\b/;
const specifiers = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g;

describe('core purity', () => {
  it.each(sources)('%s imports only core files and does no I/O', (file) => {
    const code = readFileSync(join(root, file), 'utf8');
    const external = [...code.matchAll(specifiers)]
      .map((match) => match[1])
      .filter((specifier) => !specifier.startsWith('.'));
    expect(external).toEqual([]);
    expect(code).not.toMatch(forbiddenGlobals);
  });
});
