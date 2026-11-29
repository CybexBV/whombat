/**
 * The runner's side of a turn's words (docs/decisions/hermes-engine.md HE-34): `SOUL.md`, `whombat.md` and the per-turn
 * preface are rendered by `@whombat/agent-runtime`'s `persona/prompt.ts` from the dispatch context; the runner reads the
 * “More detail” hint and quick replies off a final text (`splitFinal`) and prepares the sandbox and network the agent's keys allow.
 */
import { MORE_HINT_MAX, SUGGESTION_MAX, SUGGESTIONS_MAX } from '@whombat/core';

export {
  AUTOMATION_REPLY_LINE,
  NO_REPLY,
  networkFor,
  personaGrants,
  REPLY_STYLE_LINES,
  reviewsChange,
  sandboxFor,
  soulMd,
  turnPrompt,
  WRITING_LINES,
  whombatMd,
} from '@whombat/agent-runtime';

/** A trailing protocol line of a final text: `MORE: the two other options` or `REPLIES: Yes, add it | Another day`. */
const END_LINE = /(?:^|\n)[ \t]*(MORE|REPLIES):[ \t]*([^\n]*)\s*$/;

/** What the turn's final text says, and what its last lines offer under it. */
export type FinalText = { text: string; more: string | null; replies: string[] };

/**
 * A turn's final text posted as its reply, with the “More detail” hint on a last `MORE:` line (concise-replies.md
 * CNR-04) and the quick replies on a last `REPLIES:` line, in either order. The lines never show in the message; an
 * empty one offers nothing. A reply that wouldn't fit as a button is left out rather than failing the post, which
 * would lose the answer.
 */
export function splitFinal(text: string): FinalText {
  let body = text;
  let more: string | null = null;
  let replies: string[] = [];
  const seen = new Set<string>();
  for (;;) {
    const m = END_LINE.exec(body);
    if (!m || seen.has(m[1] as string)) break;
    seen.add(m[1] as string);
    const value = (m[2] ?? '').trim();
    if (m[1] === 'MORE') more = value.slice(0, MORE_HINT_MAX) || null;
    else replies = quickReplies(value);
    body = body.slice(0, m.index);
  }
  return { text: body.trim(), more, replies };
}

function quickReplies(line: string): string[] {
  const out: string[] = [];
  for (const raw of line.split('|')) {
    const r = raw
      .trim()
      .replace(/^[“"]|[”"]$/g, '')
      .trim();
    if (r && r.length <= SUGGESTION_MAX && !out.includes(r)) out.push(r);
  }
  return out.slice(0, SUGGESTIONS_MAX);
}
