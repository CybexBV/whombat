/**
 * The readers of the accountant's files (see `types.ts`): deterministic, bounded, offline-only readers for Dutch SBR
 * XBRL filings, KvK Inline XBRL (standalone or report-package ZIP), Digipoort XML messages, PDFs, HTML pages, Outlook
 * `.msg` mail and staged portal export ZIPs.
 */
import { type AccountantDocKind, FINANCE_DOCUMENT_MAX_BYTES } from '@whombat/core';
import { classifyAccountantText, extractAccountantIdentifiersFromText } from '@whombat/core/finance';
import { decodeXmlBytes, parseXml, XmlError } from '../../formats/xml';
import { emptyIdentifiers, emptyRead, peekEntrypointKind, personalByWords } from './common';
import { findDigipoortPayload, readDigipoortPayload } from './digipoort';
import { readAccountantHtml } from './html';
import { looksLikeIxbrl, readIxbrlBytes } from './ixbrl';
import { isCfbMagic, isOutlookMsgBuffer, readAccountantMsg } from './msg';
import { readAccountantPdf } from './pdf';
import type { AccountantFileInput, AccountantRead, AccountantZipReview } from './types';
import { readXbrlTree } from './xbrl';
import {
  extensionOf,
  isZipMagic,
  OFFICE_ZIP_EXTENSIONS,
  readNestedIxbrlPackage,
  reviewZipOnDisk,
  streamZipFilesOnDisk,
} from './zip';

export type * from './types';

function isPdfMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

function isRasterImageMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  // PNG
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true;
  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
  // GIF87a / GIF89a
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return true;
  // WEBP (RIFF....WEBP)
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return true;
  }
  return false;
}

const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });

/** Checks that bytes look like a JSON object/array without calling `JSON.parse` (immune to hostile deep nesting). */
function looksLikeJson(bytes: Buffer): boolean {
  if (bytes.includes(0)) return false;
  let text: string;
  try {
    text = UTF8_FATAL_DECODER.decode(bytes);
  } catch {
    return false;
  }
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (trimmed.length < 2) return false;
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  return (first === '{' && last === '}') || (first === '[' && last === ']');
}

function hasUtf16Bom(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 2 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))
  );
}

function readPlainText(bytes: Buffer, name: string, describedAs?: AccountantDocKind): AccountantRead {
  if (!hasUtf16Bom(bytes) && bytes.includes(0)) {
    return emptyRead({ problems: [{ code: 'unreadable', at: null }] });
  }
  const text = decodeXmlBytes(bytes)
    .replace(/^\uFEFF/, '')
    .trim();
  if (!text) return emptyRead();
  const pages = [text.slice(0, 400_000)];
  const classified = classifyAccountantText(pages, name);
  const identifiers = extractAccountantIdentifiersFromText(pages);
  if (personalByWords(identifiers, classified.kind, describedAs)) {
    return emptyRead({
      kind: classified.kind,
      topic: classified.topic,
      role: classified.role,
      readSource: classified.kind === 'other' ? null : 'text',
      sure: false,
      period: classified.period,
      fiscalYear: classified.fiscalYear,
      identifiers: { ...emptyIdentifiers(), privatePerson: identifiers.privatePerson },
      problems: [{ code: 'private_person', at: null }],
      pages: null,
    });
  }
  return emptyRead({
    kind: classified.kind,
    topic: classified.topic,
    role: classified.role,
    readSource: classified.kind === 'other' ? null : 'text',
    sure: false,
    period: classified.period,
    fiscalYear: classified.fiscalYear,
    identifiers,
    pages,
  });
}

function readXmlOrXbrl(bytes: Buffer, name: string, describedAs?: AccountantDocKind): AccountantRead {
  try {
    const root = parseXml(bytes, { maxBytes: FINANCE_DOCUMENT_MAX_BYTES });
    if (root.local === 'xbrl') return readXbrlTree(root);
    const digipoort = findDigipoortPayload(root);
    if (digipoort) return readDigipoortPayload(digipoort);
    if (root.local.toLowerCase() === 'html') return readAccountantHtml(bytes, name, describedAs);
    return emptyRead();
  } catch (err) {
    if (err instanceof XmlError && err.code === 'doctype') {
      const hint = peekEntrypointKind(bytes);
      return emptyRead({
        ...(hint ?? {}),
        readSource: null,
        sure: false,
        problems: [{ code: 'unsafe', at: 'doctype' }],
      });
    }
    if (err instanceof XmlError && err.code === 'too_large') {
      return emptyRead({ problems: [{ code: 'too_large', at: null }] });
    }
    return emptyRead({ problems: [{ code: 'unreadable', at: 'xml' }] });
  }
}

