/**
 * The last lines an agent may end a reply with (docs/decisions/dusty-replies.md): `MORE: what you left out` offers
 * “More detail”, `REPLIES: Yes, add it | Another day` offers quick replies. They are read off whichever way the reply
 * is posted (the runner's final text, `post_message`, `reply_in_thread`, `post_card`) and never show in the message.
 * Pure.
 */
/** Most quick replies an agent can offer under a message. */
export const SUGGESTIONS_MAX = 3;

/** Longest quick reply, in characters. */
export const SUGGESTION_MAX = 80;

/** Longest note an agent leaves about what its short reply left out. */
export const MORE_HINT_MAX = 200;

/** What a reply says, and what its last lines offer under it. */
export type EndLines = { text: string; more: string | null; replies: string[] };

/**
 * One end line, the way models actually write it: any case, bold or italic around the label (`**REPLIES:**`,
 * `**Replies**:`), the whole line in backticks (the prompt shows it that way), spaces anywhere. The groups: what opens
 * before the label, the label, what follows it before the colon, what follows the colon, the rest.
 */
const END_LINE = /^[ \t]*([*_`]*)[ \t]*(more|replies)[ \t]*([*_`]*)[ \t]*:[ \t]*([*_`]*)(.*)$/i;

/**
 * Pairs a model puts around one answer (or around the whole line). Only a pair that opens and closes the answer is
 * taken off, and only when the answer has no other of its closing mark inside: `Add “Dentist”` and ``Restart `nginx` ``
 * stay whole.
 */
const PAIRS: readonly (readonly [string, string])[] = [
  ['**', '**'],
  ['__', '__'],
  ['`', '`'],
  ['“', '”'],
  ['‘', '’'],
  ['„', '”'],
  ['«', '»'],
  ['"', '"'],
  ["'", "'"],
  ['*', '*'],
  ['_', '_'],
];

/** The text inside the pairs that wrap all of it, as often as they do. */
function unwrapped(value: string): string {
  let out = value.trim();
  for (;;) {
    const pair = PAIRS.find(
      ([open, close]) =>
        out.length > open.length + close.length &&
        out.startsWith(open) &&
        out.endsWith(close) &&
        !out.slice(open.length, out.length - close.length).includes(close),
    );
    if (!pair) return out;
    out = out.slice(pair[0].length, out.length - pair[1].length).trim();
  }
}

/**
 * One line read as an end line, or null. `MORE:` counts only in upper case or emphasised (`**More:**`), so a last line
 * of the reply that happens to start with “More:” stays text; `REPLIES:` counts in any case.
 */
function endLine(line: string): { kind: 'more' | 'replies'; value: string } | null {
  const m = END_LINE.exec(line);
  if (!m) return null;
  const [, open = '', label = '', mid = '', post = '', rest = ''] = m;
  const kind = label.toLowerCase() as 'more' | 'replies';
  if (kind === 'more' && label !== 'MORE' && !open) return null;
  // Marks right after the colon are the label's only when they close what opened before it (`**REPLIES:**`); else
  // they open the first answer (`REPLIES: **Yes** | **No**`) and stay with it.
  const close = [...open].reverse().join('');
  const closedAtColon = !!open && mid !== close && post.startsWith(close);
  let value = (closedAtColon ? post.slice(close.length) : post) + rest;
  value = value.trim();
  // A mark opened before the label and not closed around it (`` `REPLIES: Yes | No` ``) closes at the line's end.
  if (open && mid !== close && !closedAtColon && value.endsWith(close))
    value = value.slice(0, -close.length).trim();
  return { kind, value };
}

/**
 * A reply with its last `MORE:` and `REPLIES:` lines taken off, in either order, each read once; blank lines between
 * or after them don't matter. A line further up is part of the reply. An empty line offers nothing. An answer that
 * wouldn't fit as a button is left out rather than failing the post, which would lose the reply.
 */
export function splitEndLines(reply: string): EndLines {
  const lines = reply.replace(/\r\n?/g, '\n').split('\n');
  let more: string | null = null;
  let replies: string[] = [];
  const seen = new Set<string>();
  for (;;) {
    while (lines.length && !(lines.at(-1) ?? '').trim()) lines.pop();
    const line = lines.length ? endLine(lines.at(-1) ?? '') : null;
    if (!line || seen.has(line.kind)) break;
    seen.add(line.kind);
    if (line.kind === 'more') more = unwrapped(line.value).slice(0, MORE_HINT_MAX).trim() || null;
    else replies = quickReplies(line.value);
    lines.pop();
  }
  return { text: lines.join('\n').trim(), more, replies };
}

function quickReplies(line: string): string[] {
  const out: string[] = [];
  for (const raw of line.split('|')) {
    const r = unwrapped(raw);
    if (r && r.length <= SUGGESTION_MAX && !out.includes(r)) out.push(r);
  }
  return out.slice(0, SUGGESTIONS_MAX);
}
