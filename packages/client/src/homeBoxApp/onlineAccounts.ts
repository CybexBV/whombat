/**
 * The owner's online accounts in the apps (Home API 2.35, `online`, `online.set`,
 * `docs/contracts/home-online-services.md`): who sees them and where, each account and its appliances in words, the
 * owner's new account with nothing chosen for them, and every change as the contract takes it. Pure and shared by the
 * web and the phone; `onlineAccountsReact.ts` reads and sends.
 *
 * Only the owner sees any of it, and only on the home network or the box's own Link: an admin, a member, a shared
 * screen or a session through a Whombat is never shown an account. Everything is read only: the apps never offer a scope
 * that changes an appliance, and say plainly that this Home box can't sign in to an account yet. What the clock knows
 * wins over an old answer: consent past its end shows as ended, and a reading older than the contract's limit, or from
 * an account that doesn't read now, never shows as current.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  HOME_ONLINE_SERVICES_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  ONLINE_ACCOUNTS_MAX,
  ONLINE_OFFERED_SCOPES,
  ONLINE_READING_FRESH_MINUTES,
  ONLINE_SCOPES,
  ONLINE_STATUSES,
  type OnlineAccountRow,
  type OnlineApplianceRow,
  type OnlineOutput,
  type OnlineProvider,
  type OnlineScope,
  type OnlineSetInput,
  OnlineSetInput as OnlineSetInputSchema,
  type OnlineSetOutput,
  type OnlineSetRefusal,
  type OnlineStatus,
  onlineReadsLeft,
  onlineView,
} from '@whombat/home-api/v2';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { type HomeViewOptions, homeClock, homeDayKey } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_ONLINE_WORDS } from '../i18n/messages/homeOnline';
import { homeAppErrorText } from './api';
import { fillWords } from './words';

// The contract's shapes the screens draw, so an app needs no dependency of its own on the contract.
export type {
  OnlineAccountRow,
  OnlineApplianceRow,
  OnlineOutput,
  OnlineProvider,
  OnlineScope,
  OnlineSetRefusal,
  OnlineStatus,
} from '@whombat/home-api/v2';
export { HOME_ONLINE_SERVICES_MINOR, ONLINE_ACCOUNTS_MAX, ONLINE_OFFERED_SCOPES } from '@whombat/home-api/v2';

export function homeOnlineWords(locale?: string | null) {
  return clientTree(locale, HOME_ONLINE_WORDS);
}
export type HomeOnlineWords = ReturnType<typeof homeOnlineWords>;

const words = (o: HomeViewOptions) => homeOnlineWords(o.locale);
const fill = (text: string, vars: Record<string, string | number>) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));

/* Who sees it, and where ----------------------------------------------------------------------------------------- */

/** Whether a Home box has online accounts: Home API 2.35 or later. Below it nothing shows and nothing is asked. */
export function homeOnlineSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_ONLINE_SERVICES_MINOR;
}

/** Who asks, and how: their role, the route of their session, and whether it is open now. */
export interface HomeOnlineAsker {
  role: HomeRole | null | undefined;
  /** The route of the session open now; null while it isn't. */
  route: HomeRoute | null | undefined;
  connected: boolean;
}

export type HomeOnlineAccess =
  /** Below 2.35: nothing, anywhere. */
  | { view: 'older' }
  /** Not the owner (or not known yet): nothing shows, not even that accounts exist. */
  | { view: 'hidden' }
  /** The owner, but not where accounts may be read now: the page says why and asks nothing. */
  | { view: 'away'; why: 'offline' | 'route' }
  /** The owner, connected on the home network or the box's own Link: read and change. */
  | { view: 'shown' };

/** What a page offers of online accounts now, as the contract's `onlineView` decides. */
export function homeOnlineAccess(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  asker: HomeOnlineAsker,
): HomeOnlineAccess {
  if (!api || !homeOnlineSpoken(api)) return { view: 'older' };
  if (asker.role !== 'owner') return { view: 'hidden' };
  if (!asker.connected || !asker.route) return { view: 'away', why: 'offline' };
  return onlineView(api.minor, { role: 'owner', route: asker.route })
    ? { view: 'shown' }
    : { view: 'away', why: 'route' };
}

/** Why the page can't show the accounts now, in words; null when it can. */
export function homeOnlineAwayText(access: HomeOnlineAccess, o: HomeViewOptions = {}): string | null {
  if (access.view !== 'away') return null;
  const w = words(o).access;
  return access.why === 'offline' ? w.offline : w.route;
}

/* Words for times ------------------------------------------------------------------------------------------------ */

