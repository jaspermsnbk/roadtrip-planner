// Owned by T17. Reads GPX and KML files made by this app or elsewhere. They are untrusted.
import {
  createId,
  createStop,
  createTrip,
  haversineMeters,
  isWebUrl,
  type LngLat,
  type ReferenceLink,
  type Stop,
  type Trip,
} from '../model';
import { TRIP_LIMITS, TripDataError, parseTrip } from '../trip-file';
import { XmlError, parseXml, type XmlElement } from './xml';

/** Check a file's size against this before reading it. */
export const MAX_IMPORT_FILE_BYTES = 20_000_000;
/** Links kept on one stop: far more than a person adds, and it bounds what one file can produce. */
export const MAX_IMPORT_LINKS = 1000;
/** A GPX route with more points than this traces a line; its points are not places to stop. */
const MAX_ROUTE_STOPS = 100;
/** Ends of a line this close together make it a loop. */
const LOOP_METERS = 500;

export interface ImportedTrip {
  readonly trip: Trip;
  /** What was left out or changed, as sentences to show the user. */
  readonly warnings: readonly string[];
}

/** Text of a file, in the encoding its byte order mark or XML declaration names; else UTF-8. */
export function decodeRouteFile(bytes: Uint8Array): string {
  let label = 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) label = 'utf-16le';
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) label = 'utf-16be';
  else {
    const head = String.fromCharCode(...bytes.subarray(0, 200));
    const declared = /^(?:\xef\xbb\xbf)?<\?xml[^>]*?encoding=["']([\w.:-]+)["']/.exec(head)?.[1];
    // A file that reads as ASCII here is not UTF-16, whatever it says.
    if (declared && !/^utf-?16/i.test(declared)) label = declared;
  }
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

interface Place {
  readonly location: LngLat;
  readonly name: string;
  readonly note: string;
  readonly links: readonly ReferenceLink[];
}

/** What a file holds, before choosing the stops. */
interface Contents {
  name: string;
  /** Stated by the file, or evident from its route. */
  roundTrip: boolean;
  places: Place[];
  /** An ordered GPX route: its points, in driving order. */
  route: Place[];
  /** Recorded or drawn lines, joined. */
  line: LngLat[];
}

/** Counts what had to be left out. */
interface Skipped {
  points: number;
  links: number;
  extraLinks: number;
  shortened: boolean;
}

const child = (element: XmlElement, name: string) =>
  element.children.find((item) => item.name === name);
const children = (element: XmlElement, name: string) =>
  element.children.filter((item) => item.name === name);
const textOf = (element: XmlElement, name: string) => child(element, name)?.text.trim() ?? '';

function cut(value: string, max: number, skipped: Skipped): string {
  if (value.length <= max) return value;
  skipped.shortened = true;
  // Not through the middle of a surrogate pair.
  const last = value.charCodeAt(max - 1);
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

function point(lng: string | undefined, lat: string | undefined, skipped: Skipped): LngLat | null {
  const result = { lng: Number(lng?.trim() || NaN), lat: Number(lat?.trim() || NaN) };
  if (Math.abs(result.lng) <= 180 && Math.abs(result.lat) <= 90) return result;
  skipped.points++;
  return null;
}

function link(url: string, title: string, skipped: Skipped): ReferenceLink | null {
  const address = url.trim();
  if (address.length > TRIP_LIMITS.url || !/^https?:\/\//i.test(address) || !isWebUrl(address)) {
    skipped.links++;
    return null;
  }
  const label = cut(title.trim(), TRIP_LIMITS.title, skipped);
  return { id: createId(), url: address, ...(label ? { title: label } : {}) };
}

function capLinks(links: (ReferenceLink | null)[], skipped: Skipped): ReferenceLink[] {
  const valid = links.filter((item) => item !== null);
  skipped.extraLinks += Math.max(0, valid.length - MAX_IMPORT_LINKS);
  return valid.slice(0, MAX_IMPORT_LINKS);
}

/**
 * Plain text from the HTML that map tools put in descriptions, and the web addresses it linked to.
 * The result is only ever shown as text.
 */
function fromHtml(html: string): { text: string; urls: string[] } {
  const urls: string[] = [];
  const text = html
    .replace(/<([^<>]*)>/g, (_, tag: string) => {
      const href = /^a\s[^]*?\bhref=(?:"([^"]*)"|'([^']*)')/i.exec(tag);
      const url = (href?.[1] ?? href?.[2])?.replace(/&amp;/g, '&');
      if (url && /^https?:/i.test(url)) urls.push(url);
      return /^(br\b|\/(p|div|li|tr|h\d)\b)/i.test(tag) ? '\n' : '';
    })
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .trim();
  return { text, urls };
}

function description(element: XmlElement | undefined): { text: string; urls: string[] } {
  if (!element) return { text: '', urls: [] };
  return element.cdata ? fromHtml(element.text) : { text: element.text.trim(), urls: [] };
}

function gpxPlace(element: XmlElement, skipped: Skipped): Place | null {
  const location = point(element.attributes.get('lon'), element.attributes.get('lat'), skipped);
  if (!location) return null;
  const { text, urls } = description(child(element, 'desc') ?? child(element, 'cmt'));
  const links = children(element, 'link').map((item) =>
    link(item.attributes.get('href') ?? '', textOf(item, 'text'), skipped),
  );
  return {
    location,
    name: textOf(element, 'name'),
    note: text,
    links: capLinks(links.concat(urls.map((url) => link(url, '', skipped))), skipped),
  };
}

function readGpx(root: XmlElement, skipped: Skipped): Contents {
  const places = (elements: XmlElement[]) =>
    elements.map((element) => gpxPlace(element, skipped)).filter((place) => place !== null);
  const routes = children(root, 'rte');
  const tracks = children(root, 'trk');
  const metadata = child(root, 'metadata');
  const line: LngLat[] = [];
  for (const track of tracks) {
    for (const segment of children(track, 'trkseg')) {
      for (const element of children(segment, 'trkpt')) {
        const at = point(element.attributes.get('lon'), element.attributes.get('lat'), skipped);
        if (at) line.push(at);
      }
    }
  }
  return {
    name:
      (metadata && textOf(metadata, 'name')) ||
      // GPX 1.0 has the name on the root.
      textOf(root, 'name') ||
      [...routes, ...tracks].map((item) => textOf(item, 'name')).find(Boolean) ||
      '',
    roundTrip: false,
    places: places(children(root, 'wpt')),
    route: places(routes.flatMap((route) => children(route, 'rtept'))),
    line,
  };
}

/** Turns trailing `url` or `title: url` lines of a description, as the app writes them, into links. */
function withLinks(note: string, urls: readonly string[], skipped: Skipped) {
  const lines = note.split('\n');
  const found: (ReferenceLink | null)[] = [];
  // Lines past the limit stay in the note.
  while (lines.length && found.length < MAX_IMPORT_LINKS) {
    const match = /^(?:(.*): )?(https?:\/\/\S+)$/i.exec(lines[lines.length - 1]);
    if (!match || match[2].length > TRIP_LIMITS.url || !isWebUrl(match[2])) break;
    found.push(link(match[2], match[1] ?? '', skipped));
    lines.pop();
  }
  found.reverse();
  for (const url of urls) found.push(link(url, '', skipped));
  return { note: lines.join('\n').trim(), links: capLinks(found, skipped) };
}

function readKml(root: XmlElement, skipped: Skipped): Contents {
  const contents: Contents = {
    name: '',
    roundTrip: false,
    places: [],
    route: [],
    line: [],
  };
  const addLine = (lng: string, lat: string) => {
    const at = point(lng, lat, skipped);
    if (at) contents.line.push(at);
  };

  /** What the points of one Placemark share, read when the first of them asks. */
  const details = (placemark: XmlElement) => {
    let read: Omit<Place, 'location'> | undefined;
    let used = false;
    return (): Omit<Place, 'location'> => {
      if (!read) {
        const { text, urls } = description(child(placemark, 'description'));
        read = { name: textOf(placemark, 'name'), ...withLinks(text, urls, skipped) };
      }
      // The note and links go to the first point only: repeating them would let a small file
      // grow without bound.
      const result = used ? { name: read.name, note: '', links: [] } : read;
      used = true;
      return result;
    };
  };

  const geometry = (element: XmlElement, detail: ReturnType<typeof details>) => {
    if (element.name === 'Point') {
      const [lng, lat] = textOf(element, 'coordinates').split(',');
      const location = point(lng, lat, skipped);
      if (location) contents.places.push({ location, ...detail() });
    } else if (element.name === 'LineString') {
      for (const position of textOf(element, 'coordinates').split(/\s+/).filter(Boolean)) {
        const [lng, lat] = position.split(',');
        addLine(lng, lat);
      }
    } else if (element.name === 'gx:Track') {
      for (const coord of children(element, 'gx:coord')) {
        const [lng, lat] = coord.text.trim().split(/\s+/);
        addLine(lng, lat);
      }
    } else if (element.name === 'MultiGeometry' || element.name === 'gx:MultiTrack') {
      for (const item of element.children) geometry(item, detail);
    }
  };

  const walk = (element: XmlElement) => {
    if (element.name === 'Placemark') {
      const detail = details(element);
      for (const item of element.children) geometry(item, detail);
      return;
    }
    if (element.name === 'Document' || element.name === 'Folder') {
      contents.name ||= textOf(element, 'name');
      const data = child(element, 'ExtendedData');
      contents.roundTrip ||= !!data?.children.some(
        (item) =>
          item.attributes.get('name') === 'roadtrip:roundTrip' && textOf(item, 'value') === 'true',
      );
    }
    element.children.forEach(walk);
  };
  walk(root);
  return contents;
}

const samePlace = (a: LngLat, b: LngLat) => haversineMeters(a, b) < 1;

/** Equal for points within about a meter. */
const placeKey = ({ lat, lng }: LngLat) =>
  `${lat.toFixed(5)},${(lng === 180 ? -180 : lng).toFixed(5)}`;

/** Hands out each place once, by key, in file order. */
function queues(places: readonly Place[], keyOf: (place: Place) => string, used: Set<Place>) {
  const byKey = new Map<string, { items: Place[]; next: number }>();
  for (const place of places) {
    const key = keyOf(place);
    const queue = byKey.get(key);
    if (queue) queue.items.push(place);
    else byKey.set(key, { items: [place], next: 0 });
  }
  return (key: string): Place | undefined => {
    const queue = byKey.get(key);
    while (queue && queue.next < queue.items.length && used.has(queue.items[queue.next])) {
      queue.next++;
    }
    return queue?.items[queue.next];
  };
}

/**
 * Waypoints in the order a route visits them, when the two list the same places (and the route may
 * return to the start); otherwise null. Files often hold waypoints in no particular order.
 */
function inRouteOrder(places: readonly Place[], route: readonly Place[]) {
  const loops =
    route.length === places.length + 1 &&
    samePlace(route[0].location, route[route.length - 1].location);
  if (!loops && route.length !== places.length) return null;
  const used = new Set<Place>();
  const named = (place: Place) => `${placeKey(place.location)} ${place.name}`;
  const sameName = queues(places, named, used);
  const anyName = queues(places, (place) => placeKey(place.location), used);
  const ordered: Place[] = [];
  for (const visit of route.slice(0, places.length)) {
    const match = sameName(named(visit)) ?? anyName(placeKey(visit.location));
    if (!match) return null;
    used.add(match);
    ordered.push(match);
  }
  return { stops: ordered, roundTrip: loops };
}

/** The ends of a line, or for a loop its start and the point farthest from it. */
function ends(line: readonly LngLat[]): { stops: Place[]; roundTrip: boolean } {
  const place = (location: LngLat, name: string): Place => ({
    location,
    name,
    note: '',
    links: [],
  });
  const [first, last] = [line[0], line[line.length - 1]];
  if (line.length > 2 && haversineMeters(first, last) < LOOP_METERS) {
    let far = first;
    let distance = 0;
    for (const at of line) {
      const next = haversineMeters(first, at);
      if (next > distance) [far, distance] = [at, next];
    }
    if (distance >= LOOP_METERS) {
      return { stops: [place(first, 'Start'), place(far, 'Farthest point')], roundTrip: true };
    }
  }
  const stops = [place(first, 'Start')];
  if (line.length > 1) stops.push(place(last, 'End'));
  return { stops, roundTrip: false };
}

function choose(contents: Contents, warnings: string[]): { stops: Place[]; roundTrip: boolean } {
  const { places, route, line, roundTrip } = contents;
  if (places.length) {
    const ordered = route.length ? inRouteOrder(places, route) : null;
    return ordered
      ? { stops: ordered.stops, roundTrip: roundTrip || ordered.roundTrip }
      : { stops: places, roundTrip };
  }
  if (route.length && route.length <= MAX_ROUTE_STOPS) {
    const loops = route.length > 2 && samePlace(route[0].location, route.at(-1)!.location);
    return { stops: loops ? route.slice(0, -1) : route, roundTrip: loops };
  }
  const path = line.length ? line : route.map(({ location }) => location);
  if (!path.length) return { stops: [], roundTrip: false };
  warnings.push(
    'The file has a line but no places, so only its ends became stops. The route between them is worked out again and may differ.',
  );
  return ends(path);
}

/**
 * Turns a GPX or KML file into a new trip with default settings. `now` is ISO 8601; `fallbackName`
 * names a trip whose file has none. Throws `TripDataError` with a message fit to show the user.
 */
export function parseRouteFile(
  content: string,
  { now, fallbackName = '' }: { now: string; fallbackName?: string },
): ImportedTrip {
  if (content.length > MAX_IMPORT_FILE_BYTES) {
    throw new TripDataError('This file is too large to import (the limit is 20 MB).');
  }
  let root: XmlElement;
  try {
    root = parseXml(content);
  } catch (error) {
    if (!(error instanceof XmlError)) throw error;
    throw new TripDataError(`This file could not be read: ${error.message}.`);
  }
  if (root.name !== 'gpx' && root.name !== 'kml') {
    throw new TripDataError('This file is not a GPX or KML file.');
  }

  const skipped: Skipped = { points: 0, links: 0, extraLinks: 0, shortened: false };
  const contents = (root.name === 'gpx' ? readGpx : readKml)(root, skipped);
  const warnings: string[] = [];
  const { stops: places, roundTrip } = choose(contents, warnings);
  if (!places.length) {
    throw new TripDataError('This file has no places or routes to import.');
  }
  const stops: Stop[] = places.map((place, index) =>
    createStop({
      name: cut(place.name || `Stop ${index + 1}`, TRIP_LIMITS.name, skipped),
      location: place.location,
      note: cut(place.note, TRIP_LIMITS.note, skipped),
      links: place.links,
    }),
  );
  const name = contents.name.trim() || fallbackName.trim() || 'Imported trip';
  const trip = createTrip({
    now,
    name: cut(name, TRIP_LIMITS.name, skipped),
    stops,
    settings: { roundTrip },
  });

  if (skipped.points) warnings.push(`Points without a valid position: ${skipped.points} skipped.`);
  if (skipped.links) warnings.push(`Links that are not web addresses: ${skipped.links} skipped.`);
  if (skipped.extraLinks) {
    warnings.push(`Links over ${MAX_IMPORT_LINKS} on one stop: ${skipped.extraLinks} skipped.`);
  }
  if (skipped.shortened) warnings.push('Some long text was shortened.');
  return { trip: parseTrip(trip), warnings };
}
