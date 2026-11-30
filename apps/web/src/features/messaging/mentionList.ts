/**
 * The `@` list of a channel's composer (docs/app/decisions/members-channels.md): while the word before the caret starts
 * with `@`, the people and the assistant whose names start with what follows it. Choosing one puts `@Name ` in its
 * place, the form a mention takes everywhere (`mentionNameOf`), or the person's full name when someone else there is
 * mentioned by the same word (`mentionInsertName`).
 */
import { mentionInsertName, mentionNameOf, type Principal } from '@whombat/core';

/** The `@word` the caret is in: where its `@` is and what follows it, in lower case; null when it isn't in one. */
export function activeMention(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, Math.max(0, Math.min(caret, text.length)));
  const m = /(?:^|\s)@([\p{L}\p{N}._-]*)$/u.exec(before);
  if (!m) return null;
  const query = m[1] ?? '';
  return { start: before.length - query.length - 1, query: query.toLowerCase() };
}

/** Someone an `@` can name: a person or the assistant. */
export type Mentionable = Extract<Principal, { kind: 'agent' | 'person' }>;

/**
 * Who a channel's `@` can offer: the people `channels.people` names there (the owner, the members) and the
 * Whombat's assistant, never the owner's other agents (their bootstrap lists those too), nor a member who was removed.
 */
export function channelMentionables(
  principals: readonly Principal[],
  people: readonly { id: string; removed?: boolean }[],
): Mentionable[] {
  const here = new Set(people.filter((p) => !p.removed).map((p) => p.id));
  return principals.filter((p): p is Mentionable => p.kind !== 'system' && here.has(p.id));
}

/** Who matches: the assistant first, then people by name; never the viewer, never a system actor. */
export function mentionMatches(
  people: readonly Principal[],
  query: string,
  viewerId: string | undefined,
  max = 6,
): Mentionable[] {
  const q = query.toLowerCase();
  const hits = people.filter((p): p is Mentionable => {
    if (p.kind === 'system' || p.id === viewerId) return false;
    if (!q) return true;
    const names = [mentionNameOf(p), ...p.name.split(/\s+/)];
    return names.some((n) => n.toLowerCase().startsWith(q));
  });
  const rank = (p: Principal) => (p.kind === 'agent' ? 0 : 1);
  return [...hits].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, max);
}

/**
 * The draft with the `@word` at `start` (up to the caret) replaced by `@Name `, and where the caret goes. `among` is who
 * else the `@` list offers, so a name two of them share goes in as the full name.
 */
export function insertMention(
  text: string,
  start: number,
  caret: number,
  target: Mentionable,
  among: readonly Principal[] = [],
): { text: string; caret: number } {
  const targets = among.filter((p): p is Mentionable => p.kind !== 'system');
  const insert = `@${mentionInsertName(target, targets)} `;
  const after = text.slice(caret).replace(/^\S*\s?/u, '');
  return { text: text.slice(0, start) + insert + after, caret: start + insert.length };
}
