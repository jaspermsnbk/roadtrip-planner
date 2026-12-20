import { toGpx, toKml } from '../export';
import { createStop, createTrip, type Stop, type Trip } from '../model';
import { TripDataError } from '../trip-file';
import { MAX_IMPORT_LINKS, decodeRouteFile, parseRouteFile } from '.';

const now = '2026-05-01T00:00:00.000Z';
const read = (content: string, fallbackName?: string) =>
  parseRouteFile(content, { now, fallbackName });

const stop = (name: string, lng: number, lat: number, more: Partial<Stop> = {}) =>
  createStop({ name, location: { lng, lat }, ...more });

const denver = stop('Denver & <friends>', -104.99, 39.739, {
  note: 'Line one\nLine "two" <br> &amp; ]]>\n\nthree',
  links: [
    { id: 'a', url: 'https://example.com/?a=1&b=2', title: 'Hotel: "the" one' },
    { id: 'b', url: 'http://example.org/x' },
  ],
});
const moab = stop('Moab 🏜', -109.55, 38.573);
const vegas = stop('Las Vegas', -115.139, 36.17);
const trip = createTrip({ now, name: 'West & back', stops: [denver, moab, vegas] });

/** What GPX and KML can carry. */
const carried = ({ name, stops, settings }: Trip) => ({
  name,
  roundTrip: settings.roundTrip,
  stops: stops.map(({ name, location, note, links }) => ({
    name,
    location,
    note,
    links: links.map(({ url, title }) => ({ url, title })),
  })),
});

const geometry = (stops: readonly Stop[]) =>
  stops.map(({ location }) => [location.lng, location.lat] as const);

const gpx = (body: string) => `<gpx version="1.1">${body}</gpx>`;
const kml = (body: string) => `<kml><Document>${body}</Document></kml>`;
const names = (content: string) => read(content).trip.stops.map((item) => item.name);

describe('round trip of the app’s own files', () => {
  for (const [format, write] of [
    ['GPX', toGpx],
    ['KML', toKml],
  ] as const) {
    for (const roundTrip of [false, true]) {
      for (const withLine of [false, true]) {
        it(`${format}, roundTrip ${roundTrip}, line ${withLine}`, () => {
          const source = { ...trip, settings: { ...trip.settings, roundTrip } };
          const line = geometry(roundTrip ? [...source.stops, denver] : source.stops);
          const result = read(write(source, withLine ? { geometry: line } : {}));
          expect(carried(result.trip)).toEqual(carried(source));
          expect(result.warnings).toEqual([]);
        });
      }
    }

    it(`${format} keeps a stop visited twice, in order`, () => {
      const source = { ...trip, stops: [denver, moab, stop('Home again', -104.99, 39.739)] };
      expect(carried(read(write(source)).trip)).toEqual(carried(source));
    });
  }
});

describe('large trips and awkward links', () => {
  const many = createTrip({
    now,
    name: 'Long haul',
    settings: { roundTrip: true },
    stops: Array.from({ length: 5000 }, (_, i) => stop(`S${i}`, (i % 300) / 2, (i % 160) / 2)),
  });

  it.each([toGpx, toKml])('imports a trip of 5000 stops written by %o', (write) => {
    expect(carried(read(write(many)).trip)).toEqual(carried(many));
  });

  it('keeps links with spaces or line breaks as links through KML', () => {
    const links = [
      { id: 'a', url: 'https://example.com/a b', title: 'Two\nlines' },
      { id: 'b', url: 'https://example.com/c\td ' },
    ];
    const source = { ...trip, stops: [stop('A', 1, 1, { note: 'n', links })] };
    const [only] = read(toKml(source)).trip.stops;
    expect(only.note).toBe('n');
    expect(only.links.map(({ url, title }) => [url, title])).toEqual([
      ['https://example.com/a%20b', 'Two lines'],
      ['https://example.com/cd', undefined],
    ]);
  });
});

