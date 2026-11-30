/**
 * Loading, scanning, and size-limiting `SOUL.md` (and similar persona/context files) using the same threat scanner
 * and 70/20 head-tail truncation Hermes uses.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { scanForThreats } from '../memory/threat-scan.ts';

export const DEFAULT_CONTEXT_FILE_MAX_CHARS = 20_000;
const HEAD_RATIO = 0.7;
const TAIL_RATIO = 0.2;

export interface TruncatedContext {
  content: string;
  truncated: boolean;
  originalChars: number;
}

/**
 * Pure 70% head / 20% tail truncation for oversized context files, matching Hermes's `prompt_builder.py`.
 */
export function truncateContextContent(
  content: string,
  filename: string,
  maxChars = DEFAULT_CONTEXT_FILE_MAX_CHARS,
): TruncatedContext {
  if (content.length <= maxChars) {
    return { content, truncated: false, originalChars: content.length };
  }
  const headChars = Math.floor(maxChars * HEAD_RATIO);
  const tailChars = Math.floor(maxChars * TAIL_RATIO);
  const head = content.slice(0, headChars);
  const tail = tailChars > 0 ? content.slice(-tailChars) : '';
  const marker =
    `\n\n[...truncated ${filename}: kept ${headChars}+${tailChars} of ${content.length.toLocaleString('en-US')} chars. ` +
    `Use file tools to read the full file if needed.]\n\n`;
  return {
    content: `${head}${marker}${tail}`,
    truncated: true,
    originalChars: content.length,
  };
}

export interface ScannedSoulContent {
  content: string;
  findings: string[];
  blocked: boolean;
}

/**
 * Scans `SOUL.md` or another context file in Hermes's `context` threat scope.
 * When `userOwned` is true (the person's own profile `SOUL.md`), matches are reported in `findings` without
 * dropping their identity file; when false (untrusted or imported files), matches are replaced with a block marker.
 */
export function scanSoulContent(
  rawContent: string,
  options: { filename?: string; userOwned?: boolean } = {},
): ScannedSoulContent {
  const filename = options.filename ?? 'SOUL.md';
  const userOwned = options.userOwned ?? true;
  const clean = rawContent.replace(/^\uFEFF/, '');
  const findings = scanForThreats(clean, 'context');
  if (findings.length === 0) {
    return { content: clean, findings: [], blocked: false };
  }
  if (userOwned) {
    return { content: clean, findings, blocked: false };
  }
  return {
    content: `[BLOCKED: ${filename} contained potential prompt injection (${findings.join(', ')}). Content not loaded.]`,
    findings,
    blocked: true,
  };
}

export interface LoadedSoul {
  content: string;
  path: string;
  findings: string[];
  blocked: boolean;
  truncated: boolean;
}

/**
 * Reads `<profileDir>/SOUL.md`, strips any leading BOM, scans for injection, and applies size limits.
 * Returns `null` when the file is missing or blank.
 */
export async function loadSoulMd(
  profileDir: string,
  options: { maxChars?: number; userOwned?: boolean } = {},
): Promise<LoadedSoul | null> {
  const soulPath = join(profileDir, 'SOUL.md');
  let raw: string;
  try {
    raw = await readFile(soulPath, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    throw err;
  }
  const trimmed = raw.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return null;

  const scanned = scanSoulContent(trimmed, { filename: 'SOUL.md', userOwned: options.userOwned ?? true });
  const trunc = truncateContextContent(
    scanned.content,
    'SOUL.md',
    options.maxChars ?? DEFAULT_CONTEXT_FILE_MAX_CHARS,
  );
  return {
    content: trunc.content,
    path: soulPath,
    findings: scanned.findings,
    blocked: scanned.blocked,
    truncated: trunc.truncated,
  };
}
