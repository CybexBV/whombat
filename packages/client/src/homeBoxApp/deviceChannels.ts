/**
 * What stands behind each value Home may switch, in the apps (Home API 2.25, `devices.channels`,
 * `docs/contracts/home-move-in.md`): who may open it and whether they may choose, the summary, each value's hardware,
 * terms, freshness and writer, the ties only the owner settles, the routines held until someone checks them, and the
 * owner's preview of a writer choice. Also what local push setup (`pushSetup.ts`) shares with it: who may open either
 * and the preview a page holds until the owner confirms it. Pure and shared by the web and the phone;
 * `channelSetupReact.ts` reads.
 *
 * Both calls are the owner's alone, reads included, and only on the home network or the box's own Link: an app never
 * asks them otherwise, so a Whombat's relay never carries what stands behind the home's devices. A page shows only
 * what a row says; a guess never shows as switching, and nothing here switches a device or turns a routine on.
 */

import { formatLocaleOf } from '@whombat/core/i18n';
import {
  CHANNEL_NEXT,
  CHANNEL_SETUP_FRESH_SECONDS,
  type ChannelApproval,
  type ChannelNextAction,
  type ChannelRefusal,
  type ChannelRow,
  type ChannelSummary,
  type ChannelWriterState,
  channelSetupRouteAllowed,
  channelWrites,
  type DeviceChannelsInput,
  DeviceChannelsInput as DeviceChannelsInputSchema,
  deviceChannelsView,
  type HeldSetupPreview,
  HOME_CHANNEL_SETUP_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  type PushSummary,
  pushSetupView,
  type RequestId,
  setupConfirmInput,
  type WriterChoice,
  type WriterPreview,
  type WriterTie,
  type WriterTieRef,
} from '@whombat/home-api/v2';
import { formatHomeCount, homeList } from '../homeBox/views';
import { type HomeViewOptions, homeClock } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_CHANNELS_WORDS } from '../i18n/messages/homeChannels';
import { homeMoveInWhen } from './homeMove';
import { fillWords } from './words';

// The contract's shapes the screens draw, so an app needs no dependency of its own on the contract.
export type {
  ChannelApproval,
  ChannelNextAction,
  ChannelRefusal,
  ChannelRow,
  ChannelSummary,
  ChannelWriterState,
  WriterChoice,
  WriterPreview,
  WriterTie,
  WriterTieRef,
} from '@whombat/home-api/v2';
export { CHANNEL_SETUP_FRESH_SECONDS, HOME_CHANNEL_SETUP_MINOR };

/** The page's words and channel review's, in the page's language. */
export function homeChannelsWords(locale?: string | null) {
  return clientTree(locale, HOME_CHANNELS_WORDS);
}
export type HomeChannelsWords = ReturnType<typeof homeChannelsWords>;

type Vars = Record<string, string | number>;
const fill = (text: string, vars: Vars) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
const words = (o: HomeViewOptions) => homeChannelsWords(o.locale);
const count = (n: number, o: HomeViewOptions) => formatHomeCount(n, o.locale);

/* Who opens it, and who chooses ---------------------------------------------------------------------------------- */

/** The two calls of 2.25, each a part of the page. */
export type HomeSetupCall = 'devices.channels' | 'push.setup';

/** Whether a Home box has channel review and local push setup: Home API 2 from the minor that brought them. */
export function homeChannelSetupSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_CHANNEL_SETUP_MINOR;
}

/** Whether this role opens them: the owner alone, reads included. */
export function homeChannelSetupMayOpen(role: HomeRole | null | undefined): boolean {
  return role === 'owner';
}

/** Whether a page offers its way in: a Home box that has them, to its owner. */
export function homeChannelSetupOffered(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  role: HomeRole | null | undefined,
): boolean {
  return homeChannelSetupSpoken(api) && homeChannelSetupMayOpen(role);
}

/** Who asks, and how. `route`: the session's route, or while it is down the one the page last read over. */
export interface HomeSetupAsker {
  role: HomeRole | null | undefined;
  route: HomeRoute | null | undefined;
  connected: boolean;
}

/** Whether a page may ask the Home box now: the owner, connected over the home network or the box's own Link. */
export function homeChannelSetupMayAsk(asker: HomeSetupAsker): boolean {
  return (
    homeChannelSetupMayOpen(asker.role) &&
    asker.connected &&
    !!asker.route &&
    channelSetupRouteAllowed(asker.route)
  );
}

