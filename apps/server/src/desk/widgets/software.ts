/**
 * The Software page (docs/decisions/software-page.md): software work as live flows, read every ten seconds for the
 * screen's `software` widget.
 *
 * - **The makers' output** from Fusebox, the gateway the coding programs send their turns through: its request log gives
 *   each request's model and output tokens, so Whombat counts them per maker, a minute at a time, for the last hour,
 *   and says the last minute's as tokens a second. The subscriptions' week comes from what Whombat's gateway poller
 *   last read and, for the other tools' (Antigravity's), from Fusebox's list of accounts.
 * - **The coding threads at work** from T3 Code, with their helpers, whether they wait for the person and since when.
 *   T3 Code doesn't say how many tokens a thread uses, so the page splits a maker's output over its threads.
 * - **One council**: Whombat's own council at work, else a T3 Code thread whose helpers are a council's reviewers
 *   (titled by their seat and round, or only “council” when the lead worded them itself). The same lead thread is one council, whichever started it.
 * - **The builds** from a build feed (`DeskBuildFeed`) an API connection the widget names (`opts.builds`) answers.
 * - **The machines** the software is made on, from the servers Whombat watches (`software-machines.ts`).
 * - **The newest thing that happened**, from what changed since the page's last read (`software-news.ts`).
 *
 * Each source fails on its own: the page names what isn't connected (`missing`) and what didn't answer (`down`).
 */
import { createHash } from 'node:crypto';
import {
  DESK_FLOW_MINUTES,
  DESK_FLOW_SUBSCRIPTIONS_MAX,
  DESK_FLOW_THREADS_MAX,
  DeskBuildFeed,
  type DeskFlowCouncil,
  type DeskFlowInflow,
  type DeskFlowMachine,
  type DeskFlowMaker,
  type DeskFlowMakerId,
  type DeskFlowNews,
  type DeskFlowOutlet,
  type DeskFlowSeat,
  type DeskFlowShip,
  type DeskFlowSinks,
  type DeskFlowThread,
  type DeskFlowWeek,
  type DeskFlowWho,
  type DeskWidgetView,
  deskScreenWords,
  type GatewayAccountUsage,
} from '@whombat/core';
import { and, desc, eq } from 'drizzle-orm';
import { visibleConnections } from '../../connections/store';
import type { CatalogConnectionRow } from '../../connections/types';
import { roundOfTitle } from '../../council/briefs';
import { childrenOf, type ListedChild } from '../../council/lead';
import { councilMembers, councils } from '../../db/schema/index';
import { type FuseboxOtherSubscription, mapFuseboxOtherSubscriptions } from '../../gateway/fusebox';
import { gatewayUsageOf } from '../../gateway/store';
import { tServer } from '../../i18n/catalog';
import type { Services } from '../../services';
import { AT_WORK } from '../../t3code/status';
import {
  callT3,
  finishedToday,
  projectsOf,
  type T3Snapshot,
  t3Latest,
} from '../../things/kinds/business/t3code';
import { cachedRead, getJson, ReadProblem, withDeadline } from '../../things/kinds/read';
import { list, rec, str } from '../../things/words';
import { deskFleet } from '../glance';
import {
  fleetOnce,
  hostOf,
  hostsMachineReads,
  type MachinesRead,
  machineWork,
  readMachines,
} from './software-machines';
import { type NewsFacts, type NewsThread, noteNews } from './software-news';
import type { Resolved, WidgetCtx } from './types';

/** Read again this often: the page moves with the work. */
export const SOFTWARE_REFRESH_S = 10;
/** How long each source may take before the page goes on without it. */
const SOURCE_DEADLINE_MS = 6_000;
/** Fusebox's request log entries read each time: more than a busy minute brings. */
const REQUESTS_READ = 400;
/** Fusebox's subscriptions' weeks change slowly: their list is read once a minute. */
const ACCOUNTS_KEEP_MS = 60_000;
/** T3 Code's threads read: those at work, and the latest, which holds a council's reviewers that answered. */
const THREADS_AT_WORK = 60;
const THREADS_LATEST = 60;
/** The projects' names change rarely. */
const PROJECTS_KEEP_MS = 5 * 60_000;
/** A build feed that stops answering keeps showing its last builds this long. */
const SHIP_KEEP_MS = 2 * 60_000;
const MIN = 60_000;

const MAKER_NAMES: Readonly<Record<DeskFlowMakerId, string>> = {
  claude: 'Claude',
  openai: 'ChatGPT',
  gemini: 'Gemini',
};
const MAKERS: readonly DeskFlowMakerId[] = ['claude', 'openai', 'gemini'];

/* Who makes a model ---------------------------------------------------------------------------------------------------- */

/** The maker of a model by its id (`claude-opus-5-5`, `gpt-6.2-sol`, `gemini-4-neon`), else null. */
export function makerOfModel(model: string | null | undefined): DeskFlowMakerId | null {
  const m = (model ?? '').toLowerCase();
  if (!m) return null;
  if (/claude|opus|sonnet|haiku|fable/.test(m)) return 'claude';
  if (/^gpt|^o[0-9]|codex|chatgpt|openai/.test(m)) return 'openai';
  if (/gemini/.test(m)) return 'gemini';
  return null;
}

/** The maker of a coding program or a gateway's provider (`claudeAgent`, `codex`, `antigravity`), else null. */
export function makerOfProgram(program: string | null | undefined): DeskFlowMakerId | null {
  const p = (program ?? '').toLowerCase();
  if (!p) return null;
  if (/claude|anthropic/.test(p)) return 'claude';
  if (/codex|openai|chatgpt|gpt/.test(p)) return 'openai';
  if (/gemini|antigravity|vertex|google/.test(p)) return 'gemini';
  return null;
}

/** Who answers: the model's maker, else its program's, else another one. */
export function whoOf(model: string | null | undefined, program: string | null | undefined): DeskFlowWho {
  return makerOfModel(model) ?? makerOfProgram(program) ?? 'other';
}

/** A model's id as people read it, without its maker where the mark says it: “Opus 5.5”, “GPT-6.2 Sol”, “Gemini 4 Neon”. */
export function modelWords(model: string | null | undefined, label?: string | null): string | null {
  const raw = (label ?? '').trim() || (model ?? '').trim();
  if (!raw || raw === 'default') return null;
  if (label?.trim())
    return label
      .trim()
      .replace(/^Claude\s+/i, '')
      .slice(0, 40);
  const words = raw
    .split(/[-_\s/]+/)
    .filter(Boolean)
    .map((w) => (/^gpt$/i.test(w) ? 'GPT' : w.charAt(0).toUpperCase() + w.slice(1)));
  // Version numbers written with dashes (claude-opus-5-5) read as 5.5; GPT's own (gpt-6.2) stay as they are.
  const out: string[] = [];
  for (const w of words) {
    const prev = out[out.length - 1];
    if (/^[0-9]+$/.test(w) && prev && /^[0-9]+$/.test(prev)) out[out.length - 1] = `${prev}.${w}`;
    else if (prev === 'GPT' && /^[0-9]/.test(w)) out[out.length - 1] = `GPT-${w}`;
    else out.push(w);
  }
  return out
    .filter((w, i) => !(i === 0 && /^claude$/i.test(w)))
    .join(' ')
    .slice(0, 40);
}

/** A seat's short name from its model's: “Opus” (Claude Opus 5.5), “Sol” (GPT-6.2 Sol), “Neon” (Gemini 4 Neon). */
export function seatName(label: string): string {
  const words = label.split(/\s+/).filter(Boolean);
  const named = words.find((w) => !/^(claude|chatgpt|openai|gemini|gpt(-[0-9.]+)?|[0-9][0-9.]*)$/i.test(w));
  return (named ?? label).slice(0, 24);
}

/** The council card's elder by maker where the seat has no place of its own: Sol the scholar, Opus the tinker, Neon the weaver. */
const ELDER_BY_MAKER: Readonly<Record<DeskFlowWho, DeskFlowSeat['elder']>> = {
  openai: 'scholar',
  claude: 'tinker',
  gemini: 'weaver',
  other: 'wanderer',
};
/** The council card's elders by seat (`@whombat/avatars` `elderAt`). */
const ELDERS: readonly DeskFlowSeat['elder'][] = ['scholar', 'tinker', 'weaver', 'wanderer'];
export const elderAt = (seat: number): DeskFlowSeat['elder'] =>
  ELDERS[((Math.trunc(seat) % ELDERS.length) + ELDERS.length) % ELDERS.length] ?? 'scholar';

