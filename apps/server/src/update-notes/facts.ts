/**
 * What an update brought, and the Inbox item about it (docs/decisions/update-notes.md). Pure: what the box runs is
 * read in `readBoxRuns`, the rest works on values.
 *
 * - `boxChanges`: the parts that changed between what the box ran before and runs now (only parts known on both sides).
 * - `plainNote`: Whombat's own words from those facts, for when no note was written (no AI, a failed or slow turn).
 * - `updateNoteItem`: the calm heads-up, “Whombat was updated”, with the note and *See what’s new*.
 * - `shownNote`: which note the Inbox shows: the newest written one, for a week after its update.
 */
import { readFileSync } from 'node:fs';
import { release as kernelRelease } from 'node:os';
import {
  type AgentSetupStatus,
  type NeedsYouItem,
  UPDATE_NOTE_MAX,
  UPDATE_NOTE_VERSION_MAX,
  type UpdateNoteChange,
  type UpdateNoteFacts,
} from '@whombat/core';
import type { BoxRuns } from '../db/schema/index';
import { tServer } from '../i18n/catalog';

/** Digger ships with the runtime. A runner that reports Digger alone has no separate version to send. */
export function runsDiggerAlone(status: Pick<AgentSetupStatus, 'runner' | 'hermes' | 'digger'>): boolean {
  return status.runner.connected && status.hermes?.problem === 'missing' && status.digger?.ready === true;
}

/** The check behind the item. */
export const UPDATE_NOTE_CHECK = 'update.note';

/** How long the item shows after its update. */
export const UPDATE_NOTE_SHOWS_MS = 7 * 24 * 3600_000;

/** What's new, where *See what’s new* goes (the apps' `WHATS_NEW_PATH`). */
export const WHATS_NEW_HREF = '/settings/whats-new';

const cut = (v: string | undefined | null) => {
  const s = v?.trim();
  return s ? s.slice(0, UPDATE_NOTE_VERSION_MAX) : undefined;
};

/** `KEY="value"` lines of an os-release file. */
export function parseOsRelease(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1] as string] = (m[2] as string).replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  }
  return out;
}

/** What the box runs now: Whombat's version, the Hermes Agent's when known, the system's and the kernel's. */
export function readBoxRuns(whombat: string, assistant: string | null | undefined): BoxRuns {
  let os: Record<string, string> = {};
  try {
    os = parseOsRelease(readFileSync('/etc/os-release', 'utf8'));
  } catch {
    // Not every host has one: the system is then unknown.
  }
  const runs: BoxRuns = { whombat: cut(whombat) };
  const a = cut(assistant);
  if (a) runs.assistant = a;
  const system = cut(os.VERSION_ID);
  if (system) runs.system = system;
  const build = cut(os.BUILD_ID);
  if (build) runs.systemBuild = build;
  const kernel = cut(kernelRelease());
  if (kernel) runs.kernel = kernel;
  return runs;
}

/** `now` with what `earlier` knew and `now` doesn't yet (the assistant's version before a runner said). */
export function mergedRuns(earlier: BoxRuns | null | undefined, now: BoxRuns): BoxRuns {
  return { ...(earlier ?? {}), ...Object.fromEntries(Object.entries(now).filter(([, v]) => v)) };
}

/** Whether two records say the same. */
export function sameRuns(a: BoxRuns | null | undefined, b: BoxRuns): boolean {
  const keys: (keyof BoxRuns)[] = ['whombat', 'assistant', 'system', 'systemBuild', 'kernel'];
  return !!a && keys.every((k) => (a[k] ?? null) === (b[k] ?? null));
}

/** The parts the update changed, Whombat first; a part unknown on either side is left out. */
export function boxChanges(before: BoxRuns | null | undefined, after: BoxRuns): UpdateNoteChange[] {
  if (!before) return [];
  const out: UpdateNoteChange[] = [];
  const add = (part: UpdateNoteChange['part'], b?: string, a?: string, sameVersion = false) => {
    if (b && a && b !== a)
      out.push({ part, before: b, after: a, ...(sameVersion ? { sameVersion: true } : {}) });
  };
  add('whombat', before.whombat, after.whombat);
  add('assistant', before.assistant, after.assistant);
  // The system's version names its release (“26.05”); its build moves with every update of its packages.
  if (before.system && after.system && before.system !== after.system)
    add('system', before.system, after.system);
  else if (before.system === after.system) add('system', before.systemBuild, after.systemBuild, true);
  add('kernel', before.kernel, after.kernel);
  return out;
}