export type HomeSetupAccess<S> =
  /** Below 2.25: nothing new shows; the page says an update brings it. */
  | { view: 'older' }
  /** Never asked: anyone but the owner (`role`), or a session through a Whombat (`route`). */
  | { view: 'closed'; why: 'role' | 'route' }
  /** Nothing to show: an answer that doesn't read, one from this device's future, or nothing read while offline. */
  | { view: 'unavailable'; why: 'answer' | 'future' | 'offline' }
  | {
      view: 'shown';
      summary: S;
      /** Connected and read within the last two minutes. */
      current: boolean;
      /** The owner may preview and confirm now. */
      choose: boolean;
      readOnly: 'offline' | 'stale' | null;
    };

/**
 * What a page shows from the summary it holds for one of the calls, as the contract's `setupView` decides it, with why
 * it shows nothing or only reads. A role the app doesn't know yet counts as a member; a session that isn't open keeps
 * the route the page last read over, so a summary read at home stays readable offline and one through a Whombat never
 * shows.
 */
export function homeSetupAccess(
  call: 'devices.channels',
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  data: unknown,
  now: number,
  asker: HomeSetupAsker,
): HomeSetupAccess<ChannelSummary>;
export function homeSetupAccess(
  call: 'push.setup',
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  data: unknown,
  now: number,
  asker: HomeSetupAsker,
): HomeSetupAccess<PushSummary>;
export function homeSetupAccess(
  call: HomeSetupCall,
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  data: unknown,
  now: number,
  asker: HomeSetupAsker,
): HomeSetupAccess<ChannelSummary | PushSummary> {
  const minor = api && api.major === 2 ? api.minor : -1;
  if (!homeChannelSetupSpoken(api)) return { view: 'older' };
  const role: HomeRole = asker.role ?? 'member';
  if (role !== 'owner') return { view: 'closed', why: 'role' };
  const route: HomeRoute = asker.route ?? 'whombat';
  if (!channelSetupRouteAllowed(route)) return { view: 'closed', why: 'route' };
  const who = { role, route, connected: asker.connected };
  const seen =
    call === 'devices.channels'
      ? deviceChannelsView(minor, data, now, who)
      : pushSetupView(minor, data, now, who);
  if (seen.view === 'older') return { view: 'older' };
  if (seen.view === 'unavailable') {
    if (data === null || data === undefined)
      return { view: 'unavailable', why: asker.connected ? 'answer' : 'offline' };
    const summary = (data as { summary?: { checked?: unknown } } | null)?.summary;
    const checked = typeof summary?.checked === 'string' ? Date.parse(summary.checked) : Number.NaN;
    return { view: 'unavailable', why: Number.isFinite(checked) && checked > now ? 'future' : 'answer' };
  }
  return {
    view: 'shown',
    summary: seen.summary,
    current: seen.current,
    choose: seen.choose,
    readOnly: !asker.connected ? 'offline' : !seen.current ? 'stale' : null,
  };
}

/** When a summary stops counting as current (ms), so a page stops offering choices on time. */
export function homeSetupFreshUntil(summary: { readonly checked: string }): number {
  return Date.parse(summary.checked) + CHANNEL_SETUP_FRESH_SECONDS * 1000;
}

/** Why a page shows nothing: older, closed or unavailable. */
export function homeSetupNoneText(
  access: Exclude<HomeSetupAccess<unknown>, { view: 'shown' }>,
  o: HomeViewOptions = {},
): string {
  const w = words(o).access;
  if (access.view === 'older') return w.older;
  if (access.view === 'closed') return access.why === 'role' ? w.role : w.route;
  return access.why === 'future' ? w.future : access.why === 'offline' ? w.offlineEmpty : w.unavailable;
}

/** The line saying the page only reads now, or null when the owner may choose. */
export function homeSetupReadOnlyText(
  access: Extract<HomeSetupAccess<{ checked: string }>, { view: 'shown' }>,
  o: HomeViewOptions = {},
): string | null {
  const w = words(o).access;
  const when = homeMoveInWhen(access.summary.checked, o);
  if (access.readOnly === 'offline') return fill(w.offline, { when });
  if (access.readOnly === 'stale') return fill(w.stale, { when });
  return null;
}

/** `Version 41 · checked on the Home box at 10:00`. */
export function homeSetupCheckedText(
  summary: { readonly revision: number; readonly checked: string },
  o: HomeViewOptions = {},
): string {
  return fill(words(o).access.checked, {
    revision: summary.revision,
    when: homeMoveInWhen(summary.checked, o),
  });
}