/** A short key of a thread's own that says nothing about it. */
export function flowKey(connectionId: string, threadId: string): string {
  return createHash('sha256').update(`${connectionId}\n${threadId}`).digest('base64url').slice(0, 12);
}

/* The makers' output, from Fusebox ------------------------------------------------------------------------------------- */

/** Output tokens per maker, a minute at a time (the minute's start in ms), and the last request id counted. */
export interface Tally {
  lastId: number;
  minutes: Map<number, Record<DeskFlowMakerId, number>>;
}

const zero = (): Record<DeskFlowMakerId, number> => ({ claude: 0, openai: 0, gemini: 0 });

/** Each Fusebox's tally, kept while the runtime runs (a restart starts the hour again from Fusebox's log). */
const TALLIES = new Map<string, Tally>();

/** The coding agents' programs as Fusebox names them from their requests (`client_app`). */
const CODING_PROGRAMS = new Set(['Claude Code', 'Codex', 'Gemini CLI']);
/** The most places a maker's output is said to go; the rest are counted as one more “other”. */
const OUTLETS_MAX = 4;

/**
 * Where a request's output went, from who asked: a Whombat's own client key in Fusebox (`whombat-…`, named
 * “Whombat · …”), a coding agent's program, or another program or client by its name. Null when the log doesn't say
 * who asked (a Fusebox from before it did).
 */
export function outletOf(e: Record<string, unknown>): Omit<DeskFlowOutlet, 'rate'> | null {
  const key = str(e.key);
  const label = str(e.key_label)?.trim();
  const program = str(e.client_app)?.trim();
  if (key?.startsWith('whombat-')) return { to: 'whombat', name: (label ?? 'Whombat').slice(0, 24) };
  if (program && CODING_PROGRAMS.has(program)) return { to: 'code', name: program };
  const name = (label || program)?.slice(0, 24);
  if (name) return { to: 'other', name };
  return 'client' in e || 'key' in e ? { to: 'other' } : null;
}

/** A maker's outlets over the last minute, the most first: at most four, the smallest put together as “other”. */
function outletsOf(found: Map<string, DeskFlowOutlet>): DeskFlowOutlet[] {
  const all = [...found.values()]
    .filter((o) => o.rate > 0)
    .map((o) => ({ ...o, rate: Math.round(o.rate * 10) / 10 }))
    .sort((a, b) => b.rate - a.rate);
  if (all.length <= OUTLETS_MAX) return all;
  const rest = all.slice(OUTLETS_MAX - 1).reduce((sum, o) => sum + o.rate, 0);
  return [...all.slice(0, OUTLETS_MAX - 1), { to: 'other', rate: Math.round(rest * 10) / 10 }];
}

/** A maker's output in tokens a second by where it went: the coding agents, a Whombat, other programs. */
export interface Split {
  code: number;
  whombat: number;
  other: number;
}
const noSplit = (): Record<DeskFlowMakerId, Split> => ({
  claude: { code: 0, whombat: 0, other: 0 },
  openai: { code: 0, whombat: 0, other: 0 },
  gemini: { code: 0, whombat: 0, other: 0 },
});

/**
 * Counts the request log's new entries (newest first, as Fusebox answers) into `tally`, keeps the last hour, and says
 * each maker's output over the last minute in tokens a second, and where it went: `to` the places, the most first
 * (empty where the log doesn't say who asked), `split` all of it by kind of place, where a request that doesn't say
 * who asked counts for the coding agents. A log whose ids went back (Fusebox started again) starts the tally again.
 */
export function tallyRequests(
  tally: Tally,
  body: unknown,
  now: Date,
): {
  tally: Tally;
  rate: Record<DeskFlowMakerId, number>;
  to: Record<DeskFlowMakerId, DeskFlowOutlet[]>;
  split: Record<DeskFlowMakerId, Split>;
} {
  const entries = list(body)
    .map(rec)
    .flatMap((e) => {
      const id = typeof e.id === 'number' && Number.isFinite(e.id) ? e.id : null;
      const at = Date.parse(str(e.ts) ?? '');
      const tokens = typeof e.output_tokens === 'number' && e.output_tokens > 0 ? e.output_tokens : 0;
      const maker = makerOfModel(str(e.model)) ?? makerOfProgram(str(e.provider));
      return id !== null && Number.isFinite(at) && maker
        ? [{ id, at, tokens, maker, outlet: outletOf(e) }]
        : [];
    });
  const newest = entries.reduce((m, e) => Math.max(m, e.id), -1);
  const fresh: Tally = newest >= 0 && newest < tally.lastId ? { lastId: -1, minutes: new Map() } : tally;
  const minutes = new Map(fresh.minutes);
  for (const e of entries) {
    if (e.id <= fresh.lastId || e.tokens === 0) continue;
    const minute = Math.floor(e.at / MIN) * MIN;
    const row = { ...(minutes.get(minute) ?? zero()) };
    row[e.maker] += e.tokens;
    minutes.set(minute, row);
  }
  const from = Math.floor(now.getTime() / MIN) * MIN - (DESK_FLOW_MINUTES - 1) * MIN;
  for (const minute of minutes.keys()) if (minute < from) minutes.delete(minute);
  const rate = zero();
  const split = noSplit();
  const found: Record<DeskFlowMakerId, Map<string, DeskFlowOutlet>> = {
    claude: new Map(),
    openai: new Map(),
    gemini: new Map(),
  };
  for (const e of entries) {
    if (now.getTime() - e.at > MIN || e.at > now.getTime() + 5_000) continue;
    rate[e.maker] += e.tokens / 60;
    split[e.maker][e.outlet?.to ?? 'code'] += e.tokens / 60;
    if (!e.outlet || e.tokens === 0) continue;
    addOutlet(found[e.maker], e.outlet, e.tokens / 60);
  }
  return {
    tally: { lastId: Math.max(fresh.lastId, newest), minutes },
    rate,
    to: { claude: outletsOf(found.claude), openai: outletsOf(found.openai), gemini: outletsOf(found.gemini) },
    split,
  };
}

/** Adds tokens a second to a place a maker's output went; the coding agents' programs are one place. */
function addOutlet(found: Map<string, DeskFlowOutlet>, outlet: Omit<DeskFlowOutlet, 'rate'>, rate: number) {
  const key = `${outlet.to}\n${outlet.to === 'code' ? '' : (outlet.name ?? '')}`;
  const was = found.get(key);
  found.set(key, { ...(was ?? outlet), rate: (was?.rate ?? 0) + rate });
}

/** A maker's tokens a minute over the last hour, oldest first: the request log's, and the collected records'. */
export function minutesOf(
  tally: Tally,
  maker: DeskFlowMakerId,
  now: Date,
  collected?: Collected | null,
): number[] {
  const last = Math.floor(now.getTime() / MIN) * MIN;
  const late = new Map<number, number>();
  for (const r of collected?.seen.values() ?? [])
    if (r.maker === maker) {
      const minute = Math.floor(r.at / MIN) * MIN;
      late.set(minute, (late.get(minute) ?? 0) + r.tokens);
    }
  return Array.from({ length: DESK_FLOW_MINUTES }, (_, i) => {
    const minute = last - (DESK_FLOW_MINUTES - 1 - i) * MIN;
    return (tally.minutes.get(minute)?.[maker] ?? 0) + (late.get(minute) ?? 0);
  });
}

/* The makers' output collected afterwards, from Fusebox's usage ledger --------------------------------------------- */

/**
 * Fusebox's sources of collected usage and the coding program each is. Some coding agents talk to their maker directly
 * (T3 Code runs Gemini through Google's own Antigravity), so their requests never pass the request log; a Fusebox
 * usage collector reads their transcripts and sends Fusebox what they used, about every 30 seconds.
 */
