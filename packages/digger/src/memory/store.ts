/**
 * File-backed bounded memory store (`MEMORY.md` and `USER.md`) matching Hermes's format, limits, locking, scanning,
 * drift protection and frozen-snapshot rules.
 *
 * - Format: UTF-8 entries separated by `\n§\n`, counted in Unicode code points (default limits 2,200 and 1,375).
 * - Snapshot: `loadFromDisk()` freezes the system-prompt snapshot so mid-session writes never break the prompt cache.
 * - Security: strict prompt-injection scanning runs on both write and read; poisoned entries on disk are replaced with
 *   a `[BLOCKED: ...]` placeholder in the prompt snapshot while live entries keep the raw text so they can be removed.
 * - Locking: every write holds Hermes's `.lock` file (`MEMORY.md.lock` / `USER.md.lock`) via util-linux `flock`.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { MEMORY_ENTRY_SEPARATOR, MEMORY_FILE_LIMITS, type MemoryFile } from '@whombat/core';
import { type FileLockOptions, memoryLockPath, withFileLock } from './lock.ts';
import { firstThreatMessage, scanForThreats } from './threat-scan.ts';

export type MemoryTarget = MemoryFile;

export const ENTRY_DELIMITER = MEMORY_ENTRY_SEPARATOR;

export const DEFAULT_MEMORY_LIMITS: Readonly<Record<MemoryTarget, number>> = MEMORY_FILE_LIMITS;

export const MEMORY_BLOCK_HEADERS: Readonly<Record<MemoryTarget, string>> = {
  memory: 'MEMORY (your personal notes)',
  user: 'USER PROFILE (who the user is)',
};

export const MAX_CONSOLIDATION_FAILURES_PER_TURN = 3;

export const PATCH_DROP_HINT =
  "To drop text inside an entry, patch a longer span that contains it; 'remove' deletes the whole entry.";

export const REPLACE_REMOVED_ERROR =
  "'replace' is not available; use 'patch'. old_text is the exact span to change and content is its new text; " +
  'the rest of the entry is kept. To rewrite a whole entry, set old_text to the whole entry. Nothing was written.';

const BACKUP_FAILED_SUFFIX = ' (BACKUP FAILED — file unchanged on disk)';
const BLOCK_BORDER = '═'.repeat(46);

export interface MemoryStoreOptions {
  /** Path to the person's profile directory (files live in `<profileDir>/memories/`). */
  profileDir: string;
  /** Override the `memories/` folder directly (defaults to `<profileDir>/memories`). */
  memoriesDir?: string;
  memoryCharLimit?: number;
  userCharLimit?: number;
  memoryEnabled?: boolean;
  userProfileEnabled?: boolean;
  lock?: FileLockOptions;
}

export interface MemoryBatchOperation {
  action?: string;
  target?: string | null;
  content?: string | null;
  new_text?: string | null;
  old_text?: string | null;
}

export interface MemoryResult {
  success: boolean;
  done?: boolean;
  target?: MemoryTarget;
  usage?: string;
  entry_count?: number;
  message?: string;
  note?: string;
  error?: string;
  current_entries?: string[];
  closest_entries?: string[];
  matches?: string[];
  removed_entry?: string;
  patched_entry_before?: string;
  patched_entry_after?: string;
  removed_entries?: Record<number, string>;
  patched_entries?: Record<number, string>;
  patched_entries_after?: Record<number, string>;
  drift_backup?: string;
  remediation?: string;
}