describe('GPX from elsewhere', () => {
  const wpt = (name: string, lon: number) => `<wpt lat="1" lon="${lon}"><name>${name}</name></wpt>`;
  const rtept = (lon: number) => `<rtept lat="1" lon="${lon}"/>`;

  it('orders waypoints by the route that visits them', () => {
    const content = gpx(wpt('B', 2) + wpt('A', 1) + `<rte>${rtept(1)}${rtept(2)}</rte>`);
    expect(names(content)).toEqual(['A', 'B']);
  });

  it('uses route points when there are no waypoints', () => {
    const { trip } = read(gpx(`<rte><name>Way</name>${rtept(1)}${rtept(2)}${rtept(1)}</rte>`));
    expect(trip.name).toBe('Way');
    expect(trip.stops.map((item) => item.name)).toEqual(['Stop 1', 'Stop 2']);
    expect(trip.settings.roundTrip).toBe(true);
  });

  it('takes the ends of a track, and says so', () => {
    const points = [1, 2, 3].map((lon) => `<trkpt lat="1" lon="${lon}"><ele>5</ele></trkpt>`);
    const result = read(gpx(`<trk><trkseg>${points.join('')}</trkseg></trk>`), 'ride');
    expect(result.trip.name).toBe('ride');
    expect(result.trip.stops.map((item) => item.location.lng)).toEqual([1, 3]);
    expect(result.warnings[0]).toContain('only its ends');
  });

  it('makes a looping track a round trip to its farthest point', () => {
    const points = [1, 2, 3, 2, 1].map((lon) => `<trkpt lat="1" lon="${lon}"/>`);
    const { trip } = read(gpx(`<trk><trkseg>${points.join('')}</trkseg></trk>`));
    expect(trip.stops.map((item) => item.location.lng)).toEqual([1, 3]);
    expect(trip.settings.roundTrip).toBe(true);
  });

  it('reads a namespace prefix, comments and character references', () => {
    const content =
      '\uFEFF<?xml version="1.0"?><!-- x --><g:gpx xmlns:g="u"><g:wpt lat="1" lon="2">' +
      '<g:name>&#65;&#x42; &unknown;</g:name></g:wpt></g:gpx>';
    expect(names(content)).toEqual(['AB &unknown;']);
  });
});

describe('KML from elsewhere', () => {
  const placemark = (name: string, body: string) =>
    `<Placemark><name>${name}</name>${body}</Placemark>`;
  const at = (lng: number) => `<Point><coordinates> ${lng},1,0 </coordinates></Point>`;

  it('reads placemarks in folders and turns HTML descriptions into text and links', () => {
    const html =
      '<description><![CDATA[<img src="x" onerror="alert(1)">Nice<br>place &amp; all ' +
      '<a href="https://example.com/a">site</a><script>x()</script>]]></description>';
    const { trip } = read(
      kml(
        `<name>Map</name><Folder>${placemark('A', html + at(1))}</Folder>${placemark('B', at(2))}`,
      ),
    );
    expect(trip.name).toBe('Map');
    expect(trip.stops.map((item) => item.name)).toEqual(['A', 'B']);
    expect(trip.stops[0].note).toBe('Nice\nplace & all sitex()');
    expect(trip.stops[0].links.map((item) => item.url)).toEqual(['https://example.com/a']);
  });

  it('takes the ends of a line or a gx:Track when there are no places', () => {
    const line = '<LineString><coordinates>1,1 2,1\n3,1</coordinates></LineString>';
    expect(names(kml(placemark('r', line)))).toEqual(['Start', 'End']);
    const track = '<gx:Track><gx:coord>1 1 0</gx:coord><gx:coord>2 1 0</gx:coord></gx:Track>';
    expect(names(kml(placemark('r', track)))).toEqual(['Start', 'End']);
  });
});

