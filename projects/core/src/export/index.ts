// Owned by T09. GPX 1.1 and KML 2.2 files of a trip.
import type { Position } from '../model/geo';
import type { Stop, Trip } from '../model/trip';

export interface ExportOptions {
  /** The driven line, `[lng, lat]`. Without it the files hold the stops only. */
  readonly geometry?: readonly Position[];
}

export const GPX_MIME_TYPE = 'application/gpx+xml';
export const KML_MIME_TYPE = 'application/vnd.google-earth.kml+xml';

/** Characters XML 1.0 cannot hold at all, escaped or not; lone surrogates included. */
const NOT_XML = /[^\t\n\r\x20-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu;

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
  // Parsers turn a literal carriage return into a line feed.
  '\r': '&#13;',
};

/** Makes text safe in XML element content and quoted attributes. */
export function escapeXml(value: string): string {
  return value.replace(NOT_XML, '').replace(/[&<>"'\r]/g, (char) => ENTITIES[char]);
}

const element = (name: string, text: string) =>
  text ? `<${name}>${escapeXml(text)}</${name}>` : '';

const document = (lines: readonly string[]) =>
  ['<?xml version="1.0" encoding="UTF-8"?>', ...lines, ''].join('\n');

/** The stops in driving order, back to the first on a round trip. */
const drivenStops = ({ stops, settings }: Trip): readonly Stop[] =>
  settings.roundTrip && stops.length > 1 ? [...stops, stops[0]] : stops;

/** GPX takes `xsd:decimal`, which has no exponents. */
const decimal = (value: number) => {
  const text = String(value);
  // Only numbers below a millionth print with one here; 15 places keep any that matter.
  return text.includes('e') ? value.toFixed(15).replace(/\.?0+$/, '') : text;
};

/** GPX longitudes run from -180 up to, but not including, 180. */
const gpxPoint = (tag: string, { lng, lat }: Stop['location'], content = '') =>
  `<${tag} lat="${decimal(lat)}" lon="${decimal(lng === 180 ? -180 : lng)}">${content}</${tag}>`;

/** Stops as waypoints and as a route; the driven line, if given, as a track. */
export function toGpx(trip: Trip, { geometry = [] }: ExportOptions = {}): string {
  // Child order is fixed by the schema.
  const waypoints = trip.stops.map((stop) =>
    gpxPoint(
      'wpt',
      stop.location,
      element('name', stop.name) +
        element('desc', stop.note) +
        stop.links
          .map(
            ({ url, title }) =>
              `<link href="${escapeXml(url)}">${element('text', title ?? '')}</link>`,
          )
          .join(''),
    ),
  );
  const route = drivenStops(trip).map((stop) =>
    gpxPoint('rtept', stop.location, element('name', stop.name)),
  );
  const track = geometry.map(([lng, lat]) => gpxPoint('trkpt', { lng, lat }));

  return document([
    '<gpx version="1.1" creator="Road Trip Planner" xmlns="http://www.topografix.com/GPX/1/1">',
    `<metadata>${element('name', trip.name)}</metadata>`,
    ...waypoints,
    ...(route.length ? [`<rte>${element('name', trip.name)}`, ...route, '</rte>'] : []),
    ...(track.length
      ? [`<trk>${element('name', trip.name)}<trkseg>`, ...track, '</trkseg></trk>']
      : []),
    '</gpx>',
  ]);
}

/** A link on a line of its own in a description, in a form importing can read back. */
function linkLine({ url, title }: Stop['links'][number]): string {
  // Browsers drop tabs and line breaks in an address, and encode other spaces.
  const address = url
    .replace(/[\t\r\n]/g, '')
    .trim()
    .replace(/\s/g, encodeURIComponent);
  const label = title?.replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ');
  return label ? `${label}: ${address}` : address;
}

const kmlPosition = ([lng, lat]: Position) => `${lng},${lat}`;

/** Stops as placemarks; the driven line, if given, as a path. */
export function toKml(trip: Trip, { geometry = [] }: ExportOptions = {}): string {
  const placemarks = trip.stops.map((stop) => {
    const description = [stop.note, ...stop.links.map(linkLine)].filter(Boolean).join('\n');
    const { lng, lat } = stop.location;
    return (
      `<Placemark>${element('name', stop.name)}${element('description', description)}` +
      `<Point><coordinates>${kmlPosition([lng, lat])}</coordinates></Point></Placemark>`
    );
  });
  const path = geometry.length
    ? [
        `<Placemark><name>Route</name><LineString><tessellate>1</tessellate><coordinates>`,
        ...geometry.map(kmlPosition),
        '</coordinates></LineString></Placemark>',
      ]
    : [];

  return document([
    '<kml xmlns="http://www.opengis.net/kml/2.2">',
    `<Document>${element('name', trip.name)}`,
    // KML has no notion of a round trip: said here so that importing the file keeps it.
    ...(trip.settings.roundTrip
      ? ['<ExtendedData><Data name="roadtrip:roundTrip"><value>true</value></Data></ExtendedData>']
      : []),
    ...placemarks,
    ...path,
    '</Document>',
    '</kml>',
  ]);
}

/** A download name from the trip name, safe on any file system. */
export function exportFileName(tripName: string, extension: 'gpx' | 'kml'): string {
  // Marks are part of their letters: vowel signs in many scripts, and accents written separately.
  const words = tripName.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-');
  // By code point, so that no character is cut in half.
  const slug = [...words].slice(0, 60).join('').replace(/^-|-$/g, '');
  return `${slug || 'trip'}.${extension}`;
}