export const COLLECTED_SOURCES: Readonly<Record<string, string>> = {
  antigravity: 'Antigravity',
  claude_code: 'Claude Code',
  codex: 'Codex',
};
/** Read the ledger this often: a collector sends what it found every 30 seconds. */
export const COLLECTED_EVERY_MS = 30_000;
/** After the ledger refused (an older Fusebox, no rights to it), ask again this much later. */
export const COLLECTED_REFUSED_MS = 5 * 60_000;
/**
 * Collected tokens are said over the minute that ended this long ago. A record comes in when its step has finished,
 * stamped with when the step began, at the collector's next send: by a minute later most of a minute's records are in.
 */
export const COLLECTED_LAG_MS = 60_000;
/** A record that comes in this much behind the newest one counted is still counted. */
const COLLECTED_LATE_MS = 5 * 60_000;
const COLLECTED_PAGE = 250;
/** The most pages read of one source each time; the rest of the hour comes the next time. */
export const COLLECTED_PAGES = 4;

/** One collected record counted: when it happened, whose output it was, and the program it came from. */
interface CollectedRecord {
  at: number;
  maker: DeskFlowMakerId;
  tokens: number;
  program: string;
}

/** The collected records of the hour, each by its key in Fusebox so none counts twice, and how far each source is read. */
export interface Collected {
  seen: Map<string, CollectedRecord>;
  /** Per source: the newest record read, and down to when the hour is read without a gap. */
  read: Map<string, { top: number; bottom: number }>;
}
export const noCollected = (): Collected => ({ seen: new Map(), read: new Map() });

/** One page of the ledger, with the query's range, source and paging. */
export type LedgerPage = (query: Record<string, string>) => Promise<unknown>;

const hourOf = (now: Date) => Math.floor(now.getTime() / MIN) * MIN - (DESK_FLOW_MINUTES - 1) * MIN;

/**
 * Reads what is new in Fusebox's ledger into `c`, source by source, one page after another (Fusebox has few readers).
 * The combined view counts an imported record once, and leaves out one whose request also passed Fusebox: the request
 * log counted that. Each read starts at the newest record read before, less the few minutes a late one may land behind
 * it, and pages down by offset to there; the hour's first read pages down to the hour's first minute. A read that stops
 * at its pages goes on below them the next time. Records older than the hour are let go.
 */
export async function collectUsage(c: Collected, page: LedgerPage, now: Date): Promise<void> {
  const hour = hourOf(now);
  const end = new Date(now.getTime() + 5 * MIN).toISOString();
  for (const [source, program] of Object.entries(COLLECTED_SOURCES)) {
    const was = c.read.get(source);
    let budget = COLLECTED_PAGES;
    const pages = async (from: number, to: string) => {
      let offset = 0;
      let newest = Number.NEGATIVE_INFINITY;
      let oldest = Number.POSITIVE_INFINITY;
      while (budget > 0) {
        budget--;
        const body = rec(
          await page({
            start: new Date(from).toISOString(),
            end: to,
            timezone: 'UTC',
            view: 'combined',
            source,
            limit: String(COLLECTED_PAGE),
            offset: String(offset),
          }),
        );
        const items = list(body.items).map(rec);
        for (const item of items) {
          const r = collectedRecord(item, program);
          if (!r) continue;
          newest = Math.max(newest, r.record.at);
          oldest = Math.min(oldest, r.record.at);
          if (r.record.at >= hour && !c.seen.has(r.key)) c.seen.set(r.key, r.record);
        }
        offset += items.length;
        const total = typeof body.total === 'number' ? body.total : Number.POSITIVE_INFINITY;
        if (items.length < COLLECTED_PAGE || offset >= total) return { done: true, newest, oldest };
      }
      return { done: false, newest, oldest };
    };
    const from = was ? Math.max(hour, was.top - COLLECTED_LATE_MS) : hour;
    const top = await pages(from, end);
    let bottom = top.done ? Math.max(hour, was ? Math.min(was.bottom, from) : from) : top.oldest;
    if (bottom > hour && budget > 0) {
      const below = await pages(hour, new Date(bottom + 1).toISOString());
      bottom = below.done ? hour : Math.min(bottom, below.oldest);
    }
    c.read.set(source, { top: Math.max(was?.top ?? hour, top.newest), bottom });
  }
  for (const [key, r] of c.seen) if (r.at < hour) c.seen.delete(key);
}

/** A ledger item as a record to count, with its key; null for the request log's own and what isn't usage. */
function collectedRecord(
  item: Record<string, unknown>,
  program: string,
): { key: string; record: CollectedRecord } | null {
  const source = str(item.source);
  if (!source || source === 'proxy' || item.superseded === true) return null;
  const at = item.event_at_ms;
  const tokens = rec(item.tokens).output;
  if (typeof at !== 'number' || !Number.isFinite(at) || typeof tokens !== 'number' || !(tokens > 0))
    return null;
  const maker = makerOfModel(str(item.actual_model)) ?? makerOfProgram(str(item.provider));
  // A record keeps its canonical key when Fusebox saves a newer copy of it; the id is the copy's.
  const key = str(item.canonical_key) ?? (typeof item.id === 'number' ? `id:${item.id}` : null);
  return maker && key ? { key, record: { at, maker, tokens, program } } : null;
}

/** The collected records' output in tokens a second over the minute that ended `COLLECTED_LAG_MS` ago, by maker and program. */
export function collectedFlow(
  c: Collected | null,
  now: Date,
): { rate: Record<DeskFlowMakerId, number>; programs: Record<DeskFlowMakerId, Map<string, number>> } {
  const rate = zero();
  const programs: Record<DeskFlowMakerId, Map<string, number>> = {
    claude: new Map(),
    openai: new Map(),
    gemini: new Map(),
  };
  const until = now.getTime() - COLLECTED_LAG_MS;
  for (const r of c?.seen.values() ?? []) {
    if (r.at < until - MIN || r.at >= until) continue;
    rate[r.maker] += r.tokens / 60;
    programs[r.maker].set(r.program, (programs[r.maker].get(r.program) ?? 0) + r.tokens / 60);
  }
  return { rate, programs };
}

/** Each Fusebox's collected records, and when to read its ledger again, kept while the runtime runs. */
interface LedgerState {
  collected: Collected;
  next: number;
  running: Promise<void> | null;
  /** The ledger's last failure was logged; the next is logged only after it answered again. */
  told: boolean;
}
const LEDGERS = new Map<string, LedgerState>();

/**
 * The collected records of a Fusebox, read again when it's time (every 30 seconds, one read at a time), waited for up
 * to `deadlineMs`. A ledger that refuses (an older Fusebox, no rights, busy) changes nothing: the page goes on with the
 * request log and what was collected before, and says so in the log once until the ledger answers again.
 */
export async function refreshCollected(
  key: string,
  page: LedgerPage,
  now: Date,
  warn: (fields: Record<string, unknown>, message: string) => void,
  deadlineMs: number,
  ledgers: Map<string, LedgerState> = LEDGERS,
): Promise<Collected> {
  let st = ledgers.get(key);
  if (!st) {
    st = { collected: noCollected(), next: 0, running: null, told: false };
    ledgers.set(key, st);
  }
  const state = st;
  if (!state.running && now.getTime() >= state.next) {
    state.running = collectUsage(state.collected, page, now)
      .then(
        () => {
          state.next = now.getTime() + COLLECTED_EVERY_MS;
          state.told = false;
        },
        (err: unknown) => {
          const status = err instanceof ReadProblem ? err.httpStatus : null;
          const refused =
            status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429;
          state.next = now.getTime() + (refused ? COLLECTED_REFUSED_MS : COLLECTED_EVERY_MS);
          if (!state.told)
            warn(
              { connectionId: key, status, err: err instanceof Error ? err.message : String(err) },
              'software page: Fusebox’s collected usage can’t be read; counting its request log alone',
            );
          state.told = true;
        },
      )
      .finally(() => {
        state.running = null;
      });
  }
  if (state.running) await withDeadline(state.running, deadlineMs, 'late').catch(() => undefined);
  return state.collected;
}

/**
 * Adds the collected records' places to the request log's: a collected record's program is one of the coding agents.
 * Where the log doesn't say who asked, its tokens all went to the coding agents, as the page reads such a log anyway.
 */
