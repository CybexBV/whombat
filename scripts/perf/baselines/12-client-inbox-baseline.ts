/**
 * Frozen pre-optimization Path 12 baseline (exact behavior at commit `d2a0de3b8f`, before
 * `clientTree` caching, `DoneWhenFormatter`, single-pass `inboxRows`, and O(N+K) `mergeLogLines`).
 *
 * Used by `scripts/perf/paths/12-client-inbox-cache.ts` and `scripts/perf/tests/12-client-inbox-cache.test.ts`
 * so reproducible before/after benchmarks and equivalence checks measure the actual integrated
 * `@whombat/client` production implementation against the original baseline.
 */
import {
  type InboxRow,
  type InboxRowOptions,
  plainLinks,
  type RowStatus,
  type RowStatusKind,
  splitRepoTitle,
  threadIconFields,
} from '@whombat/client/chat/inbox';
import { canSettle } from '@whombat/client/chat/settle';
import { threadTitle } from '@whombat/client/chat/threads';
import { currentStep, T3_CODE_NAME } from '@whombat/client/handoff';
import { CHAT_AREA_WORDS } from '@whombat/client/i18n/messages/chatWork/chat';
import { WORK_AREA_WORDS } from '@whombat/client/i18n/messages/chatWork/work';
import { readTree } from '@whombat/client/i18n/tree';
import {
  type ChatThread,
  chatThreadHref,
  daysAgo,
  formatClock,
  formatDate,
  formatLocaleOf,
  formatShortWeekday,
  type Handoff,
  type HandoffOutcome,
  interpolate,
  type RunLogLine,
  toDate,
  zonedParts,
} from '@whombat/core';

function uncachedChatTree(locale?: string | null) {
  return readTree(
    { en: CHAT_AREA_WORDS.en, nl: CHAT_AREA_WORDS.nl },
    CHAT_AREA_WORDS.prefix,
    CHAT_AREA_WORDS.tree,
    locale,
  );
}

function uncachedWorkTree(locale?: string | null) {
  return readTree(
    { en: WORK_AREA_WORDS.en, nl: WORK_AREA_WORDS.nl },
    WORK_AREA_WORDS.prefix,
    WORK_AREA_WORDS.tree,
    locale,
  );
}

function locShortWeekdayBaseline(
  at: string | Date | number,
  timeZone: string,
  locale?: string | null,
): string {
  if (!locale) return formatShortWeekday(at, timeZone);
  return new Intl.DateTimeFormat(formatLocaleOf(locale), { weekday: 'short', timeZone })
    .format(toDate(at))
    .replace(/\.$/, '');
}

function locDateBaseline(
  at: string | Date | number,
  timeZone: string,
  now: Date | number,
  locale?: string | null,
): string {
  if (!locale) return formatDate(at, timeZone, { now: toDate(now) });
  const d = toDate(at);
  const sameYear = zonedParts(d, timeZone).year === zonedParts(now, timeZone).year;
  return new Intl.DateTimeFormat(formatLocaleOf(locale), {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
    timeZone,
  })
    .format(d)
    .replace(/\.$/, '');
}

export function doneWhenBaseline(
  at: string,
  now: Date | number,
  timeZone: string,
  locale?: string | null,
): string {
  const days = daysAgo(at, now, timeZone);
  if (days <= 0) return formatClock(at, timeZone);
  if (days < 7) return locShortWeekdayBaseline(at, timeZone, locale);
  return locDateBaseline(at, timeZone, now, locale);
}

const msOf = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

const ENDED_KIND: Record<HandoffOutcome, RowStatusKind> = {
  completed: 'done',
  failed: 'failed',
  stopped: 'stopped',
};

function inboxWordsBaseline(locale?: string | null) {
  const w = uncachedChatTree(locale).inbox;
  return {
    waitingForYou: w.waitingForYou,
    working: w.working,
    done: w.done,
    waitingChecks: w.waitingChecks,
    didntFinish: w.didntFinish,
    stopped: w.stopped,
    noReply: w.noReply,
    yourMessage: w.yourMessage,
  };
}

const INBOX_WORDS_BASELINE = inboxWordsBaseline();

