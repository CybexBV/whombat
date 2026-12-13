/**
 * Thread titles, the pure part (docs/decisions/thread-titles.md): which model writes a title, what of the thread the
 * title turn reads, and how a refresh came out. No I/O.
 */
import {
  type ChatProvider,
  type ChatRuntime,
  type ProviderModel,
  type RetitleOutcome,
  THREAD_TITLE_LINE_MAX,
  THREAD_TITLE_LINES_MAX,
  THREAD_TITLE_READ_MAX,
  type ThreadTitleContext,
  type ThreadTitleLine,
  type ThreadTitleTurn,
} from '@whombat/core';

/** Claude Code's name for its smallest model, whatever its version (Digger knows it too). */
export const CLAUDE_SMALL_MODEL = 'haiku';

/** ChatGPT's smallest models by their names, best first. */
const CODEX_SMALL: readonly RegExp[] = [/luna/i, /(^|[-_])nano([-_]|$)/i, /(^|[-_])mini([-_]|$)/i];

/**
 * What a title turn runs on: the provider's smallest, fastest model, with its least effort. Claude: Haiku. ChatGPT: the
 * small model its list offers, else the assistant's background model, else its default. A model on the person's
 * network has only itself.
 */
export function titleRuntime(
  provider: ChatProvider,
  models: readonly ProviderModel[] | null,
  backgroundModel?: string | null,
): ChatRuntime {
  if (provider === 'local') return { provider };
  const listed = models ?? [];
  const pick =
    provider === 'claude'
      ? (listed.find((m) => /haiku/i.test(m.id)) ?? null)
      : (CODEX_SMALL.map((re) => listed.find((m) => re.test(m.id))).find((m) => m) ?? null);
  const model = pick?.id ?? (provider === 'claude' ? CLAUDE_SMALL_MODEL : (backgroundModel ?? undefined));
  const effort = pick?.efforts[0];
  return { provider, ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}

/** One message of the thread as stored: whose it is, its words, and how many files it carries. */
export interface TitleSource {
  who: ThreadTitleLine['who'];
  text: string;
  files: number;
}

/** What stands for a message of files alone. */
const FILES_ONLY = '(sent a file)';

/**
 * What the title turn reads of a thread (T3 Code's way): the first message always, then the person's later messages
 * newest first, then the assistant's, each at most `THREAD_TITLE_LINE_MAX` characters and all within
 * `THREAD_TITLE_READ_MAX`, in the thread's order. `cut` when anything was left out or shortened.
 */
export function titleContext(
  turn: ThreadTitleTurn,
  previous: string | null,
  sources: readonly TitleSource[],
): ThreadTitleContext {
  let cut = false;
  const lines = sources.flatMap((s, i) => {
    const words = s.text.replace(/\s+/g, ' ').trim();
    const text = words || (s.files > 0 ? FILES_ONLY : '');
    if (!text) return [];
    const chars = [...text];
    if (chars.length > THREAD_TITLE_LINE_MAX) cut = true;
    return [{ at: i, line: { who: s.who, text: chars.slice(0, THREAD_TITLE_LINE_MAX).join('') } }];
  });
  const [first, ...rest] = lines;
  if (!first) return { turn, previous, lines: [], cut: false };
  let room = THREAD_TITLE_READ_MAX - first.line.text.length;
  const kept = [first];
  const newestFirst = [...rest].reverse();
  for (const who of ['person', 'assistant'] as const)
    for (const l of newestFirst.filter((x) => x.line.who === who)) {
      if (kept.length >= THREAD_TITLE_LINES_MAX || l.line.text.length > room) {
        cut = true;
        continue;
      }
      kept.push(l);
      room -= l.line.text.length;
    }
  kept.sort((a, b) => a.at - b.at);
  return { turn, previous, lines: kept.map((k) => k.line), cut };
}

/** How a refresh came out, from the title before it and the row after it. */
export function retitleOutcome(
  before: string | null,
  after: { title: string | null; state: string } | null,
): RetitleOutcome {
  if (!after || after.state === 'due' || after.state === 'writing') return 'later';
  if (after.state === 'failed' || !after.title) return 'failed';
  return after.title === before ? 'same' : 'new';
}