/** `14:21` today, `17 March` this year, `17 March 2027` in another. */
export function homeOnlineWhen(iso: string, now: number, o: HomeViewOptions = {}): string {
  const at = new Date(iso);
  const today = new Date(now);
  const [atDay, nowDay] = [homeDayKey(at, o), homeDayKey(today, o)];
  if (atDay === nowDay) return homeClock(at, o);
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    day: 'numeric',
    month: 'long',
    ...(atDay.slice(0, 4) !== nowDay.slice(0, 4) ? { year: 'numeric' } : {}),
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  }).format(at);
}

/* An account ----------------------------------------------------------------------------------------------------- */

const RANK = (s: OnlineStatus) => ONLINE_STATUSES.indexOf(s);

/** The account's status now: one whose consent the clock has passed is `expired`, whatever the answer said. */
export function homeOnlineStatusNow(
  row: Pick<OnlineAccountRow, 'status' | 'consentUntil'>,
  now: number,
): OnlineStatus {
  if (Date.parse(row.consentUntil) <= now && RANK(row.status) > RANK('expired')) return 'expired';
  return row.status;
}

/** The scopes in words, in the contract's order. */
export function homeOnlineScopesText(scopes: readonly OnlineScope[], o: HomeViewOptions = {}): string {
  const w = words(o).scopes;
  return ONLINE_SCOPES.filter((s) => scopes.includes(s))
    .map((s) => w[s])
    .join(' · ');
}

export interface HomeOnlineApplianceView {
  appliance: string;
  /** What it is, by kind: the provider's names and ids never reach the apps. */
  title: string;
  connected: boolean;
  /** `Running · door closed`, or that it is out of reach. */
  state: string;
  /** When it was reported, and whether that still stands for now; null when it has no state. */
  when: string | null;
  /** Its state stands for now: fresh by the answer and the clock, from an account that reads now. */
  fresh: boolean;
  notes: string[];
}

function applianceView(
  a: OnlineApplianceRow,
  reading: boolean,
  now: number,
  o: HomeViewOptions,
): HomeOnlineApplianceView {
  const w = words(o).appliances;
  const title = w.kinds[a.kind];
  if (!a.connected)
    return {
      appliance: a.appliance,
      title,
      connected: false,
      state: w.outOfReach,
      when: null,
      fresh: false,
      notes: [],
    };
  const observed = Date.parse(a.observed);
  const fresh =
    reading && a.fresh && observed <= now + 60_000 && now - observed <= ONLINE_READING_FRESH_MINUTES * 60_000;
  const parts = [a.operation ? w.operations[a.operation] : null, a.door ? w.doors[a.door] : null].filter(
    (x): x is string => x !== null,
  );
  const at = homeOnlineWhen(a.observed, now, o);
  return {
    appliance: a.appliance,
    title,
    connected: true,
    state: parts.length ? parts.join(' · ') : w.noState,
    when: fill(fresh ? w.reported : w.stale, { when: at }),
    fresh,
    notes: [
      a.localControl ? w.byHand : null,
      a.remoteStart ? w.remote : null,
      a.unsupported > 0 ? w.unsupported(a.unsupported, { count: a.unsupported }) : null,
    ].filter((x): x is string => x !== null),
  };
}

/** What the owner may do with an account now, by its state; a revoked account is only forgotten. */
export interface HomeOnlineMay {
  on: boolean;
  off: boolean;
  renew: boolean;
  revoke: boolean;
  forget: boolean;
}

export interface HomeOnlineAccountView {
  account: string;
  label: string;
  provider: string;
  status: OnlineStatus;
  tone: 'ok' | 'warn' | 'off';
  statusText: string;
  statusLine: string;
  on: boolean;
  revoked: boolean;
  asked: string;
  granted: string;
  /** Granted beyond what was asked, never used; null when nothing was. */
  unused: string | null;
  consent: string;
  /** The last failure, its count and when the next read may be; null without one. */
  failure: string | null;
  quota: string;
  readsLeft: number;
  lastRead: string;
  appliances: HomeOnlineApplianceView[];
  may: HomeOnlineMay;
}

