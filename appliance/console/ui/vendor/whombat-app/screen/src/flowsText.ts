/**
 * The Software page's numbers, times and sentences (FlowsView.tsx), in the screen's words.
 */

import { screenFormatLocale } from './i18n/catalog';
import type { DeskFlowJob, DeskFlowNews, DeskFlowsView } from './types';
import { agoText, fillWords, screenNumberText, type screenWords } from './words';

export type Words = ReturnType<typeof screenWords>;
export type FlowWords = Words['flows'];

/* Numbers and times ---------------------------------------------------------------------------------------------- */

export const integers = new Map<string, Intl.NumberFormat>();
export function whole(n: number, locale: string | undefined): string {
  const tag = screenFormatLocale(locale);
  let format = integers.get(tag);
  if (!format) {
    format = new Intl.NumberFormat(tag, { maximumFractionDigits: 0 });
    integers.set(tag, format);
  }
  return format.format(Math.round(n));
}

/** “847”, “41k”, “1.2 M”. */
export function shortCount(n: number, locale?: string): string {
  if (n >= 1e6) return `${screenNumberText(Math.round(n / 1e5) / 10, locale)} M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}k`;
  if (n >= 1e3) return `${screenNumberText(Math.round(n / 1e2) / 10, locale)}k`;
  return String(Math.round(n));
}

export const parse = (iso: string | undefined) => (iso ? Date.parse(iso) : Number.NaN);

/** How long something has been going: “35 s”, “18 min”, “1 h 10 min”. */
export function elapsed(
  since: string | undefined,
  now: number,
  words: Words,
  locale: string | undefined,
): string | undefined {
  const at = parse(since);
  if (!Number.isFinite(at)) return undefined;
  const s = Math.max(0, Math.floor((now - at) / 1000));
  return s < 60 ? fillWords(words.flows.seconds, { n: s }) : agoText(at, now, locale);
}

/** Remaining time for a running build step: “~45s left”, “~2m 15s left”, “~14m left”, “~1h 5m left”. */
export function etaText(seconds: number | undefined, fw: FlowWords): string | undefined {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return undefined;
  const s = Math.max(5, Math.round(seconds));
  if (s < 60) return fillWords(fw.eta.left, { t: fillWords(fw.eta.sec, { s }) });
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 10 && rem > 0) return fillWords(fw.eta.left, { t: fillWords(fw.eta.minSec, { m, s: rem }) });
  if (m < 60) return fillWords(fw.eta.left, { t: fillWords(fw.eta.min, { m }) });
  const h = Math.floor(m / 60);
  return fillWords(fw.eta.left, { t: fillWords(fw.eta.hourMin, { h, m: m % 60 }) });
}

/**
 * Estimated remaining seconds for a running job: honors the feed/server's `etaS`, else estimates from start time and
 * progress so older servers still show live countdowns. `tickS` smoothly ticks down between 10 s polls.
 */
export function jobEtaS(
  job: Pick<DeskFlowJob, 'state' | 'progress' | 'at' | 'etaS'>,
  now: number,
  tickS = 0,
): number | undefined {
  if (job.state !== 'running') return undefined;
  let base = job.etaS;
  if (base === undefined && job.progress !== undefined && job.progress >= 5 && job.progress < 100 && job.at) {
    const start = parse(job.at);
    const elapsedS = (now - start) / 1000;
    if (Number.isFinite(elapsedS) && elapsedS >= 10)
      base = Math.min(86_400, Math.max(5, Math.round((elapsedS * (100 - job.progress)) / job.progress)));
  }
  if (base === undefined) return undefined;
  return Math.max(5, Math.round(base - tickS));
}