export function withCollected(
  live: { rate: number; to: DeskFlowOutlet[] },
  programs: Map<string, number>,
): DeskFlowOutlet[] {
  if (programs.size === 0) return live.to;
  const found = new Map<string, DeskFlowOutlet>();
  for (const o of live.to) addOutlet(found, o, o.rate);
  if (live.to.length === 0 && live.rate > 0) addOutlet(found, { to: 'code' }, live.rate);
  for (const [name, rate] of programs) addOutlet(found, { to: 'code', name }, rate);
  return outletsOf(found);
}

/** A subscription's week as the page adds it up: its maker, its plan's name, how much is used and whether it is at its limit. */
export interface Weekly {
  maker: DeskFlowMakerId;
  plan: string;
  usedPct: number;
  limited: boolean;
}

/**
 * The subscriptions whose week Fusebox read, in its order: Claude's and ChatGPT's as the gateway poller last read them,
 * then the other tools' of a maker the page shows (Antigravity's and Gemini's are Gemini's). One switched off counts for
 * nothing.
 */
export function weeklyOf(
  accounts: readonly GatewayAccountUsage[],
  others: readonly FuseboxOtherSubscription[] = [],
): Weekly[] {
  const subs = [
    ...accounts.map((a) => ({ ...a, plan: a.planName ?? a.plan })),
    ...others.map((o) => ({ ...o, plan: o.plan })),
  ];
  return subs.flatMap((a): Weekly[] => {
    const maker = makerOfProgram(a.provider);
    if (!maker || a.status === 'off') return [];
    const week = a.windows.find((w) => w.kind === 'seven_day');
    if (!week || week.usedPct === null) return [];
    const plan = (a.plan ?? MAKER_NAMES[maker]).replace(/_/g, ' ');
    return [
      {
        maker,
        plan: plan.charAt(0).toUpperCase() + plan.slice(1),
        usedPct: Math.min(100, Math.max(0, week.usedPct)),
        limited: week.status === 'limited',
      },
    ];
  });
}

/** Each maker's subscriptions' week one by one, for apps that draw a bar each: “Max 1 · 62 %”. */
export function limitsOf(weekly: readonly Weekly[]): Map<DeskFlowMakerId, DeskFlowMaker['limits']> {
  const out = new Map<DeskFlowMakerId, NonNullable<DeskFlowMaker['limits']>>();
  const counts = new Map<string, number>();
  for (const w of weekly) {
    const n = (counts.get(`${w.maker}:${w.plan}`) ?? 0) + 1;
    counts.set(`${w.maker}:${w.plan}`, n);
    const rows = out.get(w.maker) ?? [];
    const pct = Math.round(w.usedPct);
    rows.push({
      label: `${w.plan} ${n}`.slice(0, 24),
      pct,
      ...(w.limited ? { tone: 'bad' as const } : pct >= 80 ? { tone: 'warn' as const } : {}),
    });
    out.set(w.maker, rows);
  }
  // One of a plan reads as its plan alone.
  for (const [maker, rows] of out)
    out.set(
      maker,
      rows
        .map((r) => {
          const plan = r.label.replace(/ [0-9]+$/, '');
          return rows.filter((o) => o.label.replace(/ [0-9]+$/, '') === plan).length > 1
            ? r
            : { ...r, label: plan };
        })
        .slice(0, 4),
    );
  return out;
}

/**
 * Each maker's subscriptions' week together: what is left of them all, so three untouched leave 300 % and three with one
 * used up 200 %. One at its limit has nothing left, whatever its percentage says. It warns at a fifth of the whole or
 * less left, as one subscription warns at 80 % used.
 */
export function weeksOf(weekly: readonly Weekly[]): Map<DeskFlowMakerId, DeskFlowWeek> {
  const out = new Map<DeskFlowMakerId, DeskFlowWeek>();
  for (const maker of MAKERS) {
    const mine = weekly.filter((w) => w.maker === maker).slice(0, DESK_FLOW_SUBSCRIPTIONS_MAX);
    if (mine.length === 0) continue;
    const left = Math.round(mine.reduce((sum, w) => sum + (w.limited ? 0 : 100 - w.usedPct), 0));
    const of = mine.length;
    out.set(maker, {
      left,
      of,
      ...(left === 0 ? { tone: 'bad' as const } : left <= of * 20 ? { tone: 'warn' as const } : {}),
    });
  }
  return out;
}

export interface ModelsRead {
  rate: Record<DeskFlowMakerId, number>;
  to: Record<DeskFlowMakerId, DeskFlowOutlet[]>;
  /** All of each maker's output by kind of place, before the smallest places are put together. */
  split: Record<DeskFlowMakerId, Split>;
  /** Some of the maker's coding tokens are collected records, said a minute late (`COLLECTED_LAG_MS`). */
  lagged: Record<DeskFlowMakerId, boolean>;
  minutes: Record<DeskFlowMakerId, number[]>;
  limits: Map<DeskFlowMakerId, DeskFlowMaker['limits']>;
  week: Map<DeskFlowMakerId, DeskFlowWeek>;
}

/** The request log's counts with the collected records' added. */
export function modelsOf(
  log: ReturnType<typeof tallyRequests>,
  collected: Collected | null,
  weekly: readonly Weekly[],
  now: Date,
): ModelsRead {
  const late = collectedFlow(collected, now);
  const rate = zero();
  const split = noSplit();
  const lagged = { claude: false, openai: false, gemini: false };
  const to: Record<DeskFlowMakerId, DeskFlowOutlet[]> = { claude: [], openai: [], gemini: [] };
  const minutes = { claude: [] as number[], openai: [] as number[], gemini: [] as number[] };
  for (const m of MAKERS) {
    rate[m] = log.rate[m] + late.rate[m];
    split[m] = { ...log.split[m], code: log.split[m].code + late.rate[m] };
    lagged[m] = late.rate[m] > 0;
    to[m] = withCollected({ rate: log.rate[m], to: log.to[m] }, late.programs[m]);
    minutes[m] = minutesOf(log.tally, m, now, collected);
  }
  return { rate, to, split, lagged, minutes, limits: limitsOf(weekly), week: weeksOf(weekly) };
}

async function readModels(services: Services, row: CatalogConnectionRow, now: Date): Promise<ModelsRead> {
  const [log, usage, collected, accounts] = await Promise.all([
    withDeadline(
      getJson(services, row, 'Fusebox', '/api/requests', { limit: String(REQUESTS_READ) }),
      SOURCE_DEADLINE_MS,
      'Fusebox didn’t answer in time.',
    ),
    gatewayUsageOf(services.db, row.id).catch(() => null),
    refreshCollected(
      row.id,
      (query) => getJson(services, row, 'Fusebox', '/api/usage/observations', query),
      now,
      (fields, message) => services.log.warn(fields, message),
      SOURCE_DEADLINE_MS,
    ).catch(() => null),
    // The gateway poller keeps Claude's and ChatGPT's accounts; the other tools' (Antigravity's) only Fusebox lists.
    cachedRead(
      services,
      `software-accounts:${row.id}`,
      row,
      () =>
        withDeadline(
          getJson(services, row, 'Fusebox', '/api/accounts'),
          SOURCE_DEADLINE_MS,
          'Fusebox didn’t answer in time.',
        ),
      ACCOUNTS_KEEP_MS,
    ).catch(() => null),
  ]);
  const counted = tallyRequests(TALLIES.get(row.id) ?? { lastId: -1, minutes: new Map() }, log, now);
  TALLIES.set(row.id, counted.tally);
  const others = accounts ? mapFuseboxOtherSubscriptions(row.id, accounts, usage?.faults ?? [], now) : [];
  return modelsOf(counted, collected, weeklyOf(usage?.accounts ?? [], others), now);
}

/* The threads at work and the council, from T3 Code -------------------------------------------------------------------- */

/** One thread as `t3_thread_list` lists it, with what the page needs. */
interface Listed {
  id: string;
  projectId: string;
  title: string;
  status: string;
  program: string | null;
  model: string | null;
  parent: string | null;
  byAgent: boolean;
  /** How many items it has: one more when it took a step. */
  items: number;
  createdAt: string;
  updatedAt: string;
}

