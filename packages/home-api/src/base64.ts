/**
 * Bytes written as standard, padded base64, read strictly: whole groups of four characters, padding only at the end,
 * and no stray bits in the last character. Every sender pads (Node's `Buffer#toString('base64')`), and a strict
 * reading keeps one set of bytes to one spelling and the size limit exact: a loose one let an unpadded string decode
 * to one byte more than a piece may carry.
 */
import { z } from 'zod';

// The last group may end in `x=` with only the top four bits of its third character used, or in `==` with only the
// top two of its second: the characters listed are those whose unused bits are zero.
const STRICT_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=|[A-Za-z0-9+/][AQgw]==)?$/;

/** How many bytes a padded base64 string holds. */
export function base64Bytes(text: string): number {
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  return (text.length / 4) * 3 - pad;
}

/** A string of `minBytes` to `maxBytes` bytes in strict, padded base64. */
export function base64Data(maxBytes: number, minBytes = 0) {
  return z
    .string()
    .max(Math.ceil(maxBytes / 3) * 4)
    .regex(STRICT_BASE64, 'padded base64')
    .refine((text) => {
      const bytes = base64Bytes(text);
      return bytes >= minBytes && bytes <= maxBytes;
    }, `${minBytes} to ${maxBytes} bytes`);
}