/** A branch as people say it: without the `t3/` its threads' branches start with. */
export const branch = (what: string) => what.replace(/^t3\//, '');

/** Parts of a sentence as one: “a, b, c and d”, the first letter a capital. */
export function sentence(parts: readonly string[], and: string): string {
  const head = parts.slice(0, -1).join(', ');
  const text = parts.length > 1 ? fillWords(and, { a: head, b: parts.at(-1) ?? '' }) : (parts[0] ?? '');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const dates = new Map<string, Intl.DateTimeFormat>();

/**
 * A release as people say it: “whombat-20261205.10” → “5 Dec · no. 10”. Anything else (a version, a tag of another
 * shape) as it is.
 */
export function releaseName(version: string | undefined, fw: FlowWords, locale: string | undefined): string {
  if (!version) return '–';
  const m = /^whombat-(\d{4})(\d{2})(\d{2})\.(\d+)$/.exec(version);
  if (!m) return version;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  if (!Number.isFinite(ms)) return version;
  const tag = screenFormatLocale(locale);
  let format = dates.get(tag);
  if (!format) {
    format = new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', timeZone: 'UTC' });
    dates.set(tag, format);
  }
  return fillWords(fw.release.name, { date: format.format(ms).replace(/\.$/, ''), n: Number(m[4]) });
}

/** What goes on now, in one sentence. */
export function nowSentence(v: DeskFlowsView, fw: FlowWords): string {
  const parts: string[] = [];
  const atWork = v.threads.filter((t) => t.state !== 'waiting').length + (v.more ?? 0);
  if (atWork) parts.push(atWork === 1 ? fw.threadsOne : fillWords(fw.threadsMany, { n: atWork }));
  const waits = v.threads.filter((t) => t.state === 'waiting').length;
  if (waits) parts.push(waits === 1 ? fw.say.waitsOne : fillWords(fw.say.waitsMany, { n: waits }));
  if (v.council)
    parts.push(v.council.round ? fillWords(fw.say.round, { i: v.council.round }) : fw.say.council);
  const changes = v.ship?.changes;
  const land = v.ship?.land.now;
  const cand = v.ship?.release.candidate;
  // With the changes on their way, the one joining is called by its thread's name.
  const joinChange = changes?.find((c) => c.stop === 'join' && c.state === 'running');
  const joining = changes ? !!joinChange : land?.state === 'running';
  const joiningName = changes ? joinChange?.title : land?.what && branch(land.what);
  if (joining)
    parts.push(joiningName ? fillWords(fw.say.landing, { what: joiningName }) : fw.say.landingHidden);
  else if (cand?.state === 'running')
    parts.push(changes ? fw.say.releasing : fillWords(fw.say.toBeta, { what: cand.label }));
  const tests = changes
    ? changes.filter((c) => c.stop === 'check' && c.state === 'running').length
    : (v.ship?.tests ?? []).filter((t) => t.state === 'running').length;
  if (tests && parts.length < 4)
    parts.push(tests === 1 ? fw.say.testsOne : fillWords(fw.say.testsMany, { n: tests }));
  return `${parts.length ? sentence(parts, fw.say.and) : fw.say.quiet}.`;
}

/** The newest thing that happened, in a few words; without what it was about where the screen is locked. */
export function newsText(n: DeskFlowNews, fw: FlowWords, locale?: string): string {
  const w = fw.news;
  const what = n.what;
  const app = n.platform ? fw.apps[n.platform] : '';
  switch (n.kind) {
    case 'started':
      return what ? fillWords(w.started, { what }) : w.startedHidden;
    case 'done':
      return what ? fillWords(w.done, { what }) : w.doneHidden;
    case 'waits':
      return what ? fillWords(w.waits, { what }) : w.waitsHidden;
    case 'council':
      return what ? fillWords(w.council, { what }) : w.councilHidden;
    case 'round':
      return n.n ? fillWords(w.round, { i: n.i ?? 1, n: n.n }) : fillWords(w.roundOnly, { i: n.i ?? 1 });
    case 'councilDone':
      return what ? fillWords(w.councilDone, { what }) : w.councilDoneHidden;
    case 'passed':
      return what
        ? fillWords(n.where ? w.passed : w.passedNoWhere, { what: branch(what), where: n.where ?? '' })
        : w.passedHidden;
    case 'failed':
      return what
        ? fillWords(n.where ? w.failed : w.failedNoWhere, { what: branch(what), where: n.where ?? '' })
        : w.failedHidden;
    case 'landed':
      return what ? fillWords(w.landed, { what: branch(what) }) : w.landedHidden;
    case 'beta':
      return what ? fillWords(w.beta, { what: releaseName(what, fw, locale) }) : w.betaHidden;
    case 'app':
      return what
        ? fillWords(n.where ? w.app : w.appOut, { platform: app, what, where: n.where ?? '' })
        : fillWords(w.appHidden, { platform: app });
  }
}
