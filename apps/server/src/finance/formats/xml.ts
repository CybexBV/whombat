/**
 * XML for Finance's file formats (UBL invoices, CAMT.053 statements, XAF audit files): a small tree read with
 * htmlparser2 in XML mode, compared by local names so a file's namespace prefixes don't matter, with the path of an
 * element for evidence ("this amount came from here").
 *
 * The files come from outside, so the reader is strict where a forgiving parser would guess: a DOCTYPE or an entity
 * declaration is refused before anything is read (no entity expansion, nothing fetched), and badly nested or unclosed
 * tags, text outside the root or a second root make the file malformed rather than silently repaired. The tree is built
 * in the same pass that checks the nesting, so a large audit file is read once.
 */

import { FINANCE_DOCUMENT_MAX_BYTES } from '@whombat/core';
import { Parser } from 'htmlparser2';

export class XmlError extends Error {
  constructor(readonly code: 'doctype' | 'malformed' | 'empty' | 'too_large' | 'too_deep') {
    super(`xml ${code}`);
    this.name = 'XmlError';
  }
}

export interface XmlElement {
  /** The name as written, prefix included (`cbc:ID`). */
  name: string;
  /** The name without its prefix (`ID`). */
  local: string;
  attributes: Record<string, string>;
  children: XmlElement[];
  /** The element's own text, CDATA included; its children's text is theirs. */
  text: string;
  parent: XmlElement | null;
}

const MAX_DEPTH = 200;
/**
 * The most elements one file may have. Each becomes an object in the server's memory, so a file of millions of tiny
 * elements is refused before it fills it. A real audit file at the 50 MB size limit has about 1.7 million (some 30
 * bytes an element), so a year's books fit under it.
 */
export const XML_MAX_ELEMENTS = 2_000_000;

/** The name without its namespace prefix. */
export function localName(name: string): string {
  const colon = name.indexOf(':');
  return colon >= 0 ? name.slice(colon + 1) : name;
}

const UTF16LE_DECODER = new TextDecoder('utf-16le');
const UTF16BE_DECODER = new TextDecoder('utf-16be');
const LATIN1_DECODER = new TextDecoder('latin1');
const WIN1252_DECODER = new TextDecoder('windows-1252');
const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });

/**
 * Bytes as text: UTF-8 (or UTF-16 with its byte-order mark), or Windows-1252 when the declaration names a Latin
 * encoding or the bytes aren't valid UTF-8, as older Dutch accounting exports are.
 */
export function decodeXmlBytes(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return UTF16LE_DECODER.decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return UTF16BE_DECODER.decode(bytes.subarray(2));
  const head = LATIN1_DECODER.decode(bytes.subarray(0, 200));
  const declared = /^\s*<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i.exec(head)?.[1]?.toLowerCase();
  if (declared && /^(iso-?8859-1|iso-?8859-15|latin-?1|windows-1252|cp1252)$/.test(declared)) {
    return WIN1252_DECODER.decode(bytes);
  }
  try {
    return UTF8_FATAL_DECODER.decode(bytes);
  } catch {
    return WIN1252_DECODER.decode(bytes);
  }
}

/** A parser that refuses a closing tag that doesn't close the element open last (htmlparser2 would repair it). */
class StrictParser extends Parser {
  readonly source: string;
  readonly open: string[];
  ending = false;
  constructor(source: string, open: string[], handler: ConstructorParameters<typeof Parser>[0]) {
    super(handler, { xmlMode: true, decodeEntities: true });
    this.source = source;
    this.open = open;
  }
  override onclosetag(start: number, endIndex: number): void {
    if (this.open[this.open.length - 1] !== this.source.slice(start, endIndex).trim())
      throw new XmlError('malformed');
    super.onclosetag(start, endIndex);
  }
  override onend(): void {
    this.ending = true;
    super.onend();
  }
}