/** Counts Unicode code points (matching Python `len()` and `@whombat/core`'s `memoryChars`). */
export function unicodeLength(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

/** An entry without a lone `§` line at its start or end, the leftover of a separator. */
function withoutEdgeSeparators(entry: string): string {
  let out = entry;
  for (;;) {
    const next = out
      .replace(/^§\r?\n/, '')
      .replace(/\r?\n§$/, '')
      .trim();
    if (next === out) return out;
    out = next;
  }
}

/** Parses raw memory file text into trimmed, non-empty, order-preserving unique entries. */
export function parseMemoryEntries(raw: string): string[] {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of normalized.split(ENTRY_DELIMITER)) {
    const trimmed = part.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

const QUOTE_FOLD_RE = /["`\u2018\u2019\u201a\u201b\u201c\u201d\u201e\u201f]/g;
const DASH_FOLD_RE = /[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g;

/**
 * Quote/dash/whitespace-folded form for tolerant `old_text` matching when models re-emit straight quotes for curly
 * quotes, ASCII `-` for em-dashes, or re-wrapped whitespace.
 */
export function normalizeForMatch(text: string): string {
  return text
    .replaceAll('\\n', ' ')
    .replace(QUOTE_FOLD_RE, "'")
    .replace(DASH_FOLD_RE, '-')
    .trim()
    .replace(/\s+/g, ' ');
}

function substringMatches(entries: readonly string[], oldText: string): number[] {
  const exact: number[] = [];
  for (let i = 0; i < entries.length; i++) {
    if ((entries[i] as string).includes(oldText)) exact.push(i);
  }
  if (exact.length > 0) return exact;
  const needle = normalizeForMatch(oldText);
  if (!/[\p{L}\p{N}]/u.test(needle)) return [];
  const folded: number[] = [];
  for (let i = 0; i < entries.length; i++) {
    if (normalizeForMatch(entries[i] as string).includes(needle)) folded.push(i);
  }
  return folded;
}

/**
 * Finds the unique entry matching `oldText`. Whole-entry exact match takes absolute priority over substring matches;
 * multiple distinct matching entries report `{ index: null, ambiguous: true }`.
 */
export function findUniqueMatch(
  entries: readonly string[],
  oldText: string,
): { index: number | null; ambiguous: boolean } {
  const exact: number[] = [];
  for (let i = 0; i < entries.length; i++) {
    if (entries[i] === oldText) exact.push(i);
  }
  const matches = exact.length > 0 ? exact : substringMatches(entries, oldText);
  const distinct = new Set(matches.map((i) => entries[i]));
  if (distinct.size > 1) return { index: null, ambiguous: true };
  return { index: matches[0] ?? null, ambiguous: false };
}

function spanOccurrences(text: string, span: string): number {
  if (!span) return 0;
  let count = 0;
  for (let i = 0; i <= text.length - span.length; i++) {
    if (text.startsWith(span, i)) count++;
  }
  return count;
}

function wordsOf(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/\w+/g) ?? []);
}

function closestEntries(entries: readonly string[], oldText: string): string[] {
  const words = wordsOf(oldText);
  if (words.size === 0) return [];
  const scored: { score: number; index: number }[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entryWords = wordsOf(entries[i] as string);
    let overlap = 0;
    for (const w of words) if (entryWords.has(w)) overlap++;
    const score = overlap / words.size;
    if (score >= 0.3) scored.push({ score, index: i });
  }
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, 3).map((s) => entries[s.index] as string);
}

function noMatchError(
  entries: readonly string[],
  oldText: string,
  verb: string,
  includeCurrentEntries = false,
): MemoryResult {
  const closest = closestEntries(entries, oldText);
  const hint = oldText.includes('§')
    ? " old_text must come from ONE entry ('§' separates entries); use one op per entry."
    : '';
  return {
    success: false,
    error:
      `No entry matched '${oldText}'.${hint} Retry the ${verb} with old_text copied verbatim from the intended entry` +
      (closest.length > 0 ? ' (closest_entries below).' : '.'),
    ...(closest.length > 0 ? { closest_entries: closest } : {}),
    ...(includeCurrentEntries ? { current_entries: [...entries] } : {}),
  };
}

function fmtNum(n: number): string {
  return n.toLocaleString('en-US');
}

function overLimitText(newTotal: number, limit: number): string {
  return `would put memory at ${fmtNum(newTotal)}/${fmtNum(limit)} chars: free at least ${fmtNum(newTotal - limit)} chars`;
}

function patchEntry(
  entry: string,
  oldText: string,
  newText: string,
): { patched: string; error?: undefined } | { patched: null; error: string } {
  const count = spanOccurrences(entry, oldText);
  if (count === 0) {
    return {
      patched: null,
      error: `Could not find exact span '${oldText}' in the matched entry. Copy old_text verbatim from the entry.`,
    };
  }
  if (count > 1) {
    return {
      patched: null,
      error:
        `'${oldText}' appears ${count} times in the matched entry, and patch edits one span. ` +
        'Include more surrounding text so old_text occurs once.',
    };
  }
  const pos = entry.indexOf(oldText);
  const patched = entry.slice(0, pos) + newText + entry.slice(pos + oldText.length);
  if (patched === entry) {
    return {
      patched: null,
      error: `Patch is a no-op: '${oldText}' -> '${newText}' leaves the entry unchanged.`,
    };
  }
  const scanError = firstThreatMessage(patched, 'strict');
  if (scanError) return { patched: null, error: scanError };
  return { patched };
}

function formatUsagePct(current: number, limit: number): string {
  const pct = limit > 0 ? Math.min(100, Math.floor((current / limit) * 100)) : 0;
  return `${pct}% — ${fmtNum(current)}/${fmtNum(limit)} chars`;
}

/** Formats entries into Hermes's exact system-prompt block (`""` when empty). */
export function renderMemoryBlock(
  target: MemoryTarget,
  entries: readonly string[],
  limit = DEFAULT_MEMORY_LIMITS[target],
): string {
  if (entries.length === 0) return '';
  const content = entries.join(ENTRY_DELIMITER);
  const title = MEMORY_BLOCK_HEADERS[target];
  return `${BLOCK_BORDER}\n${title} [${formatUsagePct(unicodeLength(content), limit)}]\n${BLOCK_BORDER}\n${content}`;
}

async function readRawChecked(filePath: string): Promise<{ raw: string; readOk: boolean }> {
  let bytes: Buffer;
  try {
    bytes = await readFile(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { raw: '', readOk: true };
    return { raw: '', readOk: false };
  }
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
    return { raw: decoded.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'), readOk: true };
  } catch {
    return { raw: '', readOk: false };
  }
}

async function writeEntriesAtomic(filePath: string, entries: readonly string[]): Promise<void> {
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.mem_digger_${process.pid}_${randomBytes(8).toString('hex')}`);
  await writeFile(tmp, entries.join(ENTRY_DELIMITER), { mode: 0o600, flag: 'wx' });
  try {
    await rename(tmp, filePath);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

async function writeDriftBackup(filePath: string, raw: string): Promise<string> {
  const dir = dirname(filePath);
  const name = basename(filePath);
  const ts = Math.floor(Date.now() / 1000);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (let n = 0; n < 10_000; n++) {
    const candidate = join(dir, `${name}.bak.${ts}${n > 0 ? `.${n}` : ''}`);
    try {
      await writeFile(candidate, raw, { mode: 0o600, flag: 'wx' });
      return candidate;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      return `${candidate}${BACKUP_FAILED_SUFFIX}`;
    }
  }
  return `${join(dir, `${name}.bak.${ts}`)}${BACKUP_FAILED_SUFFIX}`;
}

type MutateOutcome =
  | { kind: 'reply'; result: MemoryResult }
  | { kind: 'commit'; entries: string[]; message: string; extra?: Partial<MemoryResult> };

export class MemoryStore {
  readonly memoriesDir: string;
  readonly memoryCharLimit: number;
  readonly userCharLimit: number;
  readonly memoryEnabled: boolean;
  readonly userProfileEnabled: boolean;
  readonly #lockOptions: FileLockOptions;

  #memoryEntries: string[] = [];
  #userEntries: string[] = [];
  #systemPromptSnapshot: Record<MemoryTarget, string> = { memory: '', user: '' };
  #consolidationFailures = 0;

  constructor(options: MemoryStoreOptions) {
    this.memoriesDir = options.memoriesDir ?? join(options.profileDir, 'memories');
    this.memoryCharLimit = options.memoryCharLimit ?? DEFAULT_MEMORY_LIMITS.memory;
    this.userCharLimit = options.userCharLimit ?? DEFAULT_MEMORY_LIMITS.user;
    this.memoryEnabled = options.memoryEnabled ?? true;
    this.userProfileEnabled = options.userProfileEnabled ?? true;
    this.#lockOptions = options.lock ?? {};
  }

  pathFor(target: MemoryTarget): string {
    return join(this.memoriesDir, target === 'user' ? 'USER.md' : 'MEMORY.md');
  }

  lockPathFor(target: MemoryTarget): string {
    return memoryLockPath(this.pathFor(target));
  }

  targetEnabled(target: MemoryTarget): boolean {
    return target === 'user' ? this.userProfileEnabled : this.memoryEnabled;
  }

  entriesFor(target: MemoryTarget): string[] {
    return [...(target === 'user' ? this.#userEntries : this.#memoryEntries)];
  }

  charLimitFor(target: MemoryTarget): number {
    return target === 'user' ? this.userCharLimit : this.memoryCharLimit;
  }

  charCountFor(target: MemoryTarget): number {
    return unicodeLength(this.#entriesRef(target).join(ENTRY_DELIMITER));
  }

  /** Resets the per-turn consecutive consolidation-failure counter at turn start. */
  resetConsolidationFailures(): void {
    this.#consolidationFailures = 0;
  }

  /**
   * Loads `MEMORY.md` and `USER.md` from disk and captures the frozen system-prompt snapshot.
   *
   * Entries matching threat patterns are replaced with a `[BLOCKED: ...]` notice in the prompt snapshot only; live
   * entries keep the raw text so the poisoned entry stays inspectable and removable.
   */
  async loadFromDisk(): Promise<void> {
    for (const target of ['memory', 'user'] as const) {
      const filePath = this.pathFor(target);
      const filename = basename(filePath);
      const { raw } = await readRawChecked(filePath);
      const entries = parseMemoryEntries(raw);
      this.#setEntries(target, entries);
      const sanitized = entries.map((entry) => {
        if (!entry || entry.startsWith('[BLOCKED:')) return entry;
        const findings = scanForThreats(entry, 'strict');
        if (findings.length === 0) return entry;
        return (
          `[BLOCKED: ${filename} entry contained threat pattern(s): ${findings.join(', ')}. ` +
          `Removed from system prompt; use memory(action=remove, target='${target}') to delete the original.]`
        );
      });
      this.#systemPromptSnapshot[target] = renderMemoryBlock(target, sanitized, this.charLimitFor(target));
    }
  }

  /**
   * Returns the frozen load-time snapshot block for the system prompt, or null when empty or disabled.
   * Mid-session writes never change this value so the prompt cache stays warm.
   */
  formatForSystemPrompt(target: MemoryTarget): string | null {
    if (!this.targetEnabled(target)) return null;
    return this.#systemPromptSnapshot[target] || null;
  }

  /** Convenience snapshot object for the system prompt builder. */
  promptSnapshot(): { memory: string | null; user: string | null } {
    return {
      memory: this.formatForSystemPrompt('memory'),
      user: this.formatForSystemPrompt('user'),
    };
  }

  async add(target: MemoryTarget, content: string): Promise<MemoryResult> {
    const targetErr = this.validateTarget(target);
    if (targetErr) return targetErr;
    const trimmed = content.trim();
    if (!trimmed) return { success: false, error: 'Content cannot be empty.' };
    const scanError = firstThreatMessage(trimmed, 'strict');
    if (scanError) return { success: false, error: scanError };

    return this.#mutate(
      target,
      (entries, limit) => {
        if (entries.includes(trimmed)) {
          return {
            kind: 'reply',
            result: this.#successResponse(target, 'Entry already exists (no duplicate added).'),
          };
        }
        const next = [...entries, trimmed];
        if (unicodeLength(next.join(ENTRY_DELIMITER)) > limit) {
          return { kind: 'reply', result: this.#addOverflow(target, trimmed, limit) };
        }
        return { kind: 'commit', entries: next, message: 'Entry added.' };
      },
      { skipDrift: true },
    );
  }

  async patch(target: MemoryTarget, oldText: string, newText: string): Promise<MemoryResult> {
    const targetErr = this.validateTarget(target);
    if (targetErr) return targetErr;
    if (!oldText.trim()) return { success: false, error: 'old_text cannot be empty.' };
    if (!newText.trim()) return { success: false, error: `new_text cannot be empty. ${PATCH_DROP_HINT}` };

    return this.#mutate(target, (entries, limit) => {
      const located = this.#locate(entries, oldText, 'patch');
      if (typeof located !== 'number') return { kind: 'reply', result: located };
      const before = entries[located] as string;
      const spliced = patchEntry(before, oldText, newText);
      if (spliced.patched === null)
        return { kind: 'reply', result: { success: false, error: spliced.error } };
      const next = [...entries.slice(0, located), spliced.patched, ...entries.slice(located + 1)];
      const newTotal = unicodeLength(next.join(ENTRY_DELIMITER));
      if (newTotal > limit) {
        return {
          kind: 'reply',
          result: this.#failureWithEntries(
            target,
            `Patch would put memory at ${fmtNum(newTotal)}/${fmtNum(limit)} chars. Shorten the new text, ` +
              "or 'remove' other stale or less important entries to make room (see current_entries below), " +
              'then retry — all in this turn.',
          ),
        };
      }
      return {
        kind: 'commit',
        entries: next,
        message: 'Entry patched.',
        extra: { patched_entry_before: before, patched_entry_after: spliced.patched },
      };
    });
  }

  async remove(target: MemoryTarget, oldText: string): Promise<MemoryResult> {
    const targetErr = this.validateTarget(target);
    if (targetErr) return targetErr;
    const trimmed = oldText.trim();
    if (!trimmed) return { success: false, error: 'old_text cannot be empty.' };

    return this.#mutate(target, (entries) => {
      const located = this.#locate(entries, trimmed, 'remove');
      if (typeof located !== 'number') return { kind: 'reply', result: located };
      const next = [...entries.slice(0, located), ...entries.slice(located + 1)];
      return {
        kind: 'commit',
        entries: next,
        message: 'Entry removed.',
        extra: { removed_entry: entries[located] as string },
      };
    });
  }

  async applyBatch(target: MemoryTarget, operations: readonly MemoryBatchOperation[]): Promise<MemoryResult> {
    const targetErr = this.validateTarget(target, operations);
    if (targetErr) return targetErr;
    if (operations.length === 0) return { success: false, error: 'operations list is empty.' };

    for (let i = 0; i < operations.length; i++) {
      const op = operations[i] ?? {};
      if (op.action === 'replace') return { success: false, error: REPLACE_REMOVED_ERROR };
      const content = op.content || op.new_text || '';
      if (op.action === 'add' && content) {
        const scanError = firstThreatMessage(content, 'strict');
        if (scanError) return { success: false, error: `Operation ${i + 1}: ${scanError}` };
      }
    }

    return this.#mutate(target, (entries, limit) => {
      const working = [...entries];
      const removed: Record<number, string> = {};
      const patchedBefore: Record<number, string> = {};
      const patchedAfter: Record<number, string> = {};

      for (let i = 0; i < operations.length; i++) {
        const op = operations[i] ?? {};
        const act = op.action ?? '';
        const pos = `Operation ${i + 1} (${act || 'unknown'})`;
        const rawContent = op.content || op.new_text || '';
        const rawOld = op.old_text || '';
        const content = act === 'patch' ? rawContent : rawContent.trim();
        const oldText = act === 'patch' ? rawOld : rawOld.trim();

        if (act === 'add') {
          if (!content)
            return { kind: 'reply', result: this.#batchFailure(target, `${pos}: content is required.`) };
          if (!working.includes(content)) working.push(content);
          continue;
        }
        if (act !== 'patch' && act !== 'remove') {
          return {
            kind: 'reply',
            result: this.#batchFailure(target, `${pos}: unknown action. Use add, patch, or remove.`),
          };
        }
        if (!oldText.trim()) {
          return { kind: 'reply', result: this.#batchFailure(target, `${pos}: old_text is required.`) };
        }
        if (act === 'patch' && !content.trim()) {
          return {
            kind: 'reply',
            result: this.#batchFailure(
              target,
              `${pos}: content is required — set this operation object's own 'content' to the new text for the old_text span. ${PATCH_DROP_HINT}`,
            ),
          };
        }

        const { index, ambiguous } = findUniqueMatch(working, oldText);
        if (ambiguous) {
          return {
            kind: 'reply',
            result: this.#batchFailure(
              target,
              `${pos}: '${oldText}' matched multiple distinct entries -- be more specific.`,
            ),
          };
        }
        if (index === null) {
          const miss = noMatchError(working, oldText, act);
          return {
            kind: 'reply',
            result: this.#batchFailure(target, `${pos}: ${miss.error}`, miss.closest_entries),
          };
        }

        const previous = working[index] as string;
        if (act === 'remove') {
          working.splice(index, 1);
          removed[i + 1] = previous;
          continue;
        }

        const spliced = patchEntry(previous, oldText, content);
        if (spliced.patched === null) {
          return { kind: 'reply', result: this.#batchFailure(target, `${pos}: ${spliced.error}`) };
        }
        working[index] = spliced.patched;
        patchedBefore[i + 1] = previous;
        patchedAfter[i + 1] = spliced.patched;
      }

      const singleRemove = operations.length === 1 && operations[0]?.action === 'remove';
      if (entries.length > 0 && working.length === 0 && !singleRemove) {
        const label = basename(this.pathFor(target));
        return {
          kind: 'reply',
          result: this.#batchFailure(
            target,
            `Refusing to empty ${label}: this batch would remove every entry from a previously non-empty store. ` +
              'Keep at least one entry — merge overlapping entries into a shorter one instead of removing the last one. ' +
              'To delete the final entry deliberately, remove it alone in a one-item batch.',
          ),
        };
      }

      const newTotal = unicodeLength(working.join(ENTRY_DELIMITER));
      const allRemoves = operations.every((op) => op?.action === 'remove');
      const unchangedSingle =
        operations.length === 1 &&
        working.length === entries.length &&
        working.every((e, idx) => e === entries[idx]);
      const grows = !(allRemoves || unchangedSingle);

      if (grows && newTotal > limit) {
        if (operations.length === 1 && operations[0]?.action === 'add') {
          const addText = (operations[0].content || operations[0].new_text || '').trim();
          return { kind: 'reply', result: this.#addOverflow(target, addText, limit) };
        }
        return {
          kind: 'reply',
          result: this.#batchFailure(
            target,
            `Applying all ${operations.length} operations ${overLimitText(newTotal, limit)} more. ` +
              'Add removes or shortening patches of other stale entries to the same batch, then retry.',
          ),
        };
      }

      const extra: Partial<MemoryResult> = {};
      if (Object.keys(patchedBefore).length > 0) {
        extra.patched_entries = patchedBefore;
        extra.patched_entries_after = patchedAfter;
      }
      if (Object.keys(removed).length > 0) extra.removed_entries = removed;
      return {
        kind: 'commit',
        entries: working,
        message: `Applied ${operations.length} operation(s).`,
        extra,
      };
    });
  }

  validateTarget(target: unknown, operations?: readonly MemoryBatchOperation[]): MemoryResult | null {
    if (target === null || target === undefined) {
      return {
        success: false,
        error:
          "Missing required target. Retry with target='memory' or target='user' at the top level. " +
          'For a batch, remove target from every operation; use separate calls for different stores. ' +
          'Nothing was written or staged.',
      };
    }
    if (target !== 'memory' && target !== 'user') {
      return { success: false, error: `Invalid memory target '${String(target)}'. Use 'memory' or 'user'.` };
    }
    if (Array.isArray(operations)) {
      for (let i = 0; i < operations.length; i++) {
        const opTarget = operations[i]?.target;
        if (opTarget !== undefined && opTarget !== null && opTarget !== target) {
          return {
            success: false,
            error:
              `Operation ${i + 1} names a different target than the one at the top level. ` +
              'One call writes one store: retry with separate calls for different stores. Nothing was written or staged.',
          };
        }
      }
    }
    if (!this.targetEnabled(target)) {
      const label = target === 'user' ? 'USER.md' : 'MEMORY.md';
      return { success: false, error: `Built-in ${label} writes are disabled in memory config.`, target };
    }
    return null;
  }

  #entriesRef(target: MemoryTarget): string[] {
    return target === 'user' ? this.#userEntries : this.#memoryEntries;
  }

  #setEntries(target: MemoryTarget, entries: string[]): void {
    if (target === 'user') this.#userEntries = entries;
    else this.#memoryEntries = entries;
  }

  #usage(target: MemoryTarget): string {
    return `${fmtNum(this.charCountFor(target))}/${fmtNum(this.charLimitFor(target))}`;
  }

  #consolidationFailure(response: MemoryResult): MemoryResult {
    this.#consolidationFailures += 1;
    if (this.#consolidationFailures <= MAX_CONSOLIDATION_FAILURES_PER_TURN) return response;
    return {
      success: false,
      done: true,
      error:
        `Memory consolidation failed ${this.#consolidationFailures} times this turn. Stop retrying memory calls — ` +
        'leave memory unchanged for now and continue with your reply to the user. The fact can be saved in a later turn.',
    };
  }

  #failureWithEntries(target: MemoryTarget, message: string): MemoryResult {
    return this.#consolidationFailure({
      success: false,
      error: message,
      current_entries: this.entriesFor(target),
      usage: this.#usage(target),
    });
  }

  #addOverflow(target: MemoryTarget, content: string, limit: number): MemoryResult {
    const entries = this.#entriesRef(target);
    const over = unicodeLength([...entries, content].join(ENTRY_DELIMITER)) - limit;
    return this.#failureWithEntries(
      target,
      `Memory at ${this.#usage(target)} chars; adding this entry (${unicodeLength(content)} chars) ` +
        `would exceed the limit by ${fmtNum(over)} chars. Retry as ONE 'operations' batch that removes or ` +
        `shortens (patch) stale entries from current_entries below to free at least ${fmtNum(over)} chars ` +
        'AND adds this entry — the limit is checked only on the batch result.',
    );
  }

  #batchFailure(target: MemoryTarget, message: string, closest?: string[]): MemoryResult {
    return this.#consolidationFailure({
      success: false,
      error: `${message} No operations were applied (batch is all-or-nothing).`,
      usage: this.#usage(target),
      ...(closest && closest.length > 0 ? { closest_entries: closest } : {}),
    });
  }

  #locate(entries: readonly string[], oldText: string, verb: string): number | MemoryResult {
    const { index, ambiguous } = findUniqueMatch(entries, oldText);
    if (ambiguous) {
      const matches = substringMatches(entries, oldText).map((i) => {
        const e = entries[i] as string;
        return e.length > 80 ? `${e.slice(0, 80)}...` : e;
      });
      return {
        success: false,
        error: `Multiple entries matched '${oldText}'. Be more specific.`,
        matches,
      };
    }
    if (index === null) {
      return this.#consolidationFailure(noMatchError(entries, oldText, verb, true));
    }
    return index;
  }

  #successResponse(target: MemoryTarget, message: string, extra?: Partial<MemoryResult>): MemoryResult {
    this.#consolidationFailures = 0;
    return {
      success: true,
      done: true,
      target,
      usage: formatUsagePct(this.charCountFor(target), this.charLimitFor(target)),
      entry_count: this.#entriesRef(target).length,
      message,
      ...extra,
      note: 'Write saved. This update is complete — do not repeat it.',
    };
  }

  #driftError(filePath: string, bakPath: string): MemoryResult {
    const name = basename(filePath);
    const target: MemoryTarget = name === 'USER.md' ? 'user' : 'memory';
    return {
      success: false,
      error:
        `Refusing to write ${name}: it holds an entry larger than the whole store's char limit, i.e. free-form ` +
        'text written without § delimiters (the patch tool, a shell append, a manual edit). Rewriting it would ' +
        `lose that text. A snapshot was saved to ${bakPath}. Resolve the drift first — either rewrite the file ` +
        'as a clean §-delimited list of entries, or move the extra content out — then retry.',
      drift_backup: bakPath,
      remediation:
        `Open the .bak file, integrate the missing entries into the memory tool with one add op per entry via ` +
        `memory(target='${target}', operations=[{action: 'add', content: ...}]), then remove or rewrite the original file to a clean state.`,
    };
  }

  async #mutate(
    target: MemoryTarget,
    fn: (entries: string[], limit: number) => MutateOutcome,
    options: { skipDrift?: boolean } = {},
  ): Promise<MemoryResult> {
    const filePath = this.pathFor(target);
    const lockPath = this.lockPathFor(target);
    const limit = this.charLimitFor(target);

    return withFileLock(
      lockPath,
      async () => {
        const { raw, readOk } = await readRawChecked(filePath);
        if (!readOk) {
          const name = basename(filePath);
          return {
            success: false,
            error:
              `Refusing to write ${name}: the file exists on disk but could not be read right now ` +
              '(temporarily locked by another program, a permission change, invalid/corrupt text encoding, or a ' +
              'filesystem error). Treating an unreadable file as empty and saving would wipe existing memory, ' +
              'so the write is refused. Nothing was changed — retry in a moment.',
          };
        }

        const before = parseMemoryEntries(raw);
        const oversized = !options.skipDrift && before.some((e) => unicodeLength(e) > limit);
        this.#setEntries(target, before);

        const outcome = fn(before, limit);
        if (outcome.kind === 'reply') {
          if (oversized && !outcome.result.success && outcome.result.error?.includes('chars')) {
            const bak = await writeDriftBackup(filePath, raw);
            return this.#driftError(filePath, bak);
          }
          return outcome.result;
        }

        const extra: Partial<MemoryResult> = { ...outcome.extra };
        if (oversized) {
          const beforeSet = new Set(before);
          const addsOrEdits = outcome.entries.some((e) => !beforeSet.has(e));
          if (addsOrEdits) {
            const bak = await writeDriftBackup(filePath, raw);
            return this.#driftError(filePath, bak);
          }
          const afterSet = new Set(outcome.entries);
          const dropsOversized = before.some((e) => unicodeLength(e) > limit && !afterSet.has(e));
          if (dropsOversized) {
            const bak = await writeDriftBackup(filePath, raw);
            if (bak.endsWith(BACKUP_FAILED_SUFFIX)) return this.#driftError(filePath, bak);
            extra.drift_backup = bak;
          }
        }

        // The file splits entries on a line holding only `§`: an entry with one inside, or ending on one (which joins
        // with the next entry's separator), would come back split differently. Each entry must read back as written
        // wherever it stands, between two others. Only what this change adds or edits is checked, so an older entry
        // never blocks every later write.
        const readsBack = (entry: string): boolean => {
          // Read back trimmed, as the file is read: spaces after a separator line don't hide it.
          const asRead = entry.replace(/\r\n?/g, '\n').trim();
          const parts = `x${ENTRY_DELIMITER}${asRead}${ENTRY_DELIMITER}x`.split(ENTRY_DELIMITER);
          return parts.length === 3 && parts[1] === asRead;
        };
        const unchanged = new Set(before);
        if (!outcome.entries.every((e) => unchanged.has(e) || readsBack(e))) {
          return {
            success: false,
            error:
              "An entry can't contain a line with only '§' on it: that line separates entries. Write it as separate entries.",
          };
        }

        // An older entry (written by hand or by an older version) can still start or end on a lone separator line.
        // That line is only part of a separator, and kept it would split the entry next to it on reload.
        const written = [
          ...new Set(outcome.entries.map((e) => (unchanged.has(e) ? withoutEdgeSeparators(e) : e))),
        ].filter((e) => e.length > 0);
        this.#setEntries(target, written);
        await writeEntriesAtomic(filePath, written);
        return this.#successResponse(target, outcome.message, extra);
      },
      this.#lockOptions,
    );
  }
}
