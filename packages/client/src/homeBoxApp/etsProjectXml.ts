/**
 * The small XML 1.0 subset used by project exports. Walk one element at a time on Hermes and the web,
 * without a DOM, a resolver, a document tree or a pattern that searches arbitrary text for address tags.
 * Any syntax we don't understand rejects the whole preview, even after the last group address.
 */
import { rejectEts } from './etsProjectProblem';

const DECLARATION =
  /^<\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(["'])1\.0\1(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(["'])(?:utf-8|UTF-8)\2)?(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(["'])(?:yes|no)\3)?[ \t\r\n]*\?>/;
const BAD_CHAR = /[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u;
const MAX_FIELD = 65_536;
const ENTITIES = new Map([
  ['&amp;', '&'],
  ['&lt;', '<'],
  ['&gt;', '>'],
  ['&apos;', "'"],
  ['&quot;', '"'],
]);

function unescapeXml(text: string): string {
  if (!text.includes('&')) return text;
  if (text.length > MAX_FIELD) rejectEts('too_big');
  return text.replace(/&(?:amp;|lt;|gt;|apos;|quot;|#(?:x[\da-fA-F]{1,6}|\d{1,7});)?/g, (entity) => {
    if (entity === '&') rejectEts();
    const literal = ENTITIES.get(entity);
    if (literal) return literal;
    const hex = entity[2] === 'x';
    const value = Number.parseInt(entity.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
    if (value > 0x10ffff) rejectEts();
    const char = String.fromCodePoint(value);
    if (BAD_CHAR.test(char)) rejectEts();
    return char;
  });
}

type OnElement = (path: readonly string[], attributes: ReadonlyMap<string, string>) => void;

export function scanEtsXml(source: string, onElement: OnElement) {
  const xml = source.replace(/^\uFEFF/, '');
  if (BAD_CHAR.test(xml)) rejectEts();
  const space = /[ \t\r\n]+/y;
  const name = /[A-Za-z_][\w.-]*/y;
  const path: string[] = [];
  let at = DECLARATION.exec(xml)?.[0].length ?? 0;
  let elements = 0;

  function take(token: RegExp) {
    token.lastIndex = at;
    const found = token.exec(xml)?.[0];
    if (found) at += found.length;
    return found;
  }

  while (at < xml.length) {
    if (xml[at] !== '<') {
      const next = xml.indexOf('<', at);
      const text = xml.slice(at, next === -1 ? xml.length : next);
      if (path.length === 0 && /[^ \t\r\n]/.test(text)) rejectEts();
      if (text.includes(']]>')) rejectEts();
      unescapeXml(text);
      at += text.length;
      continue;
    }
    if (xml.startsWith('<!--', at)) {
      const end = xml.indexOf('--', at + 4);
      if (end === -1 || xml[end + 2] !== '>') rejectEts();
      at = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', at)) {
      const end = xml.indexOf(']]>', at + 9);
      if (!path.length || end === -1) rejectEts();
      at = end + 3;
      continue;
    }
    // No DTDs, custom entities, processing instructions or external resources.
    if (xml[at + 1] === '!' || xml[at + 1] === '?') rejectEts('unsupported');
    if (xml.startsWith('</', at)) {
      at += 2;
      if (!path.length || take(name) !== path.pop()) rejectEts();
      take(space);
      if (xml[at++] !== '>') rejectEts();
      continue;
    }

    if (!path.length && elements) rejectEts();
    if (++elements > 100_000 || path.length >= 48) rejectEts('too_big');
    at++;
    const tag = take(name) ?? rejectEts();
    if (tag.length > 128) rejectEts('too_big');
    path.push(tag);
    const attrs = new Map<string, string>();
    while (take(space)) {
      if (xml[at] === '/' || xml[at] === '>') break;
      let key = take(name) ?? rejectEts();
      if (xml[at] === ':') {
        at++;
        key += `:${take(name) ?? rejectEts()}`;
        // Some exporters declare the standard schema namespaces. Do not follow schema links.
        if (path.length !== 1 || (key !== 'xmlns:xsi' && key !== 'xmlns:xsd')) rejectEts('unsupported');
      }
      if (key.length > 128 || attrs.size >= 128) rejectEts('too_big');
      if (attrs.has(key)) rejectEts();
      if (key === 'xmlns' && path.length !== 1) rejectEts('unsupported');
      take(space);
      if (xml[at++] !== '=') rejectEts();
      take(space);
      const quote = xml[at++];
      if (quote !== '"' && quote !== "'") rejectEts();
      const end = xml.indexOf(quote, at);
      if (end === -1) rejectEts();
      if (end - at > MAX_FIELD) rejectEts('too_big');
      const value = xml.slice(at, end);
      if (value.includes('<')) rejectEts();
      if (key === 'xmlns:xsi' && value !== 'http://www.w3.org/2001/XMLSchema-instance')
        rejectEts('unsupported');
      if (key === 'xmlns:xsd' && value !== 'http://www.w3.org/2001/XMLSchema') rejectEts('unsupported');
      attrs.set(key, unescapeXml(value));
      at = end + 1;
    }
    const empty = xml[at] === '/';
    if (empty) at++;
    if (xml[at++] !== '>') rejectEts();
    onElement(path, attrs);
    if (empty) path.pop();
  }
  if (!elements || path.length) rejectEts();
}