/** One account in words, at `now`. */
export function homeOnlineAccountView(
  row: OnlineAccountRow,
  now: number,
  o: HomeViewOptions = {},
): HomeOnlineAccountView {
  const w = words(o);
  const status = homeOnlineStatusNow(row, now);
  const revoked = row.revoked !== null || status === 'revoked';
  const at = (iso: string) => homeOnlineWhen(iso, now, o);
  const f = row.failure;
  const failure = f
    ? [
        fill(w.failure.line, { why: w.failure.why[f.code] }),
        w.failure.count(f.count, { count: f.count, when: at(f.since) }),
        f.retryAt === null
          ? w.failure.waits
          : Date.parse(f.retryAt) > now
            ? fill(w.failure.retry, { when: at(f.retryAt) })
            : null,
      ]
        .filter((x): x is string => x !== null)
        .join(' · ')
    : null;
  return {
    account: row.account,
    label: row.label,
    provider: w.providers[row.provider],
    status,
    tone: status === 'active' ? 'ok' : status === 'off' || status === 'revoked' ? 'off' : 'warn',
    statusText: w.status[status],
    statusLine: w.statusLine[status],
    on: row.on,
    revoked,
    asked: fill(w.asked, { scopes: homeOnlineScopesText(row.requested, o) }),
    granted: row.granted.length
      ? fill(w.granted, { scopes: homeOnlineScopesText(row.granted, o) })
      : w.grantedNone,
    unused: row.unused.length ? fill(w.unused, { scopes: homeOnlineScopesText(row.unused, o) }) : null,
    consent: fill(Date.parse(row.consentUntil) > now ? w.consent.until : w.consent.ended, {
      when: at(row.consentUntil),
    }),
    failure,
    quota: [
      fill(w.quota.used, { used: row.quota.usedToday, perDay: row.quota.perDay }),
      fill(w.quota.perMinute, { perMinute: row.quota.perMinute }),
    ].join(' · '),
    readsLeft: onlineReadsLeft(row),
    lastRead: row.lastSuccess ? fill(w.lastRead, { when: at(row.lastSuccess) }) : w.neverRead,
    appliances: row.appliances.map((a) => applianceView(a, status === 'active', now, o)),
    may: {
      on: !revoked && !row.on,
      off: !revoked && row.on,
      renew: !revoked,
      revoke: !revoked,
      forget: revoked,
    },
  };
}

/* The page ------------------------------------------------------------------------------------------------------- */

export interface HomeOnlineProviderView {
  provider: OnlineProvider;
  name: string;
  /** The scopes the owner may choose for it: what it offers that a Home box of 2.35 asks for, reads only. */
  scopes: OnlineScope[];
}

export interface HomeOnlineView {
  revision: string;
  /** The box-wide switch. */
  on: boolean;
  onLine: string;
  /** Said while the box-wide switch is off and an account is switched on. */
  boxOff: string | null;
  accounts: HomeOnlineAccountView[];
  providers: HomeOnlineProviderView[];
  /** No provider offers a sign-in this Home box can complete: the page says so, always, while it is true. */
  signInMissing: boolean;
  /** Already `ONLINE_ACCOUNTS_MAX` accounts: none can be added. */
  full: string | null;
  none: string | null;
}

/** The accounts as the owner reads them, at `now`. */
export function homeOnlineView(
  out: Extract<OnlineOutput, { status: 'accounts' }>,
  now: number,
  o: HomeViewOptions = {},
): HomeOnlineView {
  const w = words(o);
  const accounts = out.accounts.map((a) => homeOnlineAccountView(a, now, o));
  return {
    revision: out.revision,
    on: out.on,
    onLine: out.on ? w.box.on : w.box.off,
    boxOff: !out.on && out.accounts.some((a) => a.on) ? w.boxOff : null,
    accounts,
    providers: out.providers.map((p) => ({
      provider: p.provider,
      name: w.providers[p.provider],
      scopes: ONLINE_OFFERED_SCOPES.filter((s) => p.offered.includes(s)),
    })),
    signInMissing: out.providers.every((p) => p.signIn === 'not_offered'),
    full: out.accounts.length >= ONLINE_ACCOUNTS_MAX ? fill(w.form.full, { max: ONLINE_ACCOUNTS_MAX }) : null,
    none: accounts.length === 0 ? w.none : null,
  };
}

/* A new account, chosen by the owner ----------------------------------------------------------------------------- */

/** How long consent lasts, as the owner picks it. */
export const HOME_ONLINE_DAYS = [30, 90, 180, 365] as const;
export type HomeOnlineDays = (typeof HOME_ONLINE_DAYS)[number];

/** The budgets the owner picks from, each within the contract's limits. */
export const HOME_ONLINE_BUDGETS = {
  low: { perDay: 100, perMinute: 2 },
  standard: { perDay: 300, perMinute: 6 },
  high: { perDay: 500, perMinute: 20 },
} as const;
export type HomeOnlineBudget = keyof typeof HOME_ONLINE_BUDGETS;
export const HOME_ONLINE_BUDGET_KEYS = Object.keys(HOME_ONLINE_BUDGETS) as HomeOnlineBudget[];

export function homeOnlineDaysText(days: HomeOnlineDays, o: HomeViewOptions = {}): string {
  const w = words(o).days;
  return days === 30 ? w.d30 : days === 90 ? w.d90 : days === 180 ? w.d180 : w.d365;
}

/** What the owner picked so far: nothing is picked for them but the only provider there is. */
export interface HomeOnlineDraft {
  provider: OnlineProvider | null;
  label: string;
  scopes: readonly OnlineScope[];
  days: HomeOnlineDays | null;
  budget: HomeOnlineBudget | null;
}