/* A preview the page holds ---------------------------------------------------------------------------------------- */

/**
 * The preview a page keeps until the owner confirms it, for that Home box and call only, with the request id its one
 * confirmation goes with. Kept in memory, never shown and never saved: the token goes back to the box that gave it,
 * once, while it holds.
 */
export interface HomeSetupHeld extends HeldSetupPreview {
  request: RequestId;
  /** The revision the preview was made at: a page whose summary moved on previews again. */
  revision: number;
}

/** The confirmation to send for a held preview, or null when it isn't this box's and call's or no longer holds. */
export function homeSetupConfirmInput(
  held: HomeSetupHeld | null,
  to: { box: string; call: HomeSetupCall },
  now: number,
) {
  return setupConfirmInput(held, to, now, held?.request ?? '');
}

/** When a held token runs out (ms), or NaN for one that doesn't say. */
export function homeSetupExpires(held: Pick<HeldSetupPreview, 'expires'>): number {
  return Date.parse(held.expires);
}

/** `This preview holds until 10:05.` */
export function homeSetupExpiresText(expires: string, o: HomeViewOptions = {}): string {
  return fill(words(o).preview.expires, { time: homeClock(expires, o) });
}

/* The summary ---------------------------------------------------------------------------------------------------- */

/** The writer states the summary counts and the values list filters by. */
export type HomeChannelStat = 'writes' | 'read_only' | 'secondary' | 'tie';
export const HOME_CHANNEL_STATS: readonly HomeChannelStat[] = ['writes', 'read_only', 'secondary', 'tie'];

export interface HomeChannelSummaryView {
  title: string;
  lead: string;
  revision: number;
  checked: string;
  values: string;
  stats: { stat: HomeChannelStat; label: string; count: number; countText: string; warn: boolean }[];
  /** Guesses, unavailable, stale, lapsed and chosen ties, held routines: those that aren't 0. */
  counts: string[];
  nothingSwitches: string;
  /** For the parts' counts. */
  ties: number;
  held: number;
  total: number;
}

export function homeChannelSummaryView(s: ChannelSummary, o: HomeViewOptions = {}): HomeChannelSummaryView {
  const w = words(o);
  const c = w.summary;
  const n: Record<HomeChannelStat, number> = {
    writes: s.writes,
    read_only: s.readOnly,
    secondary: s.secondary,
    tie: s.ties.waiting,
  };
  return {
    title: c.title,
    lead: c.lead,
    revision: s.revision,
    checked: homeSetupCheckedText(s, o),
    values: c.values(s.values, { count: count(s.values, o) }),
    stats: HOME_CHANNEL_STATS.map((stat) => ({
      stat,
      label: c.stats[stat],
      count: n[stat],
      countText: count(n[stat], o),
      warn: stat === 'tie' && n[stat] > 0,
    })),
    counts: [
      s.inferred > 0 ? c.inferred(s.inferred, { count: count(s.inferred, o) }) : null,
      s.unavailable > 0 ? c.unavailable(s.unavailable, { count: count(s.unavailable, o) }) : null,
      s.stale > 0 ? c.stale(s.stale, { count: count(s.stale, o) }) : null,
      s.ties.lapsed > 0 ? c.lapsed(s.ties.lapsed, { count: count(s.ties.lapsed, o) }) : null,
      s.ties.chosen > 0 ? c.chosen(s.ties.chosen, { count: count(s.ties.chosen, o) }) : null,
      s.held > 0 ? c.held(s.held, { count: count(s.held, o) }) : null,
    ].filter((x): x is string => x !== null),
    nothingSwitches: w.access.nothingSwitches,
    ties: s.ties.waiting + s.ties.chosen,
    held: s.held,
    total: s.values,
  };
}

/* One value ------------------------------------------------------------------------------------------------------ */

export interface HomeChannelRowView {
  value: string;
  device: string;
  name: string;
  protocol: string;
  writer: ChannelWriterState;
  writerText: string;
  /** Why it is written that way, in a sentence. */
  writerLine: string;
  tone: 'ok' | 'warn' | 'plain';
  /** Home may switch it now through this record. */
  writes: boolean;
  /** `Output 2 of 2`, for a gang of a multi-gang device. */
  gang: string | null;
  /** The tie to settle, when it has one. */
  tie: WriterTieRef | null;
  /** Under its name: protocol, gang and reading. */
  sub: string;
  identity: string;
  terms: string;
  feedback: string;
  fresh: string;
  freshWarn: boolean;
  rules: string;
  /** Needs the owner: a tie, a guess, a held routine or no fresh reading. */
  attention: boolean;
}

