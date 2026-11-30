/**
 * Pure-Node bounded PDF text extraction used when a model route does not accept native PDF
 * `document` blocks (for example OpenAI Chat Completions or local models). Callers may also pass a
 * custom `PdfTextExtractor` (such as Whombat's PDF.js worker) via attachment options.
 */
import { inflateRawSync, inflateSync } from 'node:zlib';

/** Default character ceiling for extracted PDF text inlined into a user turn. */
export const DEFAULT_PDF_TEXT_MAX_CHARS = 64 * 1024;
/** Maximum bytes inflated from any single PDF stream (guards against zip-bomb streams). */
const MAX_SINGLE_STREAM_BYTES = 4 * 1024 * 1024;
/** Maximum aggregate bytes inflated across all streams in one PDF. */
const MAX_TOTAL_INFLATED_BYTES = 16 * 1024 * 1024;
/** Maximum streams scanned in one PDF. */
const MAX_STREAMS = 500;

export type PdfExtractResult =
  | { ok: true; pages: number; text: string; truncated: boolean }
  | { ok: false; why: 'password' | 'broken' | 'too_slow' };

/** Pluggable PDF text extractor signature (matches Whombat's server PDF reader shape). */
export type PdfTextExtractor = (bytes: Uint8Array, maxChars: number) => Promise<PdfExtractResult>;

export function isPdfBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  return (
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

function decodeHexString(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  if (!clean) return '';
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const bytes = Buffer.from(padded, 'hex');
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    // UTF-16BE BOM
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode(((bytes[i] as number) << 8) | (bytes[i + 1] as number));
    }
    return out;
  }
  return bytes.toString('latin1');
}