function listedOf(body: unknown): Listed[] {
  return list(rec(body).threads)
    .map(rec)
    .flatMap((t): Listed[] => {
      const id = str(t.threadId);
      const projectId = str(t.projectId);
      const status = str(t.status);
      if (!id || !projectId || !status) return [];
      return [
        {
          id,
          projectId,
          title: (str(t.title) ?? '').slice(0, 300),
          status,
          program: str(t.providerInstanceId),
          model: str(t.model),
          parent: str(t.parentThreadId),
          byAgent: t.createdBy === 'agent',
          items: typeof t.itemCount === 'number' && Number.isFinite(t.itemCount) ? t.itemCount : 0,
          createdAt: str(t.createdAt) ?? '',
          updatedAt: str(t.updatedAt) ?? '',
        },
      ];
    });
}

interface CodeRead {
  connectionId: string;
  /** Every thread listed, at work and the latest, each once. */
  threads: Listed[];
  /** Both lists as T3 Code answered them, for the council's reviewers. */
  bodies: unknown[];
  projects: Map<string, string>;
  /** The minute-kept read of the page: what waits for the person, when turns started, the models' names. */
  snapshot: T3Snapshot | null;
  /** When each thread last moved (ms): T3 Code changed it, or it took a step since the page's last read. */
  movedAt: Map<string, number>;
}

/** Each T3 Code's threads as the page last read them: how many items each had, and when it last moved. */
const MOVES = new Map<string, Map<string, Moved>>();
export interface Moved {
  items: number;
  at: number;
}

/**
 * When each thread last moved: T3 Code's own time of its last change, or the read when its item count grew. Either
 * says it works now; the item count also where the two machines' clocks differ. Threads no longer listed are let go.
 */
export function movesOf(
  before: ReadonlyMap<string, Moved> | undefined,
  threads: readonly Pick<Listed, 'id' | 'items' | 'updatedAt'>[],
  now: number,
): Map<string, Moved> {
  const next = new Map<string, Moved>();
  for (const t of threads) {
    const was = before?.get(t.id);
    const changed = Math.min(now, Date.parse(t.updatedAt) || 0);
    const grew = was !== undefined && t.items > was.items ? now : 0;
    next.set(t.id, { items: t.items, at: Math.max(changed, grew, was?.at ?? 0) });
  }
  return next;
}

async function readCode(services: Services, row: CatalogConnectionRow, now: Date): Promise<CodeRead> {
  const call = (tool: string, args: Record<string, unknown>) => callT3(services, row, tool, args);
  const [atWork, latest, projects, snapshot] = await withDeadline(
    Promise.all([
      call('t3_thread_list', {
        allProjects: true,
        statuses: [...AT_WORK],
        includeSubagents: true,
        limit: THREADS_AT_WORK,
      }),
      call('t3_thread_list', { allProjects: true, includeSubagents: true, limit: THREADS_LATEST }).catch(
        () => null,
      ),
      cachedRead(
        services,
        `software-projects:${row.id}`,
        row,
        () => call('t3_project_list', { limit: 100 }),
        PROJECTS_KEEP_MS,
      ).catch(() => null),
      t3Latest(services, row, now)
        .then((l) => (l.ok ? l.value : null))
        .catch(() => null),
    ]),
    SOURCE_DEADLINE_MS,
    'T3 Code didn’t answer in time.',
  );
  const threads = new Map<string, Listed>();
  for (const t of [...listedOf(atWork), ...listedOf(latest)]) if (!threads.has(t.id)) threads.set(t.id, t);
  const moves = movesOf(MOVES.get(row.id), [...threads.values()], now.getTime());
  MOVES.set(row.id, moves);
  return {
    connectionId: row.id,
    threads: [...threads.values()],
    bodies: [atWork, latest].filter((b) => b !== null),
    projects: new Map(projectsOf(projects).map((p) => [p.id, p.title])),
    snapshot,
    movedAt: new Map([...moves].map(([id, m]) => [id, m.at])),
  };
}

const atWork = (status: string) => (AT_WORK as readonly string[]).includes(status);
const startingStates = new Set(['preparing', 'queued', 'starting']);

/** Whether a thread waits for the person: it asks something, or a permission or an answer is pending. */
function waitsForPerson(code: CodeRead, t: Listed): boolean {
  const a = code.snapshot?.activity?.get(t.id);
  return !!a && (a.asks || a.approval !== null || a.pending > 0);
}

/** A model's words from T3 Code's own list of its programs' models, else from its id. */
function modelOf(code: CodeRead, program: string | null, model: string | null): string | null {
  const label = code.snapshot?.programs
    ?.find((p) => p.id === program)
    ?.models.find((m) => m.id === model)?.label;
  return modelWords(model, label);
}

/** The reviewers of a lead thread, every list's, each once, oldest first. */
function reviewersOf(code: CodeRead, leadId: string): ListedChild[] {
  const seen = new Map<string, ListedChild>();
  for (const body of code.bodies) for (const c of childrenOf(body, leadId)) seen.set(c.threadId, c);
  return [...seen.values()].sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
}

/** A T3 Code council: a lead at work with reviewers, its latest round's seats. */
export function t3Council(
  lead: Pick<Listed, 'title'>,
  reviewers: readonly ListedChild[],
  model: (program: string | null, model: string | null) => string | null,
): DeskFlowCouncil | null {
  return t3CouncilSat(lead, reviewers, model)?.council ?? null;
}

/** A T3 Code council and the thread of each of its seats, in the seats' order. */
function t3CouncilSat(
  lead: Pick<Listed, 'title'>,
  reviewers: readonly ListedChild[],
  model: (program: string | null, model: string | null) => string | null,
): { council: DeskFlowCouncil; seatThreads: (string | null)[] } | null {
  const sat = latestSeats(reviewers);
  if (!sat) return null;
  const seats = sat.seats
    .slice(0, 4)
    .map(({ r, label }): { seat: DeskFlowSeat; thread: string } => {
      const who = whoOf(r.model, r.provider);
      const words = model(r.provider, r.model) ?? MAKER_NAMES[who as DeskFlowMakerId] ?? '—';
      return {
        seat: {
          name: (label ?? seatName(words)).slice(0, 24),
          model: words,
          who,
          elder: ELDER_BY_MAKER[who],
          pose: atWork(r.status)
            ? startingStates.has(r.status)
              ? 'waiting'
              : 'thinking'
            : r.status === 'completed'
              ? 'answered'
              : 'waiting',
        },
        thread: r.threadId,
      };
    })
    .sort((a, b) => laneOrder(a.seat.who) - laneOrder(b.seat.who));
  return {
    council: {
      topic: lead.title.slice(0, 120) || '—',
      ...(sat.round ? { round: sat.round } : {}),
      seats: seats.map((x) => x.seat),
    },
    seatThreads: seats.map((x) => x.thread),
  };
}

/** A round in a title the lead worded itself: “Council r4 · …”, “Round 2 · …”. */
const LOOSE_ROUND = /\b(?:r|round|ronde)\s*#?\s*(\d{1,2})\b/i;

/**
 * The seats of a council's latest round. Reviewers titled the way Whombat's brief asks (“Council · Opus · look 2”) sit
 * by that round. A lead that worded its tasks itself (“Council Sol: invoice review”, as T3 Code's own council skill
 * does) still leads a council: its reviewers whose title says “council” sit, those of the highest round a title names,
 * else the newest reviewer of each model, and the round is left out where no title names one.
 */
export function latestSeats(
  reviewers: readonly ListedChild[],
): { round: number | null; seats: { r: ListedChild; label: string | null }[] } | null {
  const placed = reviewers.flatMap((r) => {
    const round = roundOfTitle(r.title);
    return round ? [{ r, round }] : [];
  });
  if (placed.length) {
    const last = placed.reduce((a, b) => (b.round.round >= a.round.round ? b : a)).round;
    return {
      round: last.round,
      seats: placed
        .filter((p) => p.round.round === last.round && p.round.stage === last.stage)
        .map(({ r, round }) => ({ r, label: round.label })),
    };
  }
  const named = reviewers.filter((r) => /council/i.test(r.title));
  if (!named.length) return null;
  const rounds = named.map((r) => {
    const n = Number(LOOSE_ROUND.exec(r.title)?.[1] ?? 0);
    return n >= 1 && n <= 10 ? n : 0;
  });
  const top = Math.max(...rounds);
  if (top > 0)
    return { round: top, seats: named.filter((_, i) => rounds[i] === top).map((r) => ({ r, label: null })) };
  // Reviewers come oldest first: the newest of each model is its seat now.
  const newest = new Map<string, ListedChild>();
  for (const r of named) newest.set(`${r.provider ?? ''}/${r.model ?? ''}`, r);
  return { round: null, seats: [...newest.values()].map((r) => ({ r, label: null })) };
}

