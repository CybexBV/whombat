/**
 * Naming someone in a channel's box (Whombat members-channels.md; app members-channels.md): typing `@` and the
 * start of a name lists the people of the channels who match (the assistant among them), and picking one puts `@Name `
 * in place of what was typed. Nobody is addressed unless named: the assistant answers when it is. Pure.
 */
import { type ChannelPerson, mentionInsertName } from '@whombat/core';

/** The most names the list shows at once. */
export const MENTION_SUGGESTIONS_MAX = 5;

/** The `@word` being typed at the end of the text, or null: `@` at the start or after a space, then no space. */
export function mentionQuery(text: string): { query: string; start: number } | null {
  const m = /(^|\s)@([^\s@]{0,40})$/u.exec(text);
  if (!m) return null;
  const query = m[2] ?? '';
  return { query, start: text.length - query.length - 1 };
}

/** How a person is named: their short name (`@Noor`), the assistant by its name (`@Dusty`). */
export function mentionName(p: Pick<ChannelPerson, 'kind' | 'name' | 'shortName'>): string {
  return p.kind === 'agent' ? p.name : p.shortName;
}

/**
 * Who matches what is typed after `@`, the viewer and removed members left out: names that start with it first (the
 * assistant first among equals), then names with a word that starts with it; at most `MENTION_SUGGESTIONS_MAX`.
 */
export function mentionSuggestions(
  people: readonly ChannelPerson[],
  query: string,
  viewerId: string | null,
): ChannelPerson[] {
  const q = fold(query);
  const scored: { p: ChannelPerson; score: number }[] = [];
  for (const p of people) {
    if (p.id === viewerId || p.removed) continue;
    const short = fold(mentionName(p));
    const full = fold(p.name);
    const score = short.startsWith(q)
      ? 0
      : full.startsWith(q)
        ? 1
        : full.split(/\s+/).some((w) => w.startsWith(q))
          ? 2
          : -1;
    if (score >= 0) scored.push({ p, score: score * 2 + (p.kind === 'agent' ? 0 : 1) });
  }
  return scored
    .sort((a, b) => a.score - b.score || a.p.name.localeCompare(b.p.name))
    .slice(0, MENTION_SUGGESTIONS_MAX)
    .map((s) => s.p);
}

/**
 * The text with the `@word` being typed replaced by the picked person's name and a space: their full name when someone
 * else among `people` is named by the same word, so the mention names only them.
 */
export function withMention(
  text: string,
  start: number,
  p: Pick<ChannelPerson, 'id' | 'kind' | 'name' | 'shortName'>,
  people: readonly Pick<ChannelPerson, 'id' | 'kind' | 'name' | 'shortName'>[] = [],
) {
  return `${text.slice(0, start)}@${mentionInsertName(p, people)} `;
}

function fold(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLocaleLowerCase();
}