function writerLine(row: ChannelRow, names: ReadonlyMap<string, string>, o: HomeViewOptions): string {
  const w = words(o).writerWhy;
  const name = (device: string) => names.get(device) ?? device;
  switch (row.writer.state) {
    case 'writes':
      return words(o).writer.writes;
    case 'read_only':
      return w[row.writer.why];
    case 'secondary':
      return fill(w.secondary, { device: name(row.writer.writer) });
    case 'tie':
      return w.tie;
    case 'chosen':
      return w.chosen;
    case 'not_chosen':
      return fill(w.not_chosen, { device: name(row.writer.writer) });
  }
}

function termsLine(t: ChannelRow['terms'], o: HomeViewOptions): string {
  const w = words(o).terms;
  const num = (v: number) =>
    new Intl.NumberFormat(formatLocaleOf(o.locale), { maximumFractionDigits: 3 }).format(v);
  return [
    `${w.direction[t.direction]} ${w.valueType[t.valueType]}`,
    t.unit ? fill(w.unit, { unit: t.unit }) : null,
    t.step !== null ? fill(w.step, { step: num(t.step) }) : null,
    t.range ? fill(w.range, { min: num(t.range.min), max: num(t.range.max) }) : null,
    t.states ? fill(w.states, { states: t.states.join(', ') }) : null,
  ]
    .filter((x): x is string => x !== null)
    .join(' · ');
}

/** How fresh a reading is: `Fresh at 09:59`, `No reading yet`, … */
export function homeChannelFreshText(
  fresh: { availability: 'available' | 'stale' | 'unknown' | 'unavailable'; at: string | null },
  o: HomeViewOptions = {},
): string {
  const w = words(o).fresh;
  if ((fresh.availability === 'available' || fresh.availability === 'stale') && fresh.at)
    return fill(w[fresh.availability], { when: homeMoveInWhen(fresh.at, o) });
  return w[
    fresh.availability === 'stale' || fresh.availability === 'available' ? 'unknown' : fresh.availability
  ];
}

/** One value: its device and route, who switches it and why, its hardware, terms, last reading and routines. */
export function homeChannelRowView(
  row: ChannelRow,
  o: HomeViewOptions & { names?: ReadonlyMap<string, string> } = {},
): HomeChannelRowView {
  const w = words(o);
  const id = row.identity;
  const writes = channelWrites(row.writer) && id.match === 'exact';
  const gang = id.gang ? fill(w.row.gang, { number: id.gang.number, of: id.gang.of }) : null;
  const fresh = homeChannelFreshText(row.fresh, o);
  const freshWarn = row.fresh.availability === 'unavailable' || row.fresh.availability === 'stale';
  const tie = 'tie' in row.writer ? row.writer.tie : null;
  const attention =
    row.writer.state === 'tie' ||
    id.match !== 'exact' ||
    row.held > 0 ||
    row.fresh.availability === 'unavailable';
  return {
    value: row.value,
    device: row.device,
    name: row.name,
    protocol: w.protocols[row.protocol],
    writer: row.writer.state,
    writerText: w.writer[row.writer.state],
    writerLine: writerLine(row, o.names ?? new Map(), o),
    tone: row.writer.state === 'tie' || row.held > 0 ? 'warn' : writes ? 'ok' : 'plain',
    writes,
    gang,
    tie,
    sub: [w.protocols[row.protocol], gang, fresh].filter(Boolean).join(' · '),
    identity: [
      w.identity[id.match],
      id.hardware === 'reported'
        ? w.identity.reported
        : id.hardware === 'pending'
          ? w.identity.pending
          : w.identity.noHardware,
      id.interview === 'done'
        ? w.identity.interviewDone
        : id.interview === 'pending'
          ? w.identity.interviewPending
          : null,
      id.swaps > 0 ? w.identity.swaps(id.swaps, { count: count(id.swaps, o) }) : null,
    ]
      .filter(Boolean)
      .join(' · '),
    terms: termsLine(row.terms, o),
    feedback: w.terms.feedback[row.terms.feedback],
    fresh,
    freshWarn,
    rules:
      row.rules === 0
        ? w.row.noRules
        : [
            w.row.rulesSome(row.rules, { count: count(row.rules, o) }),
            row.held > 0 ? w.row.rulesHeld(row.held, { count: count(row.held, o) }) : null,
          ]
            .filter(Boolean)
            .join(', '),
    attention,
  };
}