function decodeLiteralString(src: string, start: number): { text: string; end: number } {
  // `start` points at the opening `(`.
  let i = start + 1;
  let depth = 1;
  let out = '';
  while (i < src.length && depth > 0) {
    const ch = src[i] as string;
    if (ch === '\\') {
      const next = src[i + 1];
      if (next === undefined) {
        i += 1;
        break;
      }
      if (next === '\n') {
        i += 2;
        continue;
      }
      if (next === '\r') {
        i += src[i + 2] === '\n' ? 3 : 2;
        continue;
      }
      if (next === 'n') {
        out += '\n';
        i += 2;
      } else if (next === 'r') {
        out += '\r';
        i += 2;
      } else if (next === 't') {
        out += '\t';
        i += 2;
      } else if (next === 'b') {
        out += '\b';
        i += 2;
      } else if (next === 'f') {
        out += '\f';
        i += 2;
      } else if (next >= '0' && next <= '7') {
        let oct = next;
        let consumed = 1;
        while (consumed < 3) {
          const d = src[i + 1 + consumed];
          if (d !== undefined && d >= '0' && d <= '7') {
            oct += d;
            consumed += 1;
          } else {
            break;
          }
        }
        out += String.fromCharCode(Number.parseInt(oct, 8) & 0xff);
        i += 1 + consumed;
      } else {
        out += next;
        i += 2;
      }
      continue;
    }
    if (ch === '(') {
      depth += 1;
      out += ch;
      i += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth > 0) out += ch;
      i += 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  return { text: out, end: i };
}

type Token =
  | { kind: 'str'; value: string }
  | { kind: 'num'; value: number }
  | { kind: 'arr'; items: Token[] }
  | { kind: 'op'; value: string };

function tokenizeContentStream(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  const readToken = (): Token | null => {
    while (i < src.length) {
      const ch = src[i] as string;
      if (ch === '%') {
        // PDF comment to end of line
        while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i += 1;
        continue;
      }
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      break;
    }
    if (i >= src.length) return null;
    const ch = src[i] as string;

    if (ch === '(') {
      const { text, end } = decodeLiteralString(src, i);
      i = end;
      return { kind: 'str', value: text };
    }
    if (ch === '<' && src[i + 1] !== '<') {
      const close = src.indexOf('>', i + 1);
      if (close === -1) {
        i = src.length;
        return null;
      }
      const hex = src.slice(i + 1, close);
      i = close + 1;
      return { kind: 'str', value: decodeHexString(hex) };
    }
    if (ch === '<' && src[i + 1] === '<') {
      i += 2;
      return { kind: 'op', value: '<<' };
    }
    if (ch === '>' && src[i + 1] === '>') {
      i += 2;
      return { kind: 'op', value: '>>' };
    }
    if (ch === '[') {
      i += 1;
      const items: Token[] = [];
      while (i < src.length) {
        while (i < src.length && /\s/.test(src[i] as string)) i += 1;
        if (i >= src.length || src[i] === ']') {
          i += 1;
          break;
        }
        const item = readToken();
        if (!item) break;
        items.push(item);
      }
      return { kind: 'arr', items };
    }
    if (ch === ']') {
      i += 1;
      return { kind: 'op', value: ']' };
    }
    if (ch === '/') {
      const start = i;
      i += 1;
      while (i < src.length && !/[\s/<>()[\]{}%]/.test(src[i] as string)) i += 1;
      return { kind: 'op', value: src.slice(start, i) };
    }
    const start = i;
    while (i < src.length && !/[\s/<>()[\]{}%]/.test(src[i] as string)) i += 1;
    const word = src.slice(start, i);
    const num = Number(word);
    if (word.length > 0 && Number.isFinite(num) && /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      return { kind: 'num', value: num };
    }
    return { kind: 'op', value: word };
  };

  while (i < src.length) {
    const tok = readToken();
    if (!tok) break;
    tokens.push(tok);
  }
  return tokens;
}

function extractTextFromContentStream(streamText: string): string {
  if (!streamText.includes('BT') && !streamText.includes('Tj') && !streamText.includes('TJ')) {
    return '';
  }
  const tokens = tokenizeContentStream(streamText);
  const lines: string[] = [];
  let current = '';
  let inText = false;
  const operands: Token[] = [];

  const flushLine = () => {
    const trimmed = current.replace(/[ \t\f\v\u00a0]+/g, ' ').trim();
    if (trimmed) lines.push(trimmed);
    current = '';
  };

  for (const tok of tokens) {
    if (tok.kind !== 'op') {
      operands.push(tok);
      continue;
    }
    const op = tok.value;
    if (op === 'BT') {
      inText = true;
      operands.length = 0;
      continue;
    }
    if (op === 'ET') {
      flushLine();
      inText = false;
      operands.length = 0;
      continue;
    }
    if (!inText) {
      operands.length = 0;
      continue;
    }

    if (op === 'Tj') {
      const last = operands.at(-1);
      if (last?.kind === 'str') current += last.value;
    } else if (op === "'" || op === '"') {
      flushLine();
      const last = operands.at(-1);
      if (last?.kind === 'str') current += last.value;
    } else if (op === 'TJ') {
      const last = operands.at(-1);
      if (last?.kind === 'arr') {
        for (const item of last.items) {
          if (item.kind === 'str') {
            current += item.value;
          } else if (item.kind === 'num' && item.value <= -120) {
            if (current && !current.endsWith(' ')) current += ' ';
          }
        }
      }
    } else if (op === 'T*') {
      flushLine();
    } else if (op === 'Td' || op === 'TD') {
      const ty = operands.at(-1);
      if (ty?.kind === 'num' && Math.abs(ty.value) > 0.5) {
        flushLine();
      } else if (current && !current.endsWith(' ')) {
        current += ' ';
      }
    } else if (op === 'Tm') {
      if (current) flushLine();
    }
    operands.length = 0;
  }

  flushLine();
  return lines.join('\n');
}

function inflatePdfStream(raw: Buffer, maxBytes: number): Buffer | null {
  try {
    return inflateSync(raw, { maxOutputLength: maxBytes });
  } catch {
    try {
      return inflateRawSync(raw, { maxOutputLength: maxBytes });
    } catch {
      return null;
    }
  }
}

/**
 * Extracts readable text from a PDF buffer using pure Node built-ins (`node:zlib`), handling
 * uncompressed and FlateDecode content streams, literal/hex/UTF-16BE strings, and password checks.
 */
export async function extractPdfText(
  bytes: Uint8Array,
  maxChars = DEFAULT_PDF_TEXT_MAX_CHARS,
): Promise<PdfExtractResult> {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!isPdfBytes(buf)) {
    return { ok: false, why: 'broken' };
  }

  const latin = buf.toString('latin1');
  if (/\/Encrypt\b/.test(latin)) {
    return { ok: false, why: 'password' };
  }

  const pageMatches = latin.match(/\/Type\s*\/Page\b(?!s)/g);
  const pages = Math.max(1, pageMatches?.length ?? 1);

  const extractedParts: string[] = [];
  let totalChars = 0;
  let totalInflated = 0;
  let streamCount = 0;
  let truncated = false;

  const streamRe = /<<([\s\S]*?)>>\s*stream\r?\n/g;
  let match: RegExpExecArray | null = streamRe.exec(latin);

  while (match !== null) {
    streamCount += 1;
    if (streamCount > MAX_STREAMS) {
      truncated = true;
      break;
    }

    const dict = match[1] ?? '';
    const dataStart = match.index + match[0].length;
    const endIdx = latin.indexOf('endstream', dataStart);
    if (endIdx === -1) break;

    let dataEnd = endIdx;
    if (dataEnd > dataStart && buf[dataEnd - 1] === 0x0a) dataEnd -= 1;
    if (dataEnd > dataStart && buf[dataEnd - 1] === 0x0d) dataEnd -= 1;

    // Skip non-content binary streams (images, fonts, metadata) when clearly tagged.
    const isBinarySubtype = /\/Subtype\s*\/(Image|Type1C|CIDFontType0C|OpenType)\b/.test(dict);
    if (!isBinarySubtype && dataEnd > dataStart) {
      const rawSlice = buf.subarray(dataStart, dataEnd);
      const isFlate = /\/FlateDecode\b/.test(dict);
      const hasUnsupportedFilter =
        /\/Filter\b/.test(dict) &&
        !isFlate &&
        /\/(DCTDecode|JPXDecode|JBIG2Decode|CCITTFaxDecode|LZWDecode)\b/.test(dict);

      if (!hasUnsupportedFilter) {
        let contentBuf: Buffer | null = rawSlice;
        if (isFlate) {
          const remainingBudget = Math.min(MAX_SINGLE_STREAM_BYTES, MAX_TOTAL_INFLATED_BYTES - totalInflated);
          if (remainingBudget <= 0) {
            truncated = true;
            break;
          }
          contentBuf = inflatePdfStream(rawSlice, remainingBudget);
          if (contentBuf) totalInflated += contentBuf.length;
        }
        if (contentBuf && contentBuf.length > 0) {
          const text = extractTextFromContentStream(contentBuf.toString('latin1'));
          if (text) {
            extractedParts.push(text);
            totalChars += text.length + 2;
            if (totalChars >= maxChars) {
              truncated = true;
              break;
            }
          }
        }
      }
    }

    streamRe.lastIndex = endIdx + 'endstream'.length;
    match = streamRe.exec(latin);
  }

  const combined = extractedParts
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (combined.length > maxChars) {
    return { ok: true, pages, text: combined.slice(0, maxChars), truncated: true };
  }
  return { ok: true, pages, text: combined, truncated };
}
