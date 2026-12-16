/**
 * The line a thread's row says while work handed to T3 Code goes on from it: who is at work, what it does now in a few
 * words, whether it moves, and when it waits for the person. Shared by web and mobile. Pure.
 */
import type { Handoff } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { currentStep, handoffMinutes, pullRequestLabel, T3_CODE_NAME } from './handoff';
import { clientTree } from './i18n/catalog';
import { WORK_AREA_WORDS } from './i18n/messages/chatWork/work';
import { jobDoing } from './job';

/** The work line's words in a locale (English when none is given). */
const lineWords = (locale?: string | null) => clientTree(locale, WORK_AREA_WORDS).workLine;
type LineWords = ReturnType<typeof lineWords>;

/* The work line ----------------------------------------------------------------------------------------------------- */

export interface WorkLine {
  /** `T3 Code`: the first word, a little stronger. */
  who: string;
  /** After it: `running the tests`, `needs your OK`. */
  text: string;
  /** `warn`: it waits for the person (amber); `live`: at work; `calm`: waits for something else. */
  tone: 'live' | 'warn' | 'calm';
  /** The clock's start (`12m`); null without one. */
  since: number | null;
  /** At work now: a soft sweep says it moves (T3 Code gives no count to draw); false while it waits. */
  moving: boolean;
  /** Every word once, for a screen reader: “T3 Code, running the tests, 12 minutes”. */
  spoken: string;
}

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

const lowerFirst = (s: string) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/** What T3 Code does now, in a few words, in a locale (English when none is given): its step, else its state. */
export function handoffDoing(h: Handoff, locale?: string | null): { text: string; tone: WorkLine['tone'] } {
  const words = lineWords(locale);
  switch (h.state) {
    case 'needs_ok':
      return { text: words.needsOk, tone: 'warn' };
    case 'asked':
      return { text: words.asked, tone: 'live' };
    case 'checks': {
      const doing = jobDoing(h, locale);
      if (doing) return { text: doing, tone: 'calm' };
      const prs = h.pullRequests.map(pullRequestLabel).filter((l): l is string => !!l);
      return {
        text: prs.length ? interpolate(words.checksOn, { prs: prs.join(', ') }) : words.checks,
        tone: 'calm',
      };
    }
    case 'finishing':
      return { text: words.finishing, tone: 'live' };
    case 'ended':
      return { text: words.finished, tone: 'calm' };
    default: {
      // A failed check it fixes, else the step it is on now.
      const doing = jobDoing(h, locale);
      if (doing) return { text: doing, tone: 'live' };
      const step = currentStep(h);
      return { text: step ? lowerFirst(step.text) : words.working, tone: 'live' };
    }
  }
}

function spokenOf(who: string, text: string, since: number | null, nowMs: number, words: LineWords): string {
  const minutes = since !== null ? Math.max(1, Math.floor((nowMs - since) / 60_000)) : null;
  return [who, text, minutes ? words.minutes(minutes, { count: minutes }) : null].filter(Boolean).join(', ');
}

/**
 * The work line of a thread's row, or null when nothing goes on from it, in a locale (English when none is given):
 * work handed to T3 Code, the job that waits for the person first. `handoffs`: the thread's own (`threadHandoffs`).
 */
export function threadWorkLine(
  handoffs: readonly Handoff[],
  nowMs: number,
  locale?: string | null,
): WorkLine | null {
  const words = lineWords(locale);
  const active = handoffs.filter((h) => h.state !== 'ended');
  const handoff = active.find((h) => h.state === 'needs_ok') ?? active[0] ?? null;
  if (!handoff) return null;
  const { text, tone } = handoffDoing(handoff, locale);
  const doing =
    active.length > 1 && tone !== 'warn' ? interpolate(words.jobs, { text, count: active.length }) : text;
  const since = tone === 'live' ? ms(handoff.since) : null;
  return {
    who: T3_CODE_NAME,
    text: doing,
    tone,
    since,
    moving: tone === 'live',
    spoken: spokenOf(T3_CODE_NAME, doing, since, nowMs, words),
  };
}

/** The work line's clock: `12m`, `1h 05m`. */
export const workClock = (fromMs: number, nowMs: number): string => handoffMinutes(fromMs, nowMs);