function rowStatusBaseline(
  t: Pick<ChatThread, 'waiting' | 'working' | 'handedOver' | 'job' | 'last'>,
  handoffs: readonly Handoff[],
  o: { live: boolean; me: string | null | undefined; agentName: string; locale?: string | null },
): RowStatus | null {
  const words = o.locale ? inboxWordsBaseline(o.locale) : INBOX_WORDS_BASELINE;
  const w = uncachedChatTree(o.locale).inbox;
  const hw = uncachedWorkTree(o.locale).handoff;
  const t3 = T3_CODE_NAME;
  const active = handoffs.filter((h) => h.state !== 'ended');
  const needsOk = active.find((h) => h.state === 'needs_ok');
  if (t.waiting || needsOk) {
    const line =
      !t.waiting && needsOk
        ? needsOk.asks
          ? interpolate(hw.approveAsks, { t3, asks: needsOk.asks })
          : interpolate(hw.approve, { t3 })
        : null;
    return { kind: 'waiting', words: words.waitingForYou, named: false, since: null, line };
  }
  if (t.working || o.live) {
    const stageWorking = uncachedChatTree(o.locale).stage.working;
    return {
      kind: 'working',
      words: interpolate(stageWorking, { assistant: o.agentName }),
      named: true,
      since: null,
      line: null,
    };
  }
  const doing = active.filter((h) => h.state !== 'checks');
  const now = doing.at(-1);
  if (now) {
    const step = currentStep(now);
    const said =
      now.state === 'finishing'
        ? interpolate(hw.lineFinishing, { t3 })
        : now.state === 'asked'
          ? interpolate(hw.lineAsked, { t3, agentName: o.agentName })
          : interpolate(w.t3Working, { t3 });
    return {
      kind: 'working',
      words: said,
      named: true,
      since: now.state === 'working' ? msOf(now.since) : null,
      line: now.state === 'asked' ? now.asks : (step?.text ?? null),
    };
  }
  if (active.length)
    return { kind: 'checks', words: words.waitingChecks, named: false, since: null, line: null };
  if (t.handedOver) return { kind: 'working', words: words.working, named: false, since: null, line: null };
  const job = t.job ?? null;
  let outcome: HandoffOutcome | null = job?.outcome ?? null;
  let endedAt = msOf(job?.endedAt);
  for (const h of handoffs) {
    const at = msOf(h.endedAt);
    if (h.state === 'ended' && h.outcome && at !== null && (endedAt === null || at > endedAt)) {
      outcome = h.outcome;
      endedAt = at;
    }
  }
  if (!outcome || endedAt === null) return null;
  const wrote = t.last && t.last.authorId === o.me ? msOf(t.last.at) : null;
  if (wrote !== null && wrote > endedAt) return null;
  const kind = ENDED_KIND[outcome];
  const said = kind === 'done' ? words.done : kind === 'failed' ? words.didntFinish : words.stopped;
  return { kind, words: said, named: false, since: null, line: null };
}

function whoOfBaseline(id: string, o: InboxRowOptions): string {
  if (id === o.me) return uncachedChatTree(o.locale).inbox.you;
  if (id === o.agentId) return o.agentName;
  return o.nameOf?.(id) || uncachedChatTree(o.locale).inbox.someone;
}

/** Exact pre-optimization `inboxRows` baseline. */
export function inboxRowsBaseline(
  threads: readonly ChatThread[],
  unread: ReadonlyMap<string, number>,
  o: InboxRowOptions,
): InboxRow[] {
  const words = o.locale ? inboxWordsBaseline(o.locale) : INBOX_WORDS_BASELINE;
  const byRoot = new Map<string, Handoff[]>();
  for (const h of o.handoffs ?? []) if (h.rootId) byRoot.set(h.rootId, [...(byRoot.get(h.rootId) ?? []), h]);
  return threads.map((t) => {
    const last = t.last;
    let who: string | null;
    let line: string;
    if (last) {
      who = whoOfBaseline(last.authorId, o);
      line = plainLinks(last.text);
    } else if (t.authorId === o.me) {
      who = null;
      line = t.working ? '' : words.noReply;
    } else {
      who = null;
      line = interpolate(uncachedChatTree(o.locale).inbox.fromLine, { name: whoOfBaseline(t.authorId, o) });
    }
    const title =
      t.title?.text ||
      plainLinks(threadTitle(t.text)) ||
      (t.authorId === o.me
        ? words.yourMessage
        : interpolate(uncachedChatTree(o.locale).inbox.messageFrom, { name: whoOfBaseline(t.authorId, o) }));
    const split = splitRepoTitle(title, t.repo?.name);
    const handed = byRoot.get(t.rootId) ?? [];
    const live = o.live?.(t.rootId) ?? false;
    const status = rowStatusBaseline(t, handed, { live, me: o.me, agentName: o.agentName, locale: o.locale });
    const working =
      t.working ||
      live ||
      !!t.handedOver ||
      handed.some((h) => h.state !== 'ended' && h.state !== 'needs_ok');
    const waiting = !!t.waiting || status?.kind === 'waiting';
    return {
      rootId: t.rootId,
      href: chatThreadHref(t.room, t.rootId),
      title,
      renamed: t.title?.by === 'person',
      who,
      line,
      when: doneWhenBaseline(t.lastAt, o.now, o.timeZone, o.locale),
      unread: t.rootId === o.openRootId ? 0 : (unread.get(t.rootId) ?? 0),
      waiting,
      working,
      status,
      settleable: canSettle(t) && !working && !handed.some((h) => h.state === 'needs_ok'),
      markable: t.authorId !== o.me || (!!last && last.authorId !== o.me) || t.replyCount > 0,
      shownWho: last && last.authorId === o.agentId ? null : who,
      titleHead: split.head,
      titleTail: split.tail,
      ...threadIconFields(t),
    };
  });
}

/** Exact pre-optimization `mergeLogLines` baseline. */
export function mergeLogLinesBaseline(
  lines: readonly RunLogLine[],
  incoming: readonly RunLogLine[],
  cap = 500,
): RunLogLine[] {
  const known = new Set(lines.map((l) => l.seq));
  const fresh = incoming.filter((l) => !known.has(l.seq));
  if (!fresh.length) return lines as RunLogLine[];
  const merged = [...lines, ...fresh].sort((a, b) => a.seq - b.seq);
  return merged.length > cap ? merged.slice(merged.length - cap) : merged;
}
