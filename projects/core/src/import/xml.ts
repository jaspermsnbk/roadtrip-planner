/**
 * A small XML reader for untrusted GPX and KML. It never fetches anything and expands only the
 * five built-in entities and character references: a DOCTYPE, the way to define others, is refused.
 * Each input character is scanned a bounded number of times, and depth and size are capped.
 */
export interface XmlElement {
  /** Without the root element's namespace prefix, so `gpx:wpt` in a `gpx:gpx` file is `wpt`. */
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly children: XmlElement[];
  text: string;
  /** Some of the text came from a CDATA section, where KML files keep HTML. */
  cdata: boolean;
}

export class XmlError extends Error {
  override readonly name = 'XmlError';
}

const MAX_DEPTH = 100;
const MAX_ELEMENTS = 1_000_000;

const NAMED: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
]);

function reference(match: string, body: string): string {
  if (body[0] !== '#') return NAMED.get(body) ?? match;
  const code = Number(body[1] === 'x' ? `0x${body.slice(2)}` : body.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : match;
}

/** Line endings are normalized first, so that only `&#13;` yields a carriage return. */
const newlines = (value: string) => value.replace(/\r\n?/g, '\n');
const decode = (value: string) =>
  newlines(value).replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, reference);

const NAME = /[^\s/>="'<]+/y;
const ATTRIBUTE = /\s+([^\s/>="'<]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
const TAG_END = /\s*(\/?)>/y;
const CLOSING = /<\/([^\s/>="'<]+)\s*>/y;

function at(pattern: RegExp, source: string, index: number): RegExpExecArray | null {
  pattern.lastIndex = index;
  return pattern.exec(source);
}

/** Returns the root element. Throws `XmlError` for anything that is not well-formed enough. */
export function parseXml(source: string): XmlElement {
  const open: { element: XmlElement; tag: string }[] = [];
  let root: XmlElement | null = null;
  let prefix = '';
  let count = 0;
  let position = source.charCodeAt(0) === 0xfeff ? 1 : 0;

  const after = (end: string, from: number) => {
    const index = source.indexOf(end, from);
    if (index < 0) throw new XmlError('it is cut off');
    return index;
  };

  while (position < source.length) {
    let tagStart = source.indexOf('<', position);
    if (tagStart < 0) tagStart = source.length;
    if (tagStart > position) {
      const text = source.slice(position, tagStart);
      const parent = open.at(-1)?.element;
      if (parent) parent.text += decode(text);
      else if (text.trim()) throw new XmlError('it has text outside its tags');
      position = tagStart;
      continue;
    }

    if (source.startsWith('<!--', position)) {
      position = after('-->', position + 4) + 3;
    } else if (source.startsWith('<![CDATA[', position)) {
      const end = after(']]>', position + 9);
      const parent = open.at(-1)?.element;
      if (!parent) throw new XmlError('it has text outside its tags');
      parent.text += newlines(source.slice(position + 9, end));
      parent.cdata = true;
      position = end + 3;
    } else if (source.startsWith('<?', position)) {
      position = after('?>', position + 2) + 2;
    } else if (source.startsWith('<!', position)) {
      throw new XmlError('it has a document type declaration, which is not accepted');
    } else if (source.startsWith('</', position)) {
      const closing = at(CLOSING, source, position);
      if (!closing || open.pop()?.tag !== closing[1]) throw new XmlError('its tags do not match');
      position = CLOSING.lastIndex;
    } else {
      const tag = at(NAME, source, position + 1)?.[0];
      if (!tag) throw new XmlError('it has a broken tag');
      let index = NAME.lastIndex;
      const attributes = new Map<string, string>();
      for (let found; (found = at(ATTRIBUTE, source, index)); index = ATTRIBUTE.lastIndex) {
        attributes.set(found[1], decode(found[2] ?? found[3]));
      }
      const end = at(TAG_END, source, index);
      if (!end)
        throw new XmlError(source.includes('>', index) ? 'it has a broken tag' : 'it is cut off');
      position = TAG_END.lastIndex;

      if (!root) prefix = tag.slice(0, tag.indexOf(':') + 1);
      else if (!open.length) throw new XmlError('it has more than one root element');
      if (++count > MAX_ELEMENTS) throw new XmlError('it has too many elements');
      const element: XmlElement = {
        name: tag.startsWith(prefix) ? tag.slice(prefix.length) : tag,
        attributes,
        children: [],
        text: '',
        cdata: false,
      };
      root ??= element;
      open.at(-1)?.element.children.push(element);
      if (!end[1]) {
        if (open.length >= MAX_DEPTH) throw new XmlError('it is nested too deeply');
        open.push({ element, tag });
      }
    }
  }
  if (!root) throw new XmlError('it has no XML in it');
  if (open.length) throw new XmlError('it is cut off');
  return root;
}