export const HOME_ONLINE_EMPTY_DRAFT: HomeOnlineDraft = {
  provider: null,
  label: '',
  scopes: [],
  days: null,
  budget: null,
};

export type HomeOnlineMissing = 'provider' | 'label' | 'scopes' | 'days' | 'budget';
export type HomeOnlineCreate = Omit<Extract<OnlineSetInput, { action: 'create' }>, 'revision'>;

/**
 * The new account when every part is picked, else what is still missing, in the order the form asks. A scope the
 * provider doesn't offer for reading is never sent: the draft counts as having no scope until the owner picks again.
 */
export function homeOnlineDraftChoice(
  draft: HomeOnlineDraft,
  providers: readonly HomeOnlineProviderView[],
): { ok: true; create: HomeOnlineCreate } | { ok: false; missing: HomeOnlineMissing[] } {
  const only = providers.length === 1 ? (providers[0]?.provider ?? null) : null;
  const provider = providers.find((p) => p.provider === (draft.provider ?? only)) ?? null;
  const label = draft.label.trim();
  const offered = provider?.scopes ?? [];
  const scopes = ONLINE_SCOPES.filter((s) => draft.scopes.includes(s));
  const scopesOk = scopes.length > 0 && scopes.every((s) => offered.includes(s));
  const missing: HomeOnlineMissing[] = [];
  if (!provider) missing.push('provider');
  if (label.length < 1 || label.length > 64) missing.push('label');
  if (!scopesOk) missing.push('scopes');
  if (draft.days === null || !(HOME_ONLINE_DAYS as readonly number[]).includes(draft.days))
    missing.push('days');
  if (draft.budget === null || !(draft.budget in HOME_ONLINE_BUDGETS)) missing.push('budget');
  if (missing.length > 0 || !provider || draft.days === null || draft.budget === null)
    return { ok: false, missing };
  return {
    ok: true,
    create: {
      action: 'create',
      provider: provider.provider,
      label,
      scopes,
      consentDays: draft.days,
      ...HOME_ONLINE_BUDGETS[draft.budget],
    },
  };
}

export function homeOnlineMissingText(what: HomeOnlineMissing, o: HomeViewOptions = {}): string {
  return words(o).form.choose[what];
}

/* Changes -------------------------------------------------------------------------------------------------------- */

/** One change by the owner, with the account's label for what the page says after. */
export type HomeOnlineChange =
  | { kind: 'switch'; on: boolean }
  | { kind: 'create'; create: HomeOnlineCreate }
  | { kind: 'enable'; account: string; label: string; on: boolean }
  | { kind: 'renew'; account: string; label: string; days: HomeOnlineDays }
  | { kind: 'revoke'; account: string; label: string }
  | { kind: 'forget'; account: string; label: string };

/** The change as sent, at the revision the owner saw, checked against the contract so nothing else rides along. */
export function homeOnlineSetInput(change: HomeOnlineChange, revision: string): OnlineSetInput {
  const input =
    change.kind === 'switch'
      ? { action: 'switch', revision, on: change.on }
      : change.kind === 'create'
        ? { ...change.create, revision }
        : change.kind === 'enable'
          ? { action: 'enable', revision, account: change.account, on: change.on }
          : change.kind === 'renew'
            ? { action: 'renew', revision, account: change.account, days: change.days }
            : { action: change.kind, revision, account: change.account };
  return OnlineSetInputSchema.parse(input);
}

/** What a change that went through says. */
export function homeOnlineDoneText(
  change: HomeOnlineChange,
  out: Extract<OnlineSetOutput, { status: 'done' }>,
  now: number,
  o: HomeViewOptions = {},
): string {
  const w = words(o).done;
  switch (change.kind) {
    case 'switch':
      return change.on ? w.boxOn : w.boxOff;
    case 'create':
      return fill(w.created, { label: change.create.label });
    case 'enable':
      return fill(change.on ? w.on : w.off, { label: change.label });
    case 'renew':
      return fill(w.renewed, {
        label: change.label,
        when: out.account ? homeOnlineWhen(out.account.consentUntil, now, o) : '',
      });
    case 'revoke':
      return fill(w.revoked, { label: change.label });
    case 'forget':
      return fill(w.forgotten, { label: change.label });
  }
}

/** A refusal, in words: nothing changed. */
export function homeOnlineRefusalText(why: OnlineSetRefusal, o: HomeViewOptions = {}): string {
  return fill(words(o).refused[why], { max: ONLINE_ACCOUNTS_MAX });
}

/** A failed read or change in words; a Home box that doesn't know the calls says it has no online accounts yet. */
export function homeOnlineErrorText(error: unknown, o: HomeViewOptions = {}): string {
  if (error instanceof HomeBoxV2Error && error.error.code === 'unknown_call') return words(o).access.older;
  return homeAppErrorText(error, o);
}