/** The parts a plain note names, in its words. */
function partWords(change: UpdateNoteChange, locale?: string | null): string {
  switch (change.part) {
    case 'whombat':
      return tServer(locale, 'managed.updateNote.plain.whombat', { version: change.after });
    case 'assistant':
      return tServer(locale, 'managed.updateNote.plain.assistant');
    case 'system':
      return change.sameVersion
        ? tServer(locale, 'managed.updateNote.plain.systemFixes')
        : tServer(locale, 'managed.updateNote.plain.systemNewer', { version: change.after });
    case 'kernel':
      return tServer(locale, 'managed.updateNote.plain.kernel');
  }
}

/**
 * Whombat's own words about the update (no AI): that it was updated, which parts changed and why, and where the rest
 * is. The system and the kernel are said once.
 */
export function plainNote(facts: UpdateNoteFacts, locale?: string | null): string {
  const lines: string[] = [
    tServer(locale, facts.several ? 'managed.updateNote.plain.leadSeveral' : 'managed.updateNote.plain.lead'),
  ];
  const changes = facts.changes.filter(
    (c) => !(c.part === 'kernel' && facts.changes.some((o) => o.part === 'system')),
  );
  for (const c of changes) lines.push(partWords(c, locale));
  lines.push(
    tServer(
      locale,
      facts.changelog.length ? 'managed.updateNote.plain.whatsNew' : 'managed.updateNote.plain.whatsNewAll',
    ),
  );
  return clip(lines.join(' '), UPDATE_NOTE_MAX);
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/** A note as the assistant wrote it, made safe to show: one paragraph, no release ids, at most the item's body. */
export function cleanNote(note: string): string {
  return clip(note.replace(/\s+/g, ' ').trim(), UPDATE_NOTE_MAX);
}

/** Whether a note names a release by its id (`whombat-20261129.3`), which the person never needs. */
export function namesRelease(note: string): boolean {
  return /\bwhombat-\d{8}\.\d+\b/i.test(note);
}

/** One note as the Inbox reads it. */
export interface NoteRow {
  releaseId: string;
  installedAt: Date;
  facts: UpdateNoteFacts;
  state: 'writing' | 'written' | 'plain';
  note: string | null;
}

/** The item's words in a locale. */
export function updateNoteWords(locale?: string | null) {
  return {
    title: tServer(locale, 'managed.updateNote.title'),
    open: tServer(locale, 'managed.updateNote.open'),
  };
}

/** The item (pure): one per update, its body the note, or Whombat's own words when none was written. */
export function updateNoteItem(row: NoteRow, locale?: string | null): NeedsYouItem {
  const words = updateNoteWords(locale);
  const body = row.state === 'written' && row.note ? cleanNote(row.note) : plainNote(row.facts, locale);
  return {
    id: `update_note:${row.releaseId}`.slice(0, 200),
    ref: { kind: 'update_note', id: row.releaseId },
    kind: 'alert',
    severity: 'info',
    nature: 'fyi',
    title: words.title,
    body,
    at: row.installedAt.toISOString(),
    actions: [{ id: 'whats_new', label: words.open, style: 'secondary', kind: 'open', href: WHATS_NEW_HREF }],
    href: WHATS_NEW_HREF,
  };
}

/**
 * The note the Inbox shows (pure): the newest update's, once it is written or told plainly, for a week after it
 * installed. A newer update's note takes an older one's place, read or not; one still being written shows nothing yet.
 */
export function shownNote<T extends NoteRow>(rows: readonly T[], now: Date): T | null {
  const newest = [...rows].sort((a, b) => b.installedAt.getTime() - a.installedAt.getTime())[0];
  if (!newest || newest.state === 'writing') return null;
  if (now.getTime() - newest.installedAt.getTime() >= UPDATE_NOTE_SHOWS_MS) return null;
  return newest;
}
