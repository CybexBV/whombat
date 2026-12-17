/**
 * Reading plain HTML accountant portal pages (printed returns, client approvals, audit logs, receipts): strips
 * `<script>`, `<style>`, `<noscript>`, `<template>` and `<svg>` with htmlparser2 in HTML mode, refuses XML entity
 * declarations, and classifies the resulting text without AI.
 */
import type { AccountantDocKind } from '@whombat/core';
import { classifyAccountantText, extractAccountantIdentifiersFromText } from '@whombat/core/finance';
import { Parser } from 'htmlparser2';
import { emptyIdentifiers, emptyRead, personalByWords } from './common';
import type { AccountantRead } from './types';

export const HTML_TEXT_MAX_CHARS = 400_000;

const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg']);
const BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'br',
  'dd',
  'div',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'title',
  'tr',
  'ul',
]);
const CELL_TAGS = new Set(['td', 'th']);

const UTF16LE_DECODER = new TextDecoder('utf-16le');
const UTF16BE_DECODER = new TextDecoder('utf-16be');
const LATIN1_DECODER = new TextDecoder('latin1');
const WIN1252_DECODER = new TextDecoder('windows-1252');
const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });

/** Decodes HTML bytes, honoring UTF-16 BOM and `<meta charset="...">`, falling back from UTF-8 to Windows-1252. */
export function decodeHtmlBytes(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return UTF16LE_DECODER.decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return UTF16BE_DECODER.decode(bytes.subarray(2));
  const head = LATIN1_DECODER.decode(bytes.subarray(0, 2048));
  const declared =
    /<meta[^>]+charset\s*=\s*["']?\s*([a-z0-9_-]+)/i.exec(head)?.[1]?.toLowerCase() ??
    /^\s*<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i.exec(head)?.[1]?.toLowerCase();
  if (declared && /^(iso-?8859-1|iso-?8859-15|latin-?1|windows-1252|cp1252)$/.test(declared)) {
    return WIN1252_DECODER.decode(bytes);
  }
  try {
    return UTF8_FATAL_DECODER.decode(bytes);
  } catch {
    return WIN1252_DECODER.decode(bytes);
  }
}

/** Extracts plain text from HTML using htmlparser2, dropping script/style subtrees and normalising whitespace. */
export function extractHtmlText(html: string, maxChars = HTML_TEXT_MAX_CHARS): string {
  const parts: string[] = [];
  let length = 0;
  let skipDepth = 0;

  const push = (chunk: string) => {
    if (length >= maxChars || !chunk) return;
    const room = maxChars - length;
    const slice = chunk.length > room ? chunk.slice(0, room) : chunk;
    parts.push(slice);
    length += slice.length;
  };

  const parser = new Parser(
    {
      onopentag(name) {
        const tag = name.toLowerCase();
        if (SKIP_TAGS.has(tag)) {
          skipDepth++;
          return;
        }
        if (skipDepth > 0) return;
        if (BLOCK_TAGS.has(tag)) push('\n');
      },
      ontext(data) {
        if (skipDepth > 0) return;
        push(data);
      },
      onclosetag(name) {
        const tag = name.toLowerCase();
        if (SKIP_TAGS.has(tag)) {
          if (skipDepth > 0) skipDepth--;
          return;
        }
        if (skipDepth > 0) return;
        if (BLOCK_TAGS.has(tag)) push('\n');
        else if (CELL_TAGS.has(tag)) push(' ');
      },
    },
    { xmlMode: false, decodeEntities: true },
  );

  parser.end(html);

  return parts
    .join('')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Reads an HTML page as an accountant document (sorted by its own words, `sure: false`). */
export function readAccountantHtml(
  bytes: Uint8Array,
  name: string,
  describedAs?: AccountantDocKind,
): AccountantRead {
  const html = decodeHtmlBytes(bytes);
  // Ordinary HTML5 `<!DOCTYPE html>` is fine, but XML entity declarations or internal DOCTYPE subsets are refused.
  if (/<!ENTITY\b|<!DOCTYPE[^>]*\[/i.test(html.slice(0, 8192))) {
    return emptyRead({ problems: [{ code: 'unsafe', at: 'doctype' }] });
  }

  const text = extractHtmlText(html);
  if (!text) return emptyRead();

  const pages = [text];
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