/** What the values list is narrowed to; each filter only narrows. */
export interface HomeChannelFilter {
  writer?: ChannelWriterState;
  attention?: true;
  device?: string;
}

/** The read of one page of values with these filters. */
export function homeChannelsInput(
  filter: HomeChannelFilter,
  after?: string | null,
): Extract<DeviceChannelsInput, { action: 'channels' }> {
  return DeviceChannelsInputSchema.parse({
    action: 'channels',
    ...(filter.writer && { writer: filter.writer }),
    ...(filter.attention && { attention: true }),
    ...(filter.device && { device: filter.device }),
    ...(after && { after }),
  }) as Extract<DeviceChannelsInput, { action: 'channels' }>;
}

/** A value's routines, from its detail. */
export function homeChannelRulesView(
  detail: {
    rules: readonly { rule: string; name: string; scene: string | null; held: boolean }[];
    rulesMore: number;
  },
  o: HomeViewOptions = {},
): { rules: { rule: string; name: string; line: string | null; held: boolean }[]; more: string | null } {
  const w = words(o).row;
  return {
    rules: detail.rules.map((r) => ({
      rule: r.rule,
      name: r.name,
      line: r.scene ? w.scene : null,
      held: r.held,
    })),
    more: detail.rulesMore > 0 ? w.rulesMore(detail.rulesMore, { count: count(detail.rulesMore, o) }) : null,
  };
}

/* Ties ----------------------------------------------------------------------------------------------------------- */

export interface HomeTieChoice {
  choose: WriterChoice;
  label: string;
  /** The claimant it is for, or null for undoing the choice. */
  device: string | null;
}

export interface HomeTieView {
  tie: WriterTieRef;
  title: string;
  scope: string;
  state: WriterTie['state'];
  lapsed: boolean;
  line: string;
  tone: 'ok' | 'warn' | 'plain';
  covers: string;
  claimants: {
    device: string;
    name: string;
    line: string;
    chosen: boolean;
    available: boolean;
    /** The owner's choice of this one, when it isn't the writer already. */
    choice: HomeTieChoice | null;
  }[];
  /** Undoing the owner's choice, while one stands. */
  revoke: HomeTieChoice | null;
}

/** One tie: who claims it, who switches it now, and the owner's choices. */
export function homeTieView(tie: WriterTie, o: HomeViewOptions = {}): HomeTieView {
  const w = words(o);
  const t = w.ties;
  const chosen = tie.chosen?.device ?? null;
  const chosenName = tie.claimants.find((c) => c.device === chosen)?.name ?? '';
  return {
    tie: tie.tie,
    title: homeList(
      tie.claimants.map((c) => c.name),
      o.locale,
    ),
    scope: tie.scope === 'radio' ? t.radio : t.output,
    state: tie.state,
    lapsed: tie.lapsed,
    line:
      tie.state === 'chosen' && tie.chosen
        ? fill(t.chosen, { name: chosenName, by: tie.chosen.by, when: homeMoveInWhen(tie.chosen.at, o) })
        : tie.lapsed
          ? t.lapsed
          : t.waiting,
    tone: tie.state === 'chosen' ? 'ok' : 'warn',
    covers: fill(t.covers, {
      values: t.values(tie.values, { count: count(tie.values, o) }),
      rules: tie.rules > 0 ? t.rules(tie.rules, { count: count(tie.rules, o) }) : t.noRules,
    }),
    claimants: tie.claimants.map((c) => ({
      device: c.device,
      name: c.name,
      line: [
        w.protocols[c.protocol],
        t.claimantValues(c.values, { count: count(c.values, o) }),
        w.availability[c.availability],
      ].join(' · '),
      chosen: c.device === chosen,
      available: c.availability === 'available',
      choice:
        c.device === chosen
          ? null
          : {
              choose: { kind: 'confirm', device: c.device },
              label: chosen ? t.chooseOther : t.choose,
              device: c.device,
            },
    })),
    revoke: tie.state === 'chosen' ? { choose: { kind: 'revoke' }, label: t.revoke, device: null } : null,
  };
}

