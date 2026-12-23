/**
 * The Software page's numbers, times and sentences (FlowsView.tsx), in the screen's words.
 */

import { screenFormatLocale } from './i18n/catalog';
import type { DeskFlowJob, DeskFlowNews, DeskFlowsView } from './types';
import { problemCaught } from './wayText';
import { agoText, clockText, fillWords, screenNumberText, type screenWords } from './words';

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

/** “six”, and past nine the number itself. */
export function countWord(n: number, fw: FlowWords): string {
  return fw.count[n - 1] ?? String(n);
}

/**
 * The headline: how much is at work and the one thing about it that matters most now, what waits for the person first.
 */
export function headline(v: DeskFlowsView, fw: FlowWords, assistant: string): string {
  const parts: string[] = [];
  const say = (form: string, n: number) => fillWords(form, { n: countWord(n, fw) });
  const atWork = v.threads.filter((t) => t.state !== 'waiting').length + (v.more ?? 0);
  if (atWork) parts.push(say(fw.head.atWork, atWork));

  const changes = v.ship?.changes ?? [];
  const count = (stop: 'check' | 'join') =>
    changes.filter((c) => c.stop === stop && c.state === 'running').length;
  const waits = v.threads.filter((t) => t.state === 'waiting').length;
  const fixing = changes.filter(problemCaught).length;
  const joining = count('join');
  const checking = count('check');
  if (waits) parts.push(say(waits === 1 ? fw.head.waitsOne : fw.head.waitsMany, waits));
  else if (fixing) parts.push(say(fw.head.fixing, fixing));
  else if (joining) parts.push(say(fw.head.joining, joining));
  else if (checking) parts.push(say(checking === 1 ? fw.head.checkingOne : fw.head.checkingMany, checking));
  else if (v.ship?.release.candidate?.state === 'running') parts.push(fw.head.releasing);

  if (!parts.length && v.whombat?.active) parts.push(fillWords(fw.head.whombat, { assistant }));
  const [a, b] = parts;
  const text = a && b ? fillWords(fw.head.pair, { a, b }) : (a ?? fw.say.quiet);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Something that needs the person: a thread's question, or what reached people or stopped a release. */
export interface Need {
  key: string;
  /** `calm`: someone is on it, it only keeps the person informed. */
  tone: 'warn' | 'bad' | 'calm';
  title: string;
  /** What it is about, under the title. */
  about: string;
  /** More of it, once opened. */
  text: string;
  /** The thread that waits. */
  thread?: string | undefined;
  /** What the assistant is asked to fix it, and which time it went wrong: asked once a time. */
  ask?: { text: string; once: string } | undefined;
}

/** “{n} helpers”, one as one. */
export const helpersText = (n: number, fw: FlowWords) =>
  n === 1 ? fw.helpersOne : fillWords(fw.helpers, { n });

/** What needs the person, the most pressing first: the threads that wait, then a stopped release, an app, the night. */
export function needsOf(
  v: DeskFlowsView,
  fw: FlowWords,
  opts: { timeZone?: string | undefined; locale?: string | undefined },
): Need[] {
  const clock = (iso: string | undefined) => {
    const at = parse(iso);
    return Number.isFinite(at) ? clockText(at, opts.timeZone, opts.locale) : undefined;
  };
  const about = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ');
  const out: Need[] = v.threads
    .filter((t) => t.state === 'waiting')
    .map((t) => ({
      key: `row:${t.id}`,
      tone: 'warn',
      title: t.step ?? fw.thread.waiting,
      about: t.title,
      text: fw.need.answer,
      thread: t.id,
    }));
  const cand = v.ship?.release.candidate;
  if (cand?.state === 'failed')
    out.push({
      key: 'release',
      tone: 'bad',
      title: fw.need.stopped,
      about: about(
        cand.label.startsWith('whombat-') ? releaseName(cand.label, fw, opts.locale) : undefined,
        clock(cand.at),
      ),
      text: about(fw.release.stopped, cand.step),
      ask: {
        text: fillWords(fw.ask.release, { name: cand.label }),
        once: `release:${cand.label}:${cand.at ?? ''}`,
      },
    });
  for (const a of v.ship?.apps ?? [])
    if (a.job.state === 'failed')
      out.push({
        key: `app:${a.platform}`,
        tone: 'bad',
        title: fillWords(fw.need.app, { platform: fw.apps[a.platform] }),
        about: about(a.version, clock(a.job.at)),
        text: about(
          a.version ? fillWords(fw.need.appText, { version: a.version }) : fw.need.appPlain,
          a.job.step,
        ),
        ask: {
          text: fillWords(fw.ask.app, { platform: fw.apps[a.platform], version: a.version ?? '' }),
          once: `app:${a.platform}:${a.version ?? ''}:${a.job.at ?? ''}`,
        },
      });
  const night = v.ship?.night;
  // Fixed since: tonight's check tells, and until then nobody has to come for it.
  if (night?.state === 'failed' && night.fix !== 'done') {
    const others = night.others ?? 0;
    const [first] = night.what ?? [];
    const rest = (night.failed ?? night.what?.length ?? 0) - 1;
    const failed = first && (rest > 0 ? fillWords(fw.need.failedMore, { what: first, n: rest }) : first);
    const again = (night.nights ?? 1) > 1;
    // Failed again on something else: the nights before say nothing about this one.
    const nights = night.fresh ? 1 : (night.nights ?? 1);
    const tests = night.what?.length
      ? ` ${fillWords(fw.ask.tests, { what: night.what.map((w) => `“${w}”`).join(', ') })}`
      : '';
    const working = night.fix === 'working';
    out.push({
      key: 'night',
      tone: working ? 'calm' : 'bad',
      title: working
        ? fw.need.fixing
        : nights > 1
          ? fillWords(fw.need.nights, { n: nights })
          : again
            ? fw.need.nightNew
            : fw.night.failed,
      about: failed ?? about('Whombat', clock(night.at)),
      text: about(
        working ? fw.need.fixingText : again && night.fresh ? fw.need.nightNewText : fw.need.nightText,
        night.what?.length
          ? fillWords(fw.need.failedTests, { what: night.what.join('; ') })
          : v.ship?.ci.find((c) => c.state === 'failed' && c.step)?.step,
        others === 1
          ? fw.night.othersOne
          : others
            ? fillWords(fw.night.othersMany, { n: others })
            : undefined,
      ),
      ...(working
        ? {}
        : {
            ask: {
              text: `${nights > 1 ? fillWords(fw.ask.nights, { n: nights }) : fw.ask.night}${tests}`,
              once: `night:${night.at ?? ''}`,
            },
          }),
    });
  }
  return out;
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