/** Seats sit in the order of their makers' lanes (Gemini, ChatGPT, Claude from the left), so no line crosses another. */
const laneOrder = (who: DeskFlowWho) => ({ gemini: 0, openai: 1, claude: 2, other: 3 })[who];

/* Whombat's own council ---------------------------------------------------------------------------------------------- */

interface WhombatCouncil {
  council: DeskFlowCouncil;
  /** Its lead's and reviewers' threads in T3 Code, to know it there. */
  threads: Set<string>;
  /** Each seat's thread in T3 Code, in the seats' order, where it has one. */
  seatThreads?: (string | null)[];
  updatedAt: Date;
}

async function readWhombatCouncil(services: Services, burrowId: string): Promise<WhombatCouncil | null> {
  const [row] = await services.db
    .select()
    .from(councils)
    .where(and(eq(councils.burrowId, burrowId), eq(councils.state, 'active')))
    .orderBy(desc(councils.updatedAt))
    .limit(1);
  if (!row) return null;
  const members = await services.db.select().from(councilMembers).where(eq(councilMembers.councilId, row.id));
  const reviewers = members.filter((m) => m.role === 'member');
  // The round now, else the latest that has members (the plan waits for a yes, the builder works).
  const latest = reviewers.reduce((m, r) => Math.max(m, r.round), 0);
  const round = reviewers.some((m) => m.round === row.round && m.stage === row.stage) ? row.round : latest;
  const sat = reviewers
    .filter((m) => m.round === round && (round !== row.round || m.stage === row.stage || latest === round))
    .sort((a, b) => a.position - b.position)
    .slice(0, 4);
  const seats = sat.map((m): DeskFlowSeat => {
    const who = whoOf(m.model, m.provider);
    const words = modelWords(m.model, m.label) ?? m.label;
    return {
      name: seatName(words),
      model: words.slice(0, 40),
      who,
      elder: elderAt(m.position),
      pose:
        m.state === 'working'
          ? m.threadId
            ? 'thinking'
            : 'waiting'
          : m.state === 'done'
            ? m.verdict === 'agree'
              ? 'agrees'
              : m.verdict === 'changes'
                ? 'doubts'
                : 'answered'
            : 'answered',
      ...(m.score !== null ? { score: Math.round(Math.min(10, Math.max(0, m.score))) } : {}),
    };
  });
  if (!seats.length) return null;
  return {
    council: {
      topic: row.title.slice(0, 120),
      ...(round > 0 ? { round: Math.min(99, round) } : {}),
      ...(row.roundsMax > 0 ? { rounds: Math.min(99, row.roundsMax) } : {}),
      seats,
    },
    threads: new Set(members.flatMap((m) => (m.threadId ? [m.threadId] : []))),
    seatThreads: sat.map((m) => m.threadId ?? null),
    updatedAt: row.updatedAt,
  };
}

/* The builds, from a build feed ---------------------------------------------------------------------------------------- */

const SHIPS = new Map<string, { ship: DeskFlowShip; at: number }>();

async function readBuilds(services: Services, row: CatalogConnectionRow): Promise<DeskFlowShip> {
  const body = await withDeadline(
    getJson(services, row, row.label || 'The build feed', '/'),
    SOURCE_DEADLINE_MS,
    'The build feed didn’t answer in time.',
  );
  const feed = DeskBuildFeed.safeParse(body);
  if (!feed.success) throw new Error('The build feed answered with something Whombat can’t read.');
  SHIPS.set(row.id, { ship: feed.data.ship, at: Date.now() });
  return feed.data.ship;
}

/* The page --------------------------------------------------------------------------------------------------------- */

/** What one read of the page found, before it becomes the view. */
export interface SoftwareParts {
  title: string;
  models: ModelsRead | null;
  modelsMissing: boolean;
  modelsDown: boolean;
  code: CodeRead | null;
  codeMissing: boolean;
  codeDown: boolean;
  whombatCouncil: WhombatCouncil | null;
  ship: DeskFlowShip | null;
  buildsMissing: boolean;
  buildsDown: boolean;
  /** The machines the software is made on, or why there are none. */
  machines?: MachinesRead | undefined;
  /** The newest thing that happened, within the hour. */
  news?: DeskFlowNews | null | undefined;
  now: Date;
  timeZone: string;
  locale?: string | null | undefined;
}

/** A Software page's own key: its viewer and its build feed, as the screens read it once for all its widgets. */
export const softwarePageKey = (ctx: Pick<WidgetCtx, 'viewer'>, opts: Readonly<Record<string, string>>) =>
  `${ctx.viewer.burrowId}\n${ctx.viewer.principal.id}\n${opts.builds ?? ''}\n${opts.machines ?? ''}`;

/** Reads every source of the page at once; each that fails says so and the rest still show. */
export async function readSoftware(
  services: Services,
  ctx: WidgetCtx,
  opts: Readonly<Record<string, string>>,
): Promise<SoftwareParts> {
  const rows = (await visibleConnections(services.db, ctx.viewer)).filter((r) => r.status !== 'error');
  const fusebox = rows.find((r) => r.catalogId === 'fusebox');
  const t3 = rows.find((r) => r.catalogId === 't3code');
  const builds = opts.builds
    ? rows.find((r) => r.id === opts.builds && r.catalogId === 'custom_api')
    : undefined;
  const settle = <T>(p: Promise<T>) =>
    p.then(
      (value) => ({ value, down: false }),
      () => ({ value: null, down: true }),
    );
  const burrowId = ctx.viewer.burrowId;
  const [models, code, council, ship, fleet] = await Promise.all([
    fusebox ? settle(readModels(services, fusebox, ctx.now)) : null,
    t3 ? settle(readCode(services, t3, ctx.now)) : null,
    readWhombatCouncil(services, burrowId).catch(() => null),
    builds ? settle(readBuilds(services, builds)) : null,
    settle(fleetOnce(burrowId, ctx.now.getTime(), () => deskFleet(services, burrowId, SOURCE_DEADLINE_MS))),
  ]);
  const kept = builds ? SHIPS.get(builds.id) : undefined;
  const shipNow = ship?.value ?? (kept && ctx.now.getTime() - kept.at <= SHIP_KEEP_MS ? kept.ship : null);
  const key = softwarePageKey(ctx, opts);
  // After the builds, which name the machines they run on.
  const machines = await readMachines(
    {
      key,
      fleet: fleet.value,
      fleetDown: fleet.down,
      chosen: opts.machines,
      ship: shipNow,
      t3Host: t3 ? hostOf(t3.baseUrl) : null,
      now: ctx.now,
    },
    hostsMachineReads(services),
  ).catch((): MachinesRead => ({ machines: [], state: 'down' }));
  const parts: SoftwareParts = {
    title: deskScreenWords(ctx.locale).own.software.name,
    models: models?.value ?? null,
    modelsMissing: !fusebox,
    modelsDown: !!models?.down,
    code: code?.value ?? null,
    codeMissing: !t3,
    codeDown: !!code?.down,
    whombatCouncil: council,
    ship: shipNow,
    buildsMissing: !builds,
    buildsDown: !!ship?.down,
    machines,
    now: ctx.now,
    timeZone: ctx.timeZone,
    locale: ctx.locale,
  };
  return { ...parts, news: noteNews(key, newsFacts(parts), ctx.now) };
}

