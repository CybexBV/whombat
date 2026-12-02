import { describe, expect, it } from 'vitest';
import { attr, decodeXmlBytes, descendants, kid, kidsAt, parseXml, pathOf, textAt, XmlError } from './xml';

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error instanceof XmlError ? error.code : 'other';
  }
  return null;
};

describe('reading XML', () => {
  it('reads elements by their local names, whatever their prefix', () => {
    const root = parseXml(
      `<?xml version="1.0"?>
      <inv:Invoice xmlns:inv="urn:x" xmlns:cbc="urn:y">
        <cbc:ID schemeID="0106">A &amp; B</cbc:ID>
        <Line><cbc:Amount>1.00</cbc:Amount></Line>
        <Line><cbc:Amount>2.00</cbc:Amount><Empty/></Line>
      </inv:Invoice>`,
    );
    expect(root.local).toBe('Invoice');
    expect(textAt(root, 'ID')).toBe('A & B');
    expect(attr(kid(root, 'ID'), 'schemeID')).toBe('0106');
    expect(kidsAt(root, 'Line', 'Amount').map((e) => e.text)).toEqual(['1.00', '2.00']);
    expect(descendants(root, 'Empty')).toHaveLength(1);
    const second = kidsAt(root, 'Line', 'Amount')[1];
    expect(second && pathOf(second)).toBe('/inv:Invoice/Line[2]/cbc:Amount');
  });

  it('keeps CDATA as text', () => {
    expect(textAt(parseXml('<a><b><![CDATA[x < y]]></b></a>'), 'b')).toBe('x < y');
  });

  it('refuses a DOCTYPE or an entity declaration before reading anything', () => {
    const bomb = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;">]><a>&lol2;</a>`;
    expect(codeOf(() => parseXml(bomb))).toBe('doctype');
    expect(codeOf(() => parseXml('<!DOCTYPE a SYSTEM "file:///etc/passwd"><a/>'))).toBe('doctype');
    expect(codeOf(() => parseXml('<a><!ENTITY x "y"></a>'))).toBe('doctype');
  });

  it('calls a badly formed file malformed instead of repairing it', () => {
    expect(codeOf(() => parseXml('<a><b></a></b>'))).toBe('malformed');
    expect(codeOf(() => parseXml('<a><b></b>'))).toBe('malformed');
    expect(codeOf(() => parseXml('<a></a>trailing'))).toBe('malformed');
    expect(codeOf(() => parseXml('<a/><b/>'))).toBe('malformed');
    expect(codeOf(() => parseXml('just text'))).toBe('malformed');
    expect(codeOf(() => parseXml('<a></b>'))).toBe('malformed');
    expect(codeOf(() => parseXml('   '))).toBe('empty');
  });

  it('refuses a file over the size limit or nested too deep', () => {
    expect(codeOf(() => parseXml('<a>12345</a>', { maxBytes: 5 }))).toBe('too_large');
    expect(codeOf(() => parseXml(`${'<a>'.repeat(300)}${'</a>'.repeat(300)}`))).toBe('too_deep');
    // Every element is an object in memory: a file of too many tiny ones is refused, one at the cap is read.
    expect(codeOf(() => parseXml(`<a>${'<b/>'.repeat(10)}</a>`, { maxElements: 10 }))).toBe('too_large');
    expect(codeOf(() => parseXml(`<a>${'<b/>'.repeat(9)}</a>`, { maxElements: 10 }))).toBeNull();
  });

  it('decodes UTF-8, UTF-16 and the Windows-1252 of older exports', () => {
    const latin = Uint8Array.from([
      ...new TextEncoder().encode('<?xml version="1.0" encoding="ISO-8859-1"?><a>caf'),
      0xe9,
      ...new TextEncoder().encode('</a>'),
    ]);
    expect(parseXml(latin).text).toBe('café');
    const undeclared = Uint8Array.from([
      ...new TextEncoder().encode('<a>'),
      0xeb,
      ...new TextEncoder().encode('</a>'),
    ]);
    expect(decodeXmlBytes(undeclared)).toBe('<a>ë</a>');
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<a>€</a>', 'utf16le')]);
    expect(parseXml(new Uint8Array(utf16)).text).toBe('€');
    expect(parseXml(new TextEncoder().encode('﻿<a>€</a>')).text).toBe('€');
  });
});
