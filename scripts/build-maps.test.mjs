// Runs deploy/maps/build-maps.sh against fake docker, kubectl and curl. Needs bash, jq and flock.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../deploy/maps/build-maps.sh', import.meta.url));
// Real entries of https://download.geofabrik.de/index-v1.json, with the outlines cut down.
const recordedIndex = fileURLToPath(new URL('fixtures/geofabrik-index.json', import.meta.url));

const fakes = {
  docker: `
for arg; do
  case $arg in
    *:/custom_files) for f in valhalla.json admins.sqlite timezones.sqlite valhalla_tiles.tar; do echo x >"\${arg%:*}/$f"; done ;;
    *:/out) echo merged >"\${arg%:*}/region.osm.pbf" ;;
  esac
done`,
  curl: `
out= url=
while (($#)); do
  case $1 in
    -o) out=$2; shift ;;
    http*) url=$1 ;;
  esac
  shift
done
echo "curl $url" >>"$FAKE/calls"
case $url in
  */index-v1.json) [[ ! -e $FAKE/fail-index ]] || exit 22; cp "$FAKE/index.json" "$out" ;;
  *.md5) echo "$(echo data | md5sum | cut -d' ' -f1)  file" ;;
  *) echo data >"$out" ;;
esac`,
  kubectl: `
shift 4 # --context x -n y
args="$*"
echo "kubectl $args" >>"$FAKE/calls"
[[ ! -e $FAKE/fail ]] || [[ $args != *"$(cat "$FAKE/fail")"* ]] || exit 1
case $args in
  "get pods "*) echo valhalla-0 ;;
  "get pod "*) ;;
  "get deployment "*component=web*) [[ -e $FAKE/old-chart ]] || echo maps-web-coverage ;;
  "get deployment "*) echo deployment.apps/maps-valhalla ;;
  "exec -i "*) cat >/dev/null ;;
  "create configmap "*) for a; do [[ $a != --from-file=* ]] || cat "\${a#*=*=}"; done ;;
  "apply "*) cat >"$FAKE/configmap" ;;
  "delete configmap "*) rm -f "$FAKE/configmap" ;;
esac`,
};

