// Minimal, zero-dependency, linear-time XML tree parser and encoder for Sonos UPnP, SOAP, GENA and DIDL-Lite payloads.
// Never expands DOCTYPE/external entities and caps input size and nesting depth so malformed LAN replies stay safe.

export interface XmlElement {
  name: string;
  localName: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
}

const MAX_XML_CHARS = 512 * 1024;
const MAX_XML_DEPTH = 64;

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};

/** Returns the local name of an XML tag or attribute, stripping any namespace prefix (`s:Envelope` -> `Envelope`). */
export function localNameOf(name: string): string {
  const colon = name.indexOf(':');
  return colon >= 0 ? name.slice(colon + 1) : name;
}

/** Decodes XML character and named entities in one pass (never double-decoding). */
export function decodeXmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (full, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return isValidXmlCodePoint(code) ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return isValidXmlCodePoint(code) ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[entity] ?? full;
  });
}

function isValidXmlCodePoint(code: number): boolean {
  return Number.isInteger(code) && code >= 0x09 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
}

/** Escapes text for safe inclusion in an XML element body or double-quoted attribute value. */
export function escapeXml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function isWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

function isNameChar(code: number): boolean {
  return (
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    (code >= 0x30 && code <= 0x39) || // 0-9
    code === 0x5f || // _
    code === 0x2d || // -
    code === 0x2e || // .
    code === 0x3a // :
  );
}

/**
 * Parses an XML document into its root `XmlElement`, or returns `null` if the input is empty, oversized,
 * nested past the depth cap, or structurally invalid.
 */
export function parseXml(raw: string): XmlElement | null {
  if (!raw || raw.length > MAX_XML_CHARS) return null;
  let pos = raw.charCodeAt(0) === 0xfeff ? 1 : 0;
  const len = raw.length;
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;

  const skipWs = (): void => {
    while (pos < len && isWhitespace(raw.charCodeAt(pos))) pos++;
  };

  const readName = (): string => {
    const start = pos;
    while (pos < len && isNameChar(raw.charCodeAt(pos))) pos++;
    return raw.slice(start, pos);
  };

  while (pos < len) {
    const lt = raw.indexOf('<', pos);
    if (lt < 0) {
      if (stack.length > 0) {
        const current = stack[stack.length - 1] as XmlElement;
        current.text += decodeXmlEntities(raw.slice(pos));
      }
      break;
    }

    if (lt > pos && stack.length > 0) {
      const current = stack[stack.length - 1] as XmlElement;
      current.text += decodeXmlEntities(raw.slice(pos, lt));
    }
    pos = lt;

    // Comment <!-- ... -->
    if (raw.startsWith('<!--', pos)) {
      const end = raw.indexOf('-->', pos + 4);
      if (end < 0) return null;
      pos = end + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (raw.startsWith('<![CDATA[', pos)) {
      const end = raw.indexOf(']]>', pos + 9);
      if (end < 0) return null;
      if (stack.length > 0) {
        const current = stack[stack.length - 1] as XmlElement;
        current.text += raw.slice(pos + 9, end);
      }
      pos = end + 3;
      continue;
    }

    // Processing instruction <? ... ?>
    if (raw.startsWith('<?', pos)) {
      const end = raw.indexOf('?>', pos + 2);
      if (end < 0) return null;
      pos = end + 2;
      continue;
    }

    // Declaration / DOCTYPE <! ... > (ignored without entity expansion)
    if (raw.startsWith('<!', pos)) {
      let depth = 1;
      pos += 2;
      while (pos < len && depth > 0) {
        const ch = raw.charCodeAt(pos);
        if (ch === 0x3c) depth++;
        else if (ch === 0x3e) depth--;
        pos++;
      }
      if (depth !== 0) return null;
      continue;
    }

    // Closing tag </name>
    if (raw.startsWith('</', pos)) {
      pos += 2;
      skipWs();
      const closeName = readName();
      skipWs();
      if (pos >= len || raw.charCodeAt(pos) !== 0x3e) return null;
      pos++;
      const top = stack.pop();
      if (!top || top.name !== closeName) return null;
      continue;
    }

    // Opening tag <name attr="value" ...> or <name ... />
    pos++;
    const tagName = readName();
    if (!tagName) return null;
    if (stack.length >= MAX_XML_DEPTH) return null;

    const attrs: Record<string, string> = {};
    let selfClosing = false;

    for (;;) {
      skipWs();
      if (pos >= len) return null;
      const ch = raw.charCodeAt(pos);
      if (ch === 0x3e) {
        pos++;
        break;
      }
      if (ch === 0x2f && pos + 1 < len && raw.charCodeAt(pos + 1) === 0x3e) {
        pos += 2;
        selfClosing = true;
        break;
      }
      const attrName = readName();
      if (!attrName) return null;
      skipWs();
      if (pos >= len || raw.charCodeAt(pos) !== 0x3d) return null;
      pos++;
      skipWs();
      if (pos >= len) return null;
      const quote = raw.charCodeAt(pos);
      let attrVal = '';
      if (quote === 0x22 || quote === 0x27) {
        pos++;
        const valStart = pos;
        const valEnd = raw.indexOf(String.fromCharCode(quote), pos);
        if (valEnd < 0) return null;
        attrVal = decodeXmlEntities(raw.slice(valStart, valEnd));
        pos = valEnd + 1;
      } else {
        const valStart = pos;
        while (
          pos < len &&
          !isWhitespace(raw.charCodeAt(pos)) &&
          raw.charCodeAt(pos) !== 0x3e &&
          raw.charCodeAt(pos) !== 0x2f
        ) {
          pos++;
        }
        attrVal = decodeXmlEntities(raw.slice(valStart, pos));
      }
      attrs[attrName] = attrVal;
    }

    const elem: XmlElement = {
      name: tagName,
      localName: localNameOf(tagName),
      attrs,
      children: [],
      text: '',
    };

    if (stack.length > 0) {
      (stack[stack.length - 1] as XmlElement).children.push(elem);
    } else if (root === null) {
      root = elem;
    } else {
      return null;
    }

    if (!selfClosing) {
      stack.push(elem);
    }
  }

  return stack.length === 0 ? root : null;
}

/** Returns the first direct child element matching `localName`. */
export function childElement(node: XmlElement, localName: string): XmlElement | null {
  return node.children.find((c) => c.localName === localName) ?? null;
}

/** Returns all direct child elements matching `localName`. */
export function childElements(node: XmlElement, localName: string): XmlElement[] {
  return node.children.filter((c) => c.localName === localName);
}

/** Depth-first search for the first element (including `node` itself) matching `localName`. */
export function findDescendant(node: XmlElement, localName: string): XmlElement | null {
  if (node.localName === localName) return node;
  for (const child of node.children) {
    const found = findDescendant(child, localName);
    if (found) return found;
  }
  return null;
}

/** Returns trimmed direct child text, or `null` if missing or blank. */
export function childText(node: XmlElement, localName: string): string | null {
  const child = childElement(node, localName);
  if (!child) return null;
  const trimmed = child.text.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Returns raw (untrimmed) direct child text, or `null` if missing. */
export function childRawText(node: XmlElement, localName: string): string | null {
  const child = childElement(node, localName);
  return child ? child.text : null;
}

/** Reads an attribute by exact name or local name (namespace-prefix-insensitive). */
export function attr(node: XmlElement, name: string): string | null {
  if (Object.hasOwn(node.attrs, name)) return node.attrs[name] ?? null;
  for (const [k, v] of Object.entries(node.attrs)) {
    if (localNameOf(k) === name) return v;
  }
  return null;
}
