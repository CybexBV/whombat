/**
 * Ensures esbuild output bundles are 100% pure ASCII so V8 stores every script source as a 1-byte Latin-1 string
 * instead of doubling script memory into UTF-16 TwoByteStrings.
 *
 * With `charset: 'ascii'` and `minifyWhitespace: true`, esbuild escapes all non-ASCII characters in strings, template
 * literals, and identifiers, leaving non-ASCII characters only inside RegExp literals. Inside JS RegExp literals
 * (across non-`u`, `u`, and `v` modes), BMP characters escape safely as `\uXXXX` and UTF-16 surrogate pairs escape
 * safely as `\uHHHH\uLLLL` (ECMA-262 RegExpUnicodeEscapeSequence surrogate-pair combining preserves quantifiers,
 * character classes, and ranges identically in all modes).
 */

function hex4(codeUnit: number): string {
  return codeUnit.toString(16).padStart(4, '0');
}

/**
 * Escapes any remaining non-ASCII UTF-16 code units in esbuild `charset: 'ascii'` output to `\uXXXX` sequences.
 * Drops a single immediately preceding identity-escape backslash (odd run of `\`) so `/\…/` becomes `/\u2026/`
 * rather than `/\\u2026/`.
 */
export function escapeNonAsciiToAscii(code: string): string {
  if (Buffer.byteLength(code, 'utf8') === code.length) return code;
  let out = '';
  let last = 0;
  for (let i = 0; i < code.length; i++) {
    const cu = code.charCodeAt(i);
    if (cu <= 0x7f) continue;
    let slashes = 0;
    for (let k = i - 1; k >= last && code.charCodeAt(k) === 0x5c; k--) slashes++;
    const dropBackslash = (slashes & 1) === 1;
    out += code.slice(last, dropBackslash ? i - 1 : i);
    out += `\\u${hex4(cu)}`;
    // Emit a trailing low surrogate right away so astral pairs stay contiguous as `\uHHHH\uLLLL`.
    if (cu >= 0xd800 && cu <= 0xdbff && i + 1 < code.length) {
      const next = code.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += `\\u${hex4(next)}`;
        i++;
      }
    }
    last = i + 1;
  }
  out += code.slice(last);
  return out;
}

/** Asserts that `code` contains zero non-ASCII bytes so V8 keeps it in a 1-byte source string. */
export function assertPureAscii(label: string, code: string): void {
  if (Buffer.byteLength(code, 'utf8') === code.length) return;
  for (let i = 0; i < code.length; i++) {
    const cu = code.charCodeAt(i);
    if (cu > 0x7f) {
      throw new Error(
        `${label}: contains non-ASCII character U+${cu.toString(16).toUpperCase().padStart(4, '0')} at offset ${i}`,
      );
    }
  }
}
