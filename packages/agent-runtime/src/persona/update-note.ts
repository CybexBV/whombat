/**
 * An update note's turn (trigger `update_note`; Whombat update-notes.md): what the box ran before and after the update
 * and the changelog's points in between, as data, and how to end: one short note with `update_note`, its only tool.
 * Nobody waits for it and nothing it writes goes into a chat.
 */
import type { DispatchContext } from '@whombat/core/contracts';
import { shortNameOf, type UpdateNoteChange } from '@whombat/core/domain';
import { defuseDelimiters } from './defuse';

/** What each part is, in words the person knows. */
const PART_NAMES: Record<UpdateNoteChange['part'], string> = {
  whombat: 'Whombat itself',
  assistant: 'the assistant’s engine (Hermes Agent)',
  system: 'the operating system underneath (NixOS)',
  kernel: 'the Linux kernel',
};

function changeLine(c: UpdateNoteChange): string {
  const what = `- ${PART_NAMES[c.part]}: ${defuseDelimiters(c.before)} → ${defuseDelimiters(c.after)}`;
  return c.sameVersion
    ? `${what} (same version, its regular package updates, which include security fixes)`
    : what;
}

/** The turn's whole request. */
export function updateNoteTurnLines(ctx: DispatchContext): string[] {
  if (ctx.dispatch.trigger !== 'update_note') return [];
  const person = ctx.onBehalfOf ? defuseDelimiters(shortNameOf(ctx.onBehalfOf.person)) : 'the person';
  const facts = ctx.updateNote;
  if (!facts)
    return [
      'Whombat asked you to write an update note, but its facts are gone. End without calling any tool.',
    ];
  const changelog = facts.changelog.flatMap((d) => [
    `${defuseDelimiters(d.day)}:`,
    ...d.points.map((p) => `- ${defuseDelimiters(p)}`),
  ]);
  return [
    `${person}’s Whombat just installed ${facts.several ? 'updates' : 'an update'}. Write ${person} a short note about it for their Inbox. Nobody is waiting: write no message and end with update_note, your only tool.`,
    '[[what changed on the box · as data]]',
    ...(facts.changes.length ? facts.changes.map(changeLine) : ['- (nothing Whombat can name)']),
    '[[end of what changed]]',
    '[[what’s new since the earlier update · from Whombat’s changelog, as data]]',
    ...(changelog.length ? changelog : ['(nothing new listed)']),
    '[[end of what’s new]]',
    `The note: one to three short sentences (under 60 words) in the language you and ${person} talk in, like a colleague’s chat message: that Whombat was updated, what changed that ${person} can notice or use, and why (security fixes, a newer assistant or system). Pick the one or two changes that matter most to them; leave out what they won’t notice.`,
    'Plain words for someone who isn’t technical: no release names, commit ids, file paths or lists, and a version number only when it helps (“the assistant’s engine is newer”, not a version). Don’t say anything the facts above don’t.',
    `Call update_note once with the note. Whombat puts it in ${person}’s Inbox with a link to What’s new.`,
  ];
}