export async function readAccountantFile(input: AccountantFileInput): Promise<AccountantRead> {
  const { name, bytes, mediaType, describedAs } = input;
  if (bytes.byteLength > FINANCE_DOCUMENT_MAX_BYTES) {
    return emptyRead({ problems: [{ code: 'too_large', at: null }] });
  }
  if (bytes.byteLength === 0) {
    return emptyRead({ problems: [{ code: 'unreadable', at: null }] });
  }

  const ext = extensionOf(name);
  const lowerType = mediaType.toLowerCase();

  // 1. Binary magic formats.
  if (isPdfMagic(bytes)) return readAccountantPdf(bytes, name, undefined, describedAs);

  if (isZipMagic(bytes)) {
    if (OFFICE_ZIP_EXTENSIONS.has(ext)) return emptyRead();
    const pkg = await readNestedIxbrlPackage(bytes);
    if (pkg.status === 'ok') return pkg.read;
    return emptyRead({ problems: [{ code: 'unsafe', at: pkg.status === 'unsafe' ? pkg.at : 'zip' }] });
  }

  if (isCfbMagic(bytes)) {
    if (ext === 'msg' || lowerType === 'application/vnd.ms-outlook' || isOutlookMsgBuffer(bytes)) {
      return readAccountantMsg(bytes, name, describedAs);
    }
    return emptyRead();
  }

  if (isRasterImageMagic(bytes)) return emptyRead();

  // A file claiming `.msg` or `.pdf` without valid magic bytes.
  if (ext === 'msg' || lowerType === 'application/vnd.ms-outlook') {
    return readAccountantMsg(bytes, name, describedAs);
  }
  if (ext === 'pdf' || lowerType === 'application/pdf') {
    return emptyRead({ problems: [{ code: 'unreadable', at: 'pdf' }] });
  }

  // 2. JSON export index (never parsed with `JSON.parse`).
  if (ext === 'json' || lowerType === 'application/json') {
    if (looksLikeJson(bytes)) {
      return emptyRead({
        kind: 'export_index',
        topic: 'other',
        role: 'attachment',
        readSource: 'text',
        sure: true,
      });
    }
    return emptyRead({ problems: [{ code: 'unreadable', at: 'json' }] });
  }

  // 3. Reject unknown binary files containing NUL bytes (except UTF-16).
  if (!hasUtf16Bom(bytes) && bytes.includes(0)) {
    return emptyRead({ problems: [{ code: 'unreadable', at: null }] });
  }

  // 4. Text / XML / iXBRL / HTML sniffing on the leading bytes.
  const head = decodeXmlBytes(bytes.subarray(0, Math.min(bytes.length, 32_768)))
    .replace(/^\uFEFF/, '')
    .trimStart();

  if (looksLikeIxbrl(head)) {
    return readIxbrlBytes(bytes);
  }

  const startsHtml = /^<!doctype\s+html\b|^<html\b/i.test(head);
  const startsXml = /^<\?xml\b|^<[a-z_][a-z0-9_.:-]*[\s>/]/i.test(head);

  if (startsHtml) {
    return readAccountantHtml(bytes, name, describedAs);
  }

  if (
    ext === 'xbrl' ||
    ext === 'xml' ||
    lowerType === 'application/xml' ||
    lowerType === 'text/xml' ||
    lowerType === 'application/xbrl+xml'
  ) {
    return readXmlOrXbrl(bytes, name, describedAs);
  }

  if (
    ext === 'html' ||
    ext === 'htm' ||
    ext === 'xhtml' ||
    lowerType === 'text/html' ||
    lowerType === 'application/xhtml+xml'
  ) {
    return readAccountantHtml(bytes, name, describedAs);
  }

  if (startsXml) {
    return readXmlOrXbrl(bytes, name, describedAs);
  }

  if (ext === 'txt' || lowerType === 'text/plain') {
    return readPlainText(bytes, name, describedAs);
  }

  return emptyRead({ problems: [{ code: 'unreadable', at: null }] });
}

/** Reads a ZIP held for review at `path`: its files, each read once, never written anywhere. */
export async function reviewAccountantZip(path: string): Promise<AccountantZipReview> {
  return reviewZipOnDisk(path, readAccountantFile);
}

/** The bytes of the chosen files of a ZIP held for review, one at a time, read again from the ZIP. */
export async function* accountantZipFiles(
  path: string,
  wanted: ReadonlySet<string>,
): AsyncGenerator<{ path: string; bytes: Buffer }> {
  yield* streamZipFilesOnDisk(path, wanted);
}
