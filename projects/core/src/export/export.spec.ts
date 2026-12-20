import { createStop, createTrip } from '../model/factories';
import { escapeXml, exportFileName, toGpx, toKml } from './index';

const stop = (name: string, lng: number, lat: number) =>
  createStop({ name, location: { lng, lat } });
const trip = createTrip({
  now: '2026-01-01T00:00:00Z',
  name: 'Tom & Jerry\'s <"big"> trip',
  stops: [
    createStop({
      name: 'A & B',
      location: { lng: -104.99, lat: 39.739 },
      note: ']]> </desc>',
      links: [{ id: 'l', url: 'https://example.com/?a=1&b="2"', title: '<Hotel>' }],
    }),
    stop('Moab', -109.55, 38.573),
  ],
});

describe('escapeXml', () => {
  it('escapes markup and quotes once', () => {
    expect(escapeXml(`<a b="c">'&amp;'</a>`)).toBe(
      '&lt;a b=&quot;c&quot;&gt;&apos;&amp;amp;&apos;&lt;/a&gt;',
    );
  });

  it('drops characters XML cannot hold and keeps the rest', () => {
    expect(escapeXml('a\u0000b\u000bc\ud800d\uffffe\tf\r\n🚗')).toBe('abcde\tf&#13;\n🚗');
  });
});

describe('toGpx', () => {
  it('writes every stop as a waypoint and route point, escaped', () => {
    const gpx = toGpx(trip);

    expect(gpx).toContain('<gpx version="1.1"');
    expect(gpx).toContain(
      '<wpt lat="39.739" lon="-104.99"><name>A &amp; B</name><desc>]]&gt; &lt;/desc&gt;</desc>' +
        '<link href="https://example.com/?a=1&amp;b=&quot;2&quot;"><text>&lt;Hotel&gt;</text></link></wpt>',
    );
    expect(gpx).toContain(
      '<metadata><name>Tom &amp; Jerry&apos;s &lt;&quot;big&quot;&gt; trip</name>',
    );
    expect(gpx.match(/<wpt /g)).toHaveLength(2);
    expect(gpx.match(/<rtept /g)).toHaveLength(2);
    expect(gpx).not.toContain('<trk>');
  });

  it('closes a round trip and adds the driven line as a track', () => {
    const gpx = toGpx(
      { ...trip, settings: { ...trip.settings, roundTrip: true } },
      { geometry: [[-105, 39]] },
    );

    expect(gpx.match(/<wpt /g)).toHaveLength(2);
    expect(gpx.match(/<rtept /g)).toHaveLength(3);
    expect(gpx).toContain('<trkpt lat="39" lon="-105"></trkpt>');
  });
});

describe('toKml', () => {
  it('writes placemarks with longitude first, escaped', () => {
    const kml = toKml(trip, {
      geometry: [
        [-105, 39],
        [-106, 38],
      ],
    });

    expect(kml).toContain('<name>A &amp; B</name>');
    expect(kml).toContain('&lt;Hotel&gt;: https://example.com/?a=1&amp;b=&quot;2&quot;');
    expect(kml).toContain('<coordinates>-104.99,39.739</coordinates>');
    expect(kml).toMatch(/<LineString>.*<coordinates>\n-105,39\n-106,38\n<\/coordinates>/s);
    expect(toKml(trip)).not.toContain('LineString');
  });
});

describe('exportFileName', () => {
  it('slugs the trip name', () => {
    expect(exportFileName('../Été 2026: Utah!', 'gpx')).toBe('été-2026-utah.gpx');
    expect(exportFileName('///', 'kml')).toBe('trip.kml');
  });
});

describe('T09 follow-ups', () => {
  it('keeps combining marks in file names and cuts between code points', () => {
    expect(exportFileName('Cafe\u0301 हिन्दी', 'gpx')).toBe('cafe\u0301-हिन्दी.gpx');
    expect(exportFileName('a'.repeat(59) + '𠀋𠀋', 'kml')).toBe(`${'a'.repeat(59)}𠀋.kml`);
  });

  it('writes GPX coordinates as decimals, with longitude below 180', () => {
    const stop = createStop({ id: 's', name: 'Line', location: { lng: 180, lat: 1e-7 } });
    const gpx = toGpx(createTrip({ now: '2026-01-01T00:00:00Z', stops: [stop] }), {
      geometry: [[-2.5e-8, 0]],
    });
    expect(gpx).toContain('<wpt lat="0.0000001" lon="-180">');
    expect(gpx).toContain('<trkpt lat="0" lon="-0.000000025">');
  });
});