describe('untrusted files', () => {
  const wpt = (body: string, attributes = 'lat="1" lon="2"') => `<wpt ${attributes}>${body}</wpt>`;
  const error = (content: string) => {
    expect(() => read(content)).toThrow(TripDataError);
    try {
      read(content);
      return '';
    } catch (caught) {
      return (caught as Error).message;
    }
  };

  it.each([
    ['', 'no XML'],
    ['hello', 'outside its tags'],
    ['<gpx>', 'cut off'],
    ['<gpx><wpt', 'cut off'],
    ['<gpx><!-- ', 'cut off'],
    ['<gpx></kml>', 'do not match'],
    ['<gpx/><gpx/>', 'more than one root'],
    ['<gpx a=1></gpx>', 'broken tag'],
    ['<!DOCTYPE gpx [<!ENTITY a "aaaa">]><gpx>&a;</gpx>', 'document type'],
    [`<gpx>${'<a>'.repeat(200)}`, 'nested too deeply'],
    ['<html></html>', 'not a GPX or KML'],
    [gpx(''), 'no places'],
    [gpx(wpt('', 'lat="91" lon="2"')), 'no places'],
  ])('rejects %#', (content, message) => {
    expect(error(content)).toContain(message);
  });

  it('skips bad positions and unsafe links, and cuts long text', () => {
    const result = read(
      gpx(
        wpt(
          `<name>${'x'.repeat(199)}😀</name><desc>${'n'.repeat(30_000)}</desc>` +
            '<link href="javascript:alert(1)"/><link href="data:text/html,x"/>' +
            '<link href="https://ok.example"><text>ok</text></link>',
        ) +
          wpt('', 'lat="" lon="2"') +
          wpt('', 'lat="1" lon="1e999"'),
      ),
    );
    const [only] = result.trip.stops;
    expect(result.trip.stops).toHaveLength(1);
    expect(only.name).toBe('x'.repeat(199));
    expect(only.note).toHaveLength(20_000);
    expect(only.links.map((item) => item.url)).toEqual(['https://ok.example']);
    expect(result.warnings).toHaveLength(3);
  });

  it('stays fast on hostile input', () => {
    const started = Date.now();
    for (const content of [
      `<gpx ${'a="" '.repeat(100_000)}`,
      gpx(`<name>${'&a'.repeat(500_000)}</name>`),
      gpx(`<wpt lat="1" lon="2"><desc><![CDATA[${'<a '.repeat(100_000)}]]></desc></wpt>`),
      `<gpx${' '.repeat(1_000_000)}x`,
    ]) {
      try {
        read(content);
      } catch (caught) {
        expect(caught).toBeInstanceOf(TripDataError);
      }
    }
    expect(Date.now() - started).toBeLessThan(5000);
  });

  const timed = (content: string) => {
    const started = Date.now();
    const result = read(content);
    expect(Date.now() - started).toBeLessThan(5000);
    return result;
  };
  const point = '<Point><coordinates>1,1</coordinates></Point>';

  it('reads a Placemark once however many points it has', () => {
    const html = `<description><![CDATA[${'<br>x'.repeat(100_000)}]]></description>`;
    const { trip } = timed(
      kml(`<Placemark>${html}<MultiGeometry>${point.repeat(2000)}</MultiGeometry></Placemark>`),
    );
    expect(trip.stops).toHaveLength(2000);
    expect(trip.stops[0].note).not.toBe('');
    expect(trip.stops[1].note).toBe('');
  });

  it('stays fast with very many points directly in one Placemark', () => {
    // The name comes last, so that looking it up for each point would pass every point.
    const content = kml(`<Placemark>${point.repeat(50_000)}<name>N</name></Placemark>`);
    expect(timed(content).trip.stops).toHaveLength(50_000);
  });

  it('matches very many waypoints to a route quickly', () => {
    const at = (tag: string, i: number) => `<${tag} lat="1" lon="${i / 1000}"/>`;
    const order = Array.from({ length: 50_000 }, (_, i) => i);
    const content = gpx(
      order.map((i) => at('wpt', i)).join('') +
        `<rte>${order.map((i) => at('rtept', 49_999 - i)).join('')}</rte>`,
    );
    expect(timed(content).trip.stops[0].location.lng).toBe(49.999);
  });

  it.each([
    ['lines', `<description>${'https://a.example\n'.repeat(200_000)}</description>`],
    [
      'anchors',
      `<description><![CDATA[${'<a href="https://a.example">x</a>'.repeat(200_000)}]]></description>`,
    ],
  ])('limits the links of one stop, given as %s', (_, body) => {
    const { trip, warnings } = timed(kml(`<Placemark>${body}${point}</Placemark>`));
    expect(trip.stops[0].links).toHaveLength(MAX_IMPORT_LINKS);
    expect(warnings.length).toBeGreaterThan(0);
  });

  it('reads the encoding a file declares', () => {
    const latin = '<?xml version="1.0" encoding="ISO-8859-1"?><gpx>é</gpx>';
    expect(decodeRouteFile(Uint8Array.from(latin, (char) => char.charCodeAt(0)))).toBe(latin);
    const wide = new Uint8Array([0xff, 0xfe, 0x3c, 0, 0xe9, 0]);
    expect(decodeRouteFile(wide)).toBe('<é');
    expect(decodeRouteFile(new TextEncoder().encode('é'))).toBe('é');
  });
});