const root = mkdtempSync(join(tmpdir(), 'build-maps-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** A separate maps folder, cluster and set of fake commands. */
function machine(regions, { context = 'test' } = {}) {
  const dir = mkdtempSync(join(root, 'machine-'));
  const fake = join(dir, 'fake');
  const bin = join(dir, 'bin');
  const maps = join(dir, 'maps');
  mkdirSync(fake);
  mkdirSync(bin);
  copyFileSync(recordedIndex, join(fake, 'index.json'));
  for (const [name, body] of Object.entries(fakes)) {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\nset -eu\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const configure = (value) =>
    writeFileSync(
      join(dir, 'maps.env'),
      `REGIONS="${value}"\nMAPS_DIR="${maps}"\nKUBE_CONTEXT="${context}"\n`,
    );
  configure(regions);
  return {
    dir,
    configure,
    file: (name) => join(fake, name),
    run(...args) {
      writeFileSync(join(fake, 'calls'), '');
      const result = spawnSync('bash', [script, ...args], {
        encoding: 'utf8',
        timeout: 60_000,
        env: {
          PATH: `${bin}${delimiter}${process.env.PATH}`,
          HOME: dir,
          MAPS_CONFIG: join(dir, 'maps.env'),
          KUBECONFIG: '/dev/null',
          FAKE: fake,
        },
      });
      return {
        status: result.status,
        log: result.stdout + result.stderr,
        calls: readFileSync(join(fake, 'calls'), 'utf8').split('\n').filter(Boolean),
      };
    },
    // A build is told apart by its second, and these take less than one: date the last one back.
    age: () => writeFileSync(join(maps, 'published'), '1'),
    built: () => read(join(maps, 'current/coverage.geojson')),
    published: () => read(join(fake, 'configmap')),
  };
}

const read = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null);
const names = (coverage) => coverage.features.map((feature) => feature.properties.name);
const position = (calls, text) => calls.findIndex((call) => call.includes(text));

const square = [
  [
    [1, 1],
    [2.123456789, 1],
    [2, 2],
    [1, 1],
  ],
];

/** A local extract, with the outline beside it unless `outline` is null. */
function extract(dir, outline = { type: 'Polygon', coordinates: square }) {
  const pbf = join(dir, 'home.osm.pbf');
  writeFileSync(pbf, 'data');
  if (outline) writeFileSync(join(dir, 'home.geojson'), JSON.stringify(outline));
  return pbf;
}

describe('build-maps.sh coverage outline', () => {
  it('writes one feature per region and publishes it after the tiles', () => {
    const maps = machine('north-america/us central-america');
    const { status, log, calls } = maps.run();

    assert.equal(status, 0, log);
    const coverage = maps.built();
    assert.deepEqual(names(coverage), ['north-america/us', 'central-america']);
    assert.ok(coverage.features.every(({ geometry }) => geometry.type === 'MultiPolygon'));
    assert.deepEqual(maps.published(), coverage);
    const swap = position(calls, 'mv -f');
    const serving = position(calls, 'rollout status');
    assert.ok(swap >= 0 && swap < position(calls, 'rollout restart'), calls.join('\n'));
    assert.ok(position(calls, 'rollout restart') < serving, calls.join('\n'));
    assert.ok(serving < position(calls, 'apply --server-side'), calls.join('\n'));

    const again = maps.run();
    assert.deepEqual(again.calls, [], 'nothing left to do');
  });

  it('takes the outline of a local extract from the file beside it', () => {
    const maps = machine('');
    maps.configure(`${extract(maps.dir)} europe/andorra`);
    const { status, log } = maps.run();

    assert.equal(status, 0, log);
    assert.deepEqual(names(maps.built()), ['home', 'europe/andorra']);
    assert.deepEqual(maps.built().features[0].geometry.coordinates[0][0][1], [2.1235, 1]);
    assert.ok(!JSON.stringify(maps.built()).includes(maps.dir), 'no local paths in public data');
  });

  for (const [what, regions] of [
    ['a local extract has no outline', (dir) => `europe/andorra ${extract(dir, null)}`],
    ['the outline beside it is not a polygon', (dir) => extract(dir, { type: 'Point' })],
    ['the index has no such region', () => 'europe/andorra europe/atlantis'],
  ]) {
    it(`makes no file, and removes the published one, when ${what}`, () => {
      const maps = machine('europe/andorra');
      assert.equal(maps.run().status, 0);
      assert.ok(maps.published());

      maps.age();
      maps.configure(regions(maps.dir));
      const { status, log } = maps.run();

      assert.equal(status, 0, log);
      assert.equal(maps.built(), null);
      assert.equal(maps.published(), null);
    });
  }

  it('keeps the old outline when publishing the tiles fails', () => {
    const maps = machine('europe/andorra');
    maps.run();
    const old = maps.published();

    maps.age();
    maps.configure('central-america');
    writeFileSync(maps.file('fail'), 'sha256sum -c');
    const { status, calls } = maps.run();

    assert.notEqual(status, 0);
    assert.equal(position(calls, 'configmap'), -1, calls.join('\n'));
    assert.deepEqual(maps.published(), old);

    rmSync(maps.file('fail'));
    assert.equal(maps.run().status, 0);
    assert.deepEqual(names(maps.published()), ['central-america']);
  });

  for (const [what, failure] of [
    ['the ConfigMap cannot be written', 'apply'],
    ['the new tiles are not being served yet', 'rollout status'],
  ]) {
    it(`tries again on the next run when ${what}`, () => {
      const maps = machine('europe/andorra');
      writeFileSync(maps.file('fail'), failure);

      assert.notEqual(maps.run().status, 0);
      assert.equal(maps.published(), null);

      rmSync(maps.file('fail'));
      const retry = maps.run();
      assert.equal(retry.status, 0, retry.log);
      assert.equal(position(retry.calls, 'exec'), -1, 'the tiles are not copied again');
      assert.deepEqual(names(maps.published()), ['europe/andorra']);
    });
  }

  it('asks for the index again when it could not be fetched', () => {
    const maps = machine('europe/andorra');
    writeFileSync(maps.file('fail-index'), '');
    const first = maps.run();

    assert.equal(first.status, 0, first.log);
    assert.equal(maps.built(), null);
    assert.equal(position(first.calls, 'configmap'), -1, 'the old outline is left alone');

    rmSync(maps.file('fail-index'));
    assert.equal(maps.run().status, 0);
    assert.deepEqual(names(maps.published()), ['europe/andorra']);
  });

  it('waits for a chart that can show the outline', () => {
    const maps = machine('europe/andorra');
    writeFileSync(maps.file('old-chart'), '');

    assert.equal(maps.run().status, 0);
    assert.equal(maps.published(), null);

    rmSync(maps.file('old-chart'));
    assert.equal(maps.run().status, 0);
    assert.deepEqual(names(maps.published()), ['europe/andorra']);
  });

  it('writes the file without a cluster to publish to', () => {
    const maps = machine('europe/andorra', { context: '' });
    const { status, log, calls } = maps.run();

    assert.equal(status, 0, log);
    assert.deepEqual(names(maps.built()), ['europe/andorra']);
    assert.equal(position(calls, 'kubectl'), -1);
  });
});