/** The root element of an XML document; throws `XmlError` for anything that isn't one well-formed document. */
export function parseXml(
  input: string | Uint8Array,
  options: { maxBytes?: number; maxElements?: number } = {},
): XmlElement {
  const maxBytes = options.maxBytes ?? FINANCE_DOCUMENT_MAX_BYTES;
  const maxElements = options.maxElements ?? XML_MAX_ELEMENTS;
  let elements = 0;
  if ((typeof input === 'string' ? input.length : input.byteLength) > maxBytes)
    throw new XmlError('too_large');
  let text = typeof input === 'string' ? input : decodeXmlBytes(input);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (!text.trim()) throw new XmlError('empty');
  // Declarations are refused before parsing: no entity is ever defined, let alone expanded.
  if (/<!DOCTYPE|<!ENTITY|<!ELEMENT|<!ATTLIST/i.test(text)) throw new XmlError('doctype');

  let root: XmlElement | null = null;
  const stack: XmlElement[] = [];
  const names: string[] = [];
  const parser: StrictParser = new StrictParser(text, names, {
    onopentag(name, attributes) {
      if (stack.length === 0 && root) throw new XmlError('malformed');
      if (stack.length >= MAX_DEPTH) throw new XmlError('too_deep');
      if (++elements > maxElements) throw new XmlError('too_large');
      const parent = stack[stack.length - 1] ?? null;
      const element: XmlElement = {
        name,
        local: localName(name),
        attributes,
        children: [],
        text: '',
        parent,
      };
      if (parent) parent.children.push(element);
      else root = element;
      stack.push(element);
      names.push(name);
    },
    onclosetag(name, implied) {
      // Implied closes are fine only for a self-closing tag; at the end of the text they mean it never closed.
      if (implied && (parser.ending || parser.source[parser.endIndex - 1] !== '/'))
        throw new XmlError('malformed');
      if (names[names.length - 1] !== name) throw new XmlError('malformed');
      stack.pop();
      names.pop();
    },
    ontext(data) {
      const element = stack[stack.length - 1];
      if (element) element.text += data;
      else if (data.trim()) throw new XmlError('malformed');
    },
    onprocessinginstruction(name) {
      if (name.startsWith('!')) throw new XmlError('doctype');
    },
  });
  parser.end(text);
  if (!root || stack.length > 0) throw new XmlError('malformed');
  return root;
}

// ---------------------------------------------------------------------------------------------------------------
// Finding things
// ---------------------------------------------------------------------------------------------------------------

/** An element's children, all or those with a local name. */
export function kids(element: XmlElement | null | undefined, local?: string): XmlElement[] {
  if (!element) return [];
  return local ? element.children.filter((c) => c.local === local) : element.children;
}

/** The first element down a path of local names (`kid(party, 'PartyName', 'Name')`). */
export function kid(element: XmlElement | null | undefined, ...path: string[]): XmlElement | null {
  let at: XmlElement | null | undefined = element;
  for (const step of path) {
    at = at?.children.find((c) => c.local === step);
    if (!at) return null;
  }
  return at ?? null;
}

/** Every element down a path of local names, each step taking all matches. */
export function kidsAt(element: XmlElement | null | undefined, ...path: string[]): XmlElement[] {
  let level: XmlElement[] = element ? [element] : [];
  for (const step of path) level = level.flatMap((e) => kids(e, step));
  return level;
}

/** An element's own text, trimmed; null when there is none. */
export function textOf(element: XmlElement | null | undefined): string | null {
  const text = element?.text.trim();
  return text ? text : null;
}

/** The text of the first element down a path. */
export function textAt(element: XmlElement | null | undefined, ...path: string[]): string | null {
  return textOf(kid(element, ...path));
}

/** An attribute by its local name. */
export function attr(element: XmlElement | null | undefined, local: string): string | null {
  if (!element) return null;
  const attrs = element.attributes;
  if (Object.hasOwn(attrs, local)) return attrs[local] as string;
  for (const name in attrs) {
    if (localName(name) === local) return attrs[name] as string;
  }
  return null;
}

/** Every element below with a local name, in document order. */
export function descendants(element: XmlElement | null | undefined, local: string): XmlElement[] {
  const found: XmlElement[] = [];
  const walk = (e: XmlElement) => {
    for (const c of e.children) {
      if (c.local === local) found.push(c);
      walk(c);
    }
  };
  if (element) walk(element);
  return found;
}

/**
 * Where an element is, for evidence: `/Invoice/cac:InvoiceLine[2]/cbc:LineExtensionAmount`, with a position where
 * siblings share the name. Long paths keep their end.
 */
export function pathOf(element: XmlElement, max = 300): string {
  const parts: string[] = [];
  for (let at: XmlElement | null = element; at; at = at.parent) {
    const siblings = at.parent ? at.parent.children.filter((c) => c.name === at?.name) : [at];
    parts.unshift(siblings.length > 1 ? `${at.name}[${siblings.indexOf(at) + 1}]` : at.name);
  }
  const path = `/${parts.join('/')}`;
  return path.length > max ? `…${path.slice(path.length - max + 1)}` : path;
}