/** What a read found that the page's news is made of: the threads, the council, the builds. */
export function newsFacts(p: SoftwareParts): NewsFacts {
  const code = p.code;
  const threads = new Map<string, NewsThread>();
  for (const t of code?.threads ?? [])
    if (!t.parent && atWork(t.status) && code)
      threads.set(t.id, { title: t.title, waiting: waitsForPerson(code, t) });
  const top = code?.threads.filter((t) => !t.parent) ?? [];
  // Without T3 Code's answer nothing says whether its council still sits.
  const council = code
    ? codeParts(code, p.whombatCouncil, p.locale).council
    : p.codeDown
      ? undefined
      : (p.whombatCouncil?.council ?? null);
  return {
    threads: code ? threads : null,
    listed: new Set(top.map((t) => t.id)),
    completed: new Set(top.filter((t) => t.status === 'completed').map((t) => t.id)),
    done: code?.snapshot ? finishedToday(code.snapshot, p.now, p.timeZone).done.length : null,
    council: council
      ? {
          topic: council.topic,
          ...(council.round ? { round: council.round } : {}),
          ...(council.rounds ? { rounds: council.rounds } : {}),
        }
      : council,
    ship: p.ship,
  };
}

/** How many top-level threads are at work on T3 Code, and their helpers at work; null without T3 Code's answer. */
function codeAtWork(code: CodeRead | null): { n: number; helpers: number } | null {
  if (!code) return null;
  const top = new Set(code.threads.filter((t) => !t.parent && atWork(t.status)).map((t) => t.id));
  const helpers = code.threads.filter((t) => t.parent && top.has(t.parent) && atWork(t.status)).length;
  return { n: top.size, helpers };
}

/** The threads at work as rows, the council, and how many more are at work and finished today. */
export function codeParts(
  code: CodeRead,
  whombat: WhombatCouncil | null,
  locale?: string | null,
): {
  threads: DeskFlowThread[];
  more: number;
  council: DeskFlowCouncil | null;
  leads: Set<string>;
  shares: Share[];
} {
  const top = code.threads.filter((t) => !t.parent && atWork(t.status));
  const helpers = new Map<string, number>();
  for (const t of code.threads)
    if (t.parent && atWork(t.status)) helpers.set(t.parent, (helpers.get(t.parent) ?? 0) + 1);
  const model = (program: string | null, id: string | null) => modelOf(code, program, id);
  // The council: Whombat's own while it works, else the T3 Code lead whose reviewers moved last.
  const leads = new Set<string>();
  const reviewing = new Set<string>(whombat?.threads ?? []);
  let council: DeskFlowCouncil | null = null;
  let seatThreads: (string | null)[] = [];
  let councilUpdated = 0;
  for (const t of top) {
    const reviewers = reviewersOf(code, t.id);
    if (!reviewers.length) continue;
    leads.add(t.id);
    for (const r of reviewers) reviewing.add(r.threadId);
    const theirs = whombat && reviewers.some((r) => whombat.threads.has(r.threadId));
    if (theirs || whombat?.threads.has(t.id)) continue;
    const found = t3CouncilSat(t, reviewers, model);
    const moved = Math.max(...reviewers.map((r) => Date.parse(r.updatedAt ?? '') || 0));
    if (found && moved >= councilUpdated) {
      council = found.council;
      seatThreads = found.seatThreads;
      councilUpdated = moved;
    }
  }
  for (const t of top) if (whombat?.threads.has(t.id)) leads.add(t.id);
  if (whombat && (!council || whombat.updatedAt.getTime() >= councilUpdated)) {
    council = whombat.council;
    seatThreads = whombat.seatThreads ?? [];
  }
  const activity = code.snapshot?.activity;
  const waits = (t: Listed) => waitsForPerson(code, t);
  // Those waiting for the person always show; then the ones that moved last; drawn in the order they started, so a
  // row keeps its place while it works.
  const chosen = [...top]
    .sort(
      (a, b) =>
        Number(waits(b)) - Number(waits(a)) ||
        Number(leads.has(b.id)) - Number(leads.has(a.id)) ||
        b.updatedAt.localeCompare(a.updatedAt),
    )
    .slice(0, DESK_FLOW_THREADS_MAX)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const threads = chosen.map((t): DeskFlowThread => {
    const a = activity?.get(t.id);
    const waiting = waits(t);
    const lead = leads.has(t.id);
    const state: DeskFlowThread['state'] = waiting
      ? 'waiting'
      : lead
        ? 'council'
        : startingStates.has(t.status)
          ? 'starting'
          : 'working';
    const step = waiting
      ? a?.asks
        ? tServer(locale, 'desk.software.asks')
        : a?.approval
          ? tServer(locale, 'desk.software.permission', { what: a.approval.slice(0, 80) })
          : tServer(locale, 'desk.software.permissionPlain')
      : lead && council?.round
        ? tServer(locale, 'desk.software.council', { round: council.round })
        : lead
          ? tServer(locale, 'desk.software.councilPlain')
          : undefined;
    const since = (waiting ? a?.waitingSince : a?.startedAt) ?? null;
    const project =
      code.projects.get(t.projectId) ?? code.snapshot?.projects.find((p) => p.id === t.projectId)?.title;
    const words = model(t.program, t.model);
    const n = helpers.get(t.id) ?? 0;
    return {
      id: flowKey(code.connectionId, t.id),
      title: (t.title || '—').slice(0, 120),
      ...(project ? { project: project.slice(0, 40) } : {}),
      who: whoOf(t.model, t.program),
      ...(words ? { model: words } : {}),
      state,
      ...(step ? { step: step.slice(0, 120) } : {}),
      ...(since ? { since: since.toISOString() } : {}),
      ...(n ? { helpers: n } : {}),
      ...(t.byAgent ? { assistant: true } : {}),
    };
  });
  // Who takes each maker's coding tokens: each thread at work that doesn't wait for the person, each helper of one
  // (for its own maker, into its thread's card) that isn't a council's reviewer, and each thinking seat of the council.
  // A thread or helper T3 Code calls waiting is held by a command or a helper of its own: it asks its maker for
  // nothing until that ends, however lately it moved (its helpers still take theirs).
  const asking = (t: Listed) => t.status !== 'waiting';
  const byId = new Map(code.threads.map((t) => [t.id, t]));
  const shown = new Map(chosen.map((t) => [t.id, flowKey(code.connectionId, t.id)]));
  const moved = (id: string) => code.movedAt.get(id) ?? 0;
  const rootOf = (t: Listed): Listed | null => {
    let at: Listed | undefined = t;
    for (let i = 0; at?.parent && i < 8; i++) at = byId.get(at.parent);
    return at && !at.parent ? at : null;
  };
  const shares: Share[] = [];
  for (const t of top) {
    const who = whoOf(t.model, t.program);
    if (who !== 'other' && !waits(t) && asking(t))
      shares.push({ to: shown.get(t.id) ?? HIDDEN, who, movedAt: moved(t.id) });
  }
  for (const h of code.threads) {
    if (!h.parent || !atWork(h.status) || !asking(h) || reviewing.has(h.id)) continue;
    const root = rootOf(h);
    const who = whoOf(h.model, h.program);
    if (!root || !atWork(root.status) || who === 'other') continue;
    shares.push({ to: shown.get(root.id) ?? HIDDEN, who, movedAt: moved(h.id) });
  }
  council?.seats.forEach((seat, i) => {
    const thread = seatThreads[i];
    if (seat.who !== 'other' && seat.pose === 'thinking')
      shares.push({ to: COUNCIL, who: seat.who, movedAt: thread ? moved(thread) : 0 });
  });
  return { threads, more: Math.max(0, top.length - threads.length), council, leads, shares };
}

/* Where the tokens go now ---------------------------------------------------------------------------------------- */

/**
 * A piece of work that takes a share of its maker's coding tokens: a thread on the page (by its key), the council, or
 * a thread past the page's six (`HIDDEN`, which keeps the others' shares honest and draws nothing), and when it moved.
 */
export interface Share {
  to: string;
  who: DeskFlowMakerId;
  movedAt: number;
}
export const COUNCIL = 'council';
const HIDDEN = 'hidden';
/** Work that moved this long ago still takes its maker's tokens; work quiet for longer takes none, even at work. */
export const ACTIVE_MS = 60_000;
/** Less than this many tokens a second shows as none: no flow is drawn for it. */
const FLOWING = 0.5;