/** The owner's preview of a choice for a tie, at the revision they saw. */
export function homeWriterPreviewInput(
  tie: WriterTieRef,
  revision: number,
  choose: WriterChoice,
): Extract<DeviceChannelsInput, { action: 'writer.preview' }> {
  return DeviceChannelsInputSchema.parse({ action: 'writer.preview', tie, revision, choose }) as Extract<
    DeviceChannelsInput,
    { action: 'writer.preview' }
  >;
}

/* Approvals to revisit ------------------------------------------------------------------------------------------- */

/** A next step as an app offers it: within this page (`choose_writer`), or a page that already exists. */
export interface HomeApprovalStep {
  action: ChannelNextAction;
  label: string;
  call: string;
}

export interface HomeApprovalView {
  rule: string;
  name: string;
  values: { key: string; value: string; scene: string | null; why: string }[];
  valuesMore: string | null;
  next: HomeApprovalStep[];
}

/** A held routine: each value it can't switch now and why, and the steps that are safe to take next. */
export function homeApprovalView(a: ChannelApproval, o: HomeViewOptions = {}): HomeApprovalView {
  const w = words(o).approvals;
  return {
    rule: a.rule,
    name: a.name,
    values: a.values.map((v) => ({
      key: `${v.value}|${v.scene ?? ''}`,
      value: v.value,
      scene: v.scene ? fill(w.scene, { scene: v.scene }) : null,
      why: w.reasons[v.why],
    })),
    valuesMore: a.valuesMore > 0 ? w.valuesMore(a.valuesMore, { count: count(a.valuesMore, o) }) : null,
    next: a.next.map((action) => ({ action, label: w.steps[action], call: CHANNEL_NEXT[action].call })),
  };
}

/* The owner's preview -------------------------------------------------------------------------------------------- */

export interface HomeWriterPreviewView {
  title: string;
  lead: string;
  values: {
    key: string;
    name: string;
    value: string;
    gang: string | null;
    before: string;
    after: string;
    /** It switches after the choice. */
    writes: boolean;
  }[];
  valuesMore: string | null;
  rules: { rule: string; name: string; effect: 'held' | 'refused'; line: string }[];
  rulesMore: string | null;
  noRules: string | null;
  rulesNote: string;
  expires: string;
}

/** What a writer choice touches, value by value, and the routines it holds or refuses. */
export function homeWriterPreviewView(
  p: WriterPreview,
  o: HomeViewOptions & { names?: ReadonlyMap<string, string> } = {},
): HomeWriterPreviewView {
  const w = words(o);
  const pw = w.preview;
  const name = (device: string) => o.names?.get(device) ?? device;
  return {
    title:
      p.choose.kind === 'confirm' ? fill(pw.confirmTitle, { name: name(p.choose.device) }) : pw.revokeTitle,
    lead: pw.lead,
    values: p.values.map((v) => ({
      key: v.value,
      name: name(v.device),
      value: v.value,
      gang: v.gang ? fill(w.row.gang, { number: v.gang.number, of: v.gang.of }) : null,
      before: pw.states[v.before],
      after: pw.states[v.after],
      writes: v.after === 'chosen',
    })),
    valuesMore: p.valuesMore > 0 ? pw.valuesMore(p.valuesMore, { count: count(p.valuesMore, o) }) : null,
    rules: p.rules.map((r) => ({
      rule: r.rule,
      name: r.name,
      effect: r.effect,
      line: (r.effect === 'held' ? pw.held : pw.refused)(r.values, { count: count(r.values, o) }),
    })),
    rulesMore: p.rulesMore > 0 ? pw.rulesMore(p.rulesMore, { count: count(p.rulesMore, o) }) : null,
    noRules: p.rules.length === 0 && p.rulesMore === 0 ? pw.noRules : null,
    rulesNote: pw.rulesNote,
    expires: homeSetupExpiresText(p.expires, o),
  };
}

/** What a saved writer choice says. */
export function homeWriterSavedText(
  saved: { again: boolean; tie: WriterTie },
  choose: WriterChoice | null,
  o: HomeViewOptions = {},
): string {
  const w = words(o).outcome;
  if (saved.again) return w.again;
  const writer = saved.tie.chosen?.device ?? null;
  if (choose?.kind === 'revoke' || writer === null) return w.revoked;
  const name = saved.tie.claimants.find((c) => c.device === writer)?.name ?? writer;
  return fill(w.chosen, { name });
}

/** A refusal of either call, in words; push setup's own refusals have theirs in `pushSetup.ts`. */
export function homeChannelRefusalText(why: ChannelRefusal, o: HomeViewOptions = {}): string {
  return words(o).refused[why];
}
