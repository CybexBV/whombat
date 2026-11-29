/**
 * The last lines an agent may end a reply with (docs/decisions/concise-replies.md CNR-04, CNR-15;
 * docs/decisions/dusty-replies.md): `MORE: what you left out` offers “More detail”, `REPLIES: Yes, add it | Another day`
 * offers quick replies. They are read off whichever way the reply is posted (the runner's final text, `post_message`,
 * `reply_in_thread`) and never show in the message. Pure.
 */
import { MORE_HINT_MAX, SUGGESTION_MAX, SUGGESTIONS_MAX } from './message.js';

/** What a reply says, and what its last lines offer under it. */
export type EndLines = { text: string; more: string | null; replies: string[] };

/**
 * One end line, the way models actually write it: any case, bold or italic around the label (`**REPLIES:**`,
 * `**Replies**:`), the whole line in backticks (the prompt shows it that way), spaces anywhere.
 */
const END_LINE =
  /^[ \t]*[*_`]*[ \t]*(more|replies)[ \t]*[*_`]*[ \t]*:[ \t]*[*_`]*[ \t]*(.*?)[ \t]*[*_`]*[ \t]*$/i;

/** Quotes, backticks and emphasis models put around one answer. */
const ANSWER_EDGES = /^[\s“"'‘`*_]+|[\s”"'’`*_]+$/g;

/**
 * A reply with its last `MORE:` and `REPLIES:` lines taken off, in either order, each read once. A line further up is
 * part of the reply. An empty line offers nothing. An answer that wouldn't fit as a button is left out rather than
 * failing the post, which would lose the reply.
 */
export function splitEndLines(reply: string): EndLines {
  const lines = reply.replace(/\s+$/, '').split('\n');
  let more: string | null = null;
  let replies: string[] = [];
  const seen = new Set<string>();
  while (lines.length) {
    const m = END_LINE.exec(lines.at(-1) ?? '');
    const kind = m?.[1]?.toLowerCase();
    if (!m || !kind || seen.has(kind)) break;
    seen.add(kind);
    const value = (m[2] ?? '').trim();
    if (kind === 'more') more = value.slice(0, MORE_HINT_MAX).trim() || null;
    else replies = quickReplies(value);
    lines.pop();
  }
  return { text: lines.join('\n').trim(), more, replies };
}

function quickReplies(line: string): string[] {
  const out: string[] = [];
  for (const raw of line.split('|')) {
    const r = raw.replace(ANSWER_EDGES, '');
    if (r && r.length <= SUGGESTION_MAX && !out.includes(r)) out.push(r);
  }
  return out.slice(0, SUGGESTIONS_MAX);
}