/**
 * Where each maker's tokens flow now. Fusebox's log doesn't say which thread asked, so a maker's coding tokens are
 * shared equally over its work that moved lately (`ACTIVE_MS`, and the collected records' minute more where some of
 * its tokens are those); none goes to work that didn't move, and none flows where the maker sends none. Its coding
 * tokens with no work here to take them go *Elsewhere*, with what other programs asked for; a Whombat's own keys'
 * tokens go to *Whombat*. Without a gateway nothing measures the tokens: work that moved gets a flow without a rate.
 */
export function attribute(
  shares: readonly Share[],
  models: Pick<ModelsRead, 'split' | 'lagged'> | null,
  now: number,
): {
  inflow: Map<string, DeskFlowInflow[]>;
  sinks: DeskFlowSinks;
  answering: Record<DeskFlowMakerId, number>;
} {
  const into = new Map<string, Map<DeskFlowMakerId, number | undefined>>();
  const add = (to: string, who: DeskFlowMakerId, rate: number | undefined) => {
    const row = into.get(to) ?? new Map<DeskFlowMakerId, number | undefined>();
    const was = row.get(who);
    row.set(who, rate === undefined ? was : (was ?? 0) + rate);
    into.set(to, row);
  };
  const sinks: DeskFlowSinks = { whombat: [], elsewhere: [] };
  const answering = { claude: 0, openai: 0, gemini: 0 };
  for (const who of MAKERS) {
    const window = ACTIVE_MS + (models?.lagged[who] ? COLLECTED_LAG_MS : 0);
    const active = shares.filter((s) => s.who === who && now - s.movedAt <= window);
    if (!models) {
      for (const s of active) add(s.to, who, undefined);
      answering[who] = active.length;
      continue;
    }
    const split = models.split[who];
    let elsewhere = split.other;
    if (split.code >= FLOWING) {
      if (active.length) for (const s of active) add(s.to, who, split.code / active.length);
      else elsewhere += split.code;
      answering[who] = active.length;
    }
    if (split.whombat >= FLOWING) sinks.whombat.push({ from: who, rate: round1(split.whombat) });
    if (elsewhere >= FLOWING) sinks.elsewhere.push({ from: who, rate: round1(elsewhere) });
  }
  const inflow = new Map<string, DeskFlowInflow[]>();
  for (const [to, row] of into) {
    if (to === HIDDEN) continue;
    inflow.set(
      to,
      MAKERS.flatMap((from) =>
        row.has(from)
          ? [
              {
                from,
                ...(row.get(from) === undefined ? {} : { rate: Math.max(0.1, round1(row.get(from) ?? 0)) }),
              },
            ]
          : [],
      ),
    );
  }
  return { inflow, sinks, answering };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** The page's view from one read. */
export function softwareView(id: string, p: SoftwareParts): Resolved {
  const code = p.code ? codeParts(p.code, p.whombatCouncil, p.locale) : null;
  const sat = code ? code.council : (p.whombatCouncil?.council ?? null);
  // Without T3 Code nothing says whether Whombat's own council's seats move: a thinking seat takes its share.
  const shares =
    code?.shares ??
    (sat?.seats ?? []).flatMap((s): Share[] =>
      s.who !== 'other' && s.pose === 'thinking'
        ? [{ to: COUNCIL, who: s.who, movedAt: p.now.getTime() }]
        : [],
    );
  const flow = attribute(shares, p.models, p.now.getTime());
  const councilIn = flow.inflow.get(COUNCIL);
  const council = sat && councilIn?.length ? { ...sat, inflow: councilIn } : sat;
  const threads = (code?.threads ?? []).map((t) => {
    const inflow = flow.inflow.get(t.id);
    return inflow?.length ? { ...t, inflow } : t;
  });
  // “Answering” counts the work its tokens flow into now, as the ribbons show it.
  const busy = (maker: DeskFlowMakerId) => flow.answering[maker];
  const inUse = (maker: DeskFlowMakerId) => {
    const names = [
      ...threads.filter((t) => t.who === maker).map((t) => t.model),
      ...(council?.seats.filter((s) => s.who === maker).map((s) => s.model) ?? []),
    ].filter((m): m is string => !!m);
    return [...new Set(names)].slice(0, 3).join(' · ').slice(0, 80);
  };
  const makers = MAKERS.map((maker): DeskFlowMaker => {
    const models = inUse(maker);
    const limits = p.models?.limits.get(maker);
    const week = p.models?.week.get(maker);
    return {
      id: maker,
      name: MAKER_NAMES[maker],
      ...(models ? { models } : {}),
      ...(p.models ? { rate: Math.round(p.models.rate[maker] * 10) / 10 } : {}),
      ...(p.models?.to[maker].length ? { to: p.models.to[maker] } : {}),
      busy: busy(maker),
      ...(p.models ? { minutes: p.models.minutes[maker] } : {}),
      ...(limits?.length ? { limits } : {}),
      ...(week ? { week } : {}),
    };
  });
  const done = p.code?.snapshot ? finishedToday(p.code.snapshot, p.now, p.timeZone).done.length : undefined;
  const missing = [
    ...(p.modelsMissing ? (['models'] as const) : []),
    ...(p.codeMissing ? (['code'] as const) : []),
    ...(p.buildsMissing ? (['builds'] as const) : []),
  ];
  const down = [
    ...(p.modelsDown ? (['models'] as const) : []),
    ...(p.codeDown ? (['code'] as const) : []),
    ...(p.buildsDown ? (['builds'] as const) : []),
  ];
  // Each machine with what of the page is at work on it: T3 Code's threads on the machine T3 Code runs on.
  const coding = codeAtWork(p.code);
  const machines = (p.machines?.machines ?? []).map(({ machine, t3 }): DeskFlowMachine => {
    const work = machineWork(machine, p.ship, t3 ? coding : null);
    return work.length ? { ...machine, work } : machine;
  });
  const view: DeskWidgetView = {
    kind: 'flows',
    id,
    title: p.title,
    at: p.now.toISOString(),
    makers,
    threads,
    ...(code?.more ? { more: code.more } : {}),
    ...(done !== undefined ? { done } : {}),
    ...(council ? { council } : {}),
    ...(p.ship ? { ship: p.ship } : {}),
    sinks: flow.sinks,
    ...(machines.length ? { machines } : p.machines?.state ? { machinesState: p.machines.state } : {}),
    ...(p.news ? { news: p.news } : {}),
    ...(missing.length ? { missing } : {}),
    ...(down.length ? { down } : {}),
  };
  return { view, private: true, refreshS: SOFTWARE_REFRESH_S };
}

/** The view a locked screen shows (DK-138): the flows and the states, without what the work is about. */
export function lockedFlows(
  v: Extract<DeskWidgetView, { kind: 'flows' }>,
  hidden: string,
): Extract<DeskWidgetView, { kind: 'flows' }> {
  const job = <J extends { what?: string | undefined; step?: string | undefined }>(j: J): J => {
    const { what: _what, ...rest } = j;
    return rest as J;
  };
  return {
    ...v,
    locked: true,
    // Other programs go by their client's name in Fusebox, which may be someone's device: unnamed while locked.
    makers: v.makers.map((m) =>
      m.to ? { ...m, to: m.to.map((o) => (o.to === 'other' ? { to: o.to, rate: o.rate } : o)) } : m,
    ),
    threads: v.threads.map(({ project: _p, step: _s, ...t }) => ({ ...t, title: hidden })),
    ...(v.council ? { council: { ...v.council, topic: hidden } } : {}),
    ...(v.ship
      ? {
          ship: {
            ...v.ship,
            tests: v.ship.tests.map(job),
            land: { ...(v.ship.land.now ? { now: job(v.ship.land.now) } : {}), queue: [] },
            ci: v.ship.ci.map(job),
            release: {
              ...v.ship.release,
              ...(v.ship.release.candidate ? { candidate: job(v.ship.release.candidate) } : {}),
            },
            apps: v.ship.apps.map((a) => ({ ...a, job: job(a.job) })),
          },
        }
      : {}),
    // The machines keep their names and figures; what runs on them, and what the news is about, don't show.
    ...(v.machines
      ? {
          machines: v.machines.map((m) =>
            m.work ? { ...m, work: m.work.map(({ what: _w, step: _s, ...w }) => w) } : m,
          ),
        }
      : {}),
    ...(v.news ? { news: job(v.news) } : {}),
  };
}
