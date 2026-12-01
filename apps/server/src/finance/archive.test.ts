import { describe, expect, it } from 'vitest';
import { sniffBuffer } from '../files/sniff';
import { financeMediaType } from './archive';

const typeOf = (text: string | Buffer, name: string) =>
  financeMediaType(sniffBuffer(Buffer.isBuffer(text) ? text : Buffer.from(text), name), name);

describe('a document’s media type', () => {
  it('trusts the bytes for a PDF or a picture, whatever the name', () => {
    expect(typeOf('%PDF-1.7\n', 'scan.bin')).toBe('application/pdf');
    expect(typeOf(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]), 'export.zip')).toBe('application/zip');
  });

  it('reads the name for the text formats books come in', () => {
    expect(typeOf('<?xml version="1.0"?><Invoice/>', 'factuur.xml')).toBe('application/xml');
    expect(typeOf('<?xml version="1.0"?><auditfile/>', 'administratie.xaf')).toBe('application/xml');
    expect(typeOf(Buffer.from([0x44, 0x61, 0x74, 0x75, 0x6d, 0x3b, 0xe9, 0x0a]), 'bank.csv')).toBe(
      'text/csv',
    );
    expect(typeOf('just words', 'notes')).toBe('text/plain');
  });
});
