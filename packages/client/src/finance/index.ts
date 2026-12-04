/**
 * Whombat Finance in the apps (Whombat docs/decisions/finance.md, docs/architecture/finance.md): when the place and its
 * settings page show, the addresses the Inbox and the screens use, and what a refused change says (`details.code`).
 * Pure, so web and phone read it the same way. The hooks are `@whombat/client/finance/react`; the sidebar's one read
 * is `@whombat/client/finance/status`, so the page's first download doesn't carry the rest.
 */
import { type FinanceAccount, FinanceYearEnd, type OpenItem, type QuestionReason } from '@whombat/core';
import type { FinanceAccountsList, FinanceErrorCode } from '@whombat/core/contracts';
import {
  FINANCE_ADDRESS_MINOR,
  FINANCE_MINOR,
  type ProtocolVersion,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { ApiError } from '../http/errors';
import { decodeForUi } from '../tolerant';

/** Finance's place on the web. */
export const FINANCE_PATH = '/finance';

/** Finance's tabs, in the place's order: the overview is the place's own address. */
export const FINANCE_TABS = ['overview', 'todo', 'documents', 'bank', 'reports'] as const;
export type FinanceTab = (typeof FINANCE_TABS)[number];

/** Finance's pages: its tabs, and Import, a page of its own reached from the header's Add menu and the Bank cards. */
export const FINANCE_VIEWS = [...FINANCE_TABS, 'import'] as const;
export type FinanceView = (typeof FINANCE_VIEWS)[number];

export function isFinanceTab(value: unknown): value is FinanceTab {
  return typeof value === 'string' && (FINANCE_TABS as readonly string[]).includes(value);
}

export function isFinanceView(value: unknown): value is FinanceView {
  return typeof value === 'string' && (FINANCE_VIEWS as readonly string[]).includes(value);
}

/** A page's address: the overview is `/finance`, every other page `/finance/<page>`. */
export function financeTabPath(tab: FinanceView): string {
  return tab === 'overview' ? FINANCE_PATH : `${FINANCE_PATH}/${tab}`;
}

/** What decides whether Finance shows for this viewer. */
export interface FinanceShownInput {
  /** The session's protocol: Finance needs a box that speaks it. */
  protocol: ProtocolVersion | null | undefined;
  /** The viewer is the box's owner (members and admins never see Finance). */
  owner: boolean;
  /** `finance.status`'s `enabled`; undefined or null while unknown. */
  enabled?: boolean | null | undefined;
}

/** Whether the box can have Finance at all for this viewer: its owner, on a box that speaks Finance. */
export function financeAvailable(input: Pick<FinanceShownInput, 'protocol' | 'owner'>): boolean {
  return input.owner && protocolAtLeast(input.protocol, FINANCE_MINOR);
}

/**
 * Whether a business's form asks for a Dutch address's postcode and house number and looks the rest up: on a box that
 * looks addresses up (`finance.addressFind`); an older one gets the whole address typed.
 */
export function financeAddressLookup(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, FINANCE_ADDRESS_MINOR);
}

/**
 * Whether the Finance place shows in the sidebar: only for the owner, only on a box that speaks Finance, and only once
 * the box said Finance is on. While that is unknown it doesn't show, so a box without Finance never flashes it.
 */
export function financeShown(input: FinanceShownInput): boolean {
  return financeAvailable(input) && input.enabled === true;
}

/**
 * Whether Settings → Finance shows: for the owner on a box that speaks Finance, on or off (it is where Finance is
 * turned on).
 */
export function financeSettingsShown(input: Pick<FinanceShownInput, 'protocol' | 'owner'>): boolean {
  return financeAvailable(input);
}

/** Where the questions are: one business's (`admin`), those waiting for a business (`staging`) or all. */
export type FinanceAdminFilter = string | 'staging' | null;

/**
 * To do's address for a group, as the Inbox item opens it: `/finance/todo?admin=<id|staging>` with the reason when
 * there is one (only that reason's questions show, with a way to see everything).
 */
export function financeTodoHref(admin: FinanceAdminFilter, reason?: QuestionReason | null): string {
  const query = new URLSearchParams();
  if (admin) query.set('admin', admin);
  if (reason) query.set('reason', reason);
  const q = query.toString();
  return `${FINANCE_PATH}/todo${q ? `?${q}` : ''}`;
}

/** The old name of `financeTodoHref`: questions are in To do now (`/finance/questions` still opens it). */
export const financeQuestionsHref = financeTodoHref;

/** A dossier's page. */
export function financeDossierHref(dossierId: string): string {
  return `${FINANCE_PATH}/documents/${encodeURIComponent(dossierId)}`;
}

/** Settings → Finance, or one business's form on it (`new` for a new one). */
export function financeSettingsHref(admin?: string | 'new' | null): string {
  return `/settings?tab=finance${admin ? `&admin=${encodeURIComponent(admin)}` : ''}`;
}

/** Most pages one chart of accounts is read in (200 accounts each): past 10,000 accounts it says it stops there. */
export const FINANCE_CHART_PAGES_MAX = 50;

/** A business's whole chart of accounts in code order, with the version a chart change sends. */
export interface FinanceChart {
  administrationVersion: number;
  accounts: FinanceAccount[];
  /** More accounts than `FINANCE_CHART_PAGES_MAX` pages hold. */
  truncated: boolean;
}

/**
 * Every account of a chart, page after page (`finance.accountsList` gives at most 200 at a time). An audit file's chart
 * easily has more, and a screen that read only the first page couldn't offer the rest. The version is the first
 * page's: if the chart changed while the pages were read, a change sent with it is refused as stale, never applied to
 * a chart the owner didn't see.
 */
export async function loadFinanceChart(
  page: (
    cursor: string | null,
  ) => Promise<Pick<FinanceAccountsList, 'administrationVersion' | 'accounts' | 'nextCursor'>>,
): Promise<FinanceChart> {
  const read = await everyPage(page, FINANCE_CHART_PAGES_MAX);
  return {
    administrationVersion: read.pages[0]?.administrationVersion ?? 1,
    accounts: read.pages.flatMap((p) => p.accounts),
    truncated: read.truncated,
  };
}

/** Most pages of open items one screen reads (200 each): past 10,000 it says it stops there. */
export const FINANCE_OPEN_ITEMS_PAGES_MAX = 50;

/** A business's open items on a day, every page, in the list's order. */
export interface FinanceOpenItems {
  items: OpenItem[];
  /** More items than `FINANCE_OPEN_ITEMS_PAGES_MAX` pages hold: counts and totals cover only those read. */
  truncated: boolean;
}

/**
 * Every open item, page after page (`finance.reportsOpenItems` gives at most 200 at a time), so a screen's count and
 * total cover all of them, not the first page's.
 */
export async function loadFinanceOpenItems(
  page: (cursor: string | null) => Promise<{ items: OpenItem[]; nextCursor: string | null }>,
): Promise<FinanceOpenItems> {
  const read = await everyPage(page, FINANCE_OPEN_ITEMS_PAGES_MAX);
  return { items: read.pages.flatMap((p) => p.items), truncated: read.truncated };
}

/** A list's pages from the first, following each page's cursor, at most `max` of them. */
async function everyPage<P extends { nextCursor: string | null }>(
  page: (cursor: string | null) => Promise<P>,
  max: number,
): Promise<{ pages: P[]; truncated: boolean }> {
  const pages: P[] = [];
  let cursor: string | null = null;
  for (let n = 0; n < max; n += 1) {
    const data = await page(cursor);
    pages.push(data);
    cursor = data.nextCursor;
    if (!cursor) return { pages, truncated: false };
  }
  return { pages, truncated: true };
}

/** Why the box refused a Finance change, read from its answer. */
export interface FinanceRefusal {
  /** `details.code`: one of `FINANCE_ERROR_CODES`, or another code the box sent. */
  code: FinanceErrorCode | (string & {});
  /** A stale change: the object as it is now (`details.current`). */
  current?: unknown;
  /** A proposal that can't be approved yet: what keeps it (`details.problems`). */
  problems?: readonly string[];
  /** Extra refusal reason (`details.reason`, e.g. `DraftLookReason` on `needs_look` or `before_start`). */
  reason?: unknown;
  /** All refusal reasons (`details.reasons`, e.g. on `needs_look`). */
  reasons?: readonly unknown[];
  /** The receipt that holds a bank line, when another can't go on it (`details.holder`, `line_has_receipt`). */
  holder?: { dossierId: string; shop: string | null; date: string | null };
  /** The HTTP status the box answered with. */
  status: number;
}

/** The refusal in a failed Finance call's answer; null when the failure wasn't one (the connection, a bug). */
export function financeRefusal(error: unknown): FinanceRefusal | null {
  if (!(error instanceof ApiError)) return null;
  const details = (error.details ?? null) as Record<string, unknown> | null;
  const code =
    details && typeof details.code === 'string'
      ? details.code
      : error.code === 'unknown'
        ? null
        : String(error.code);
  if (!code) return null;
  const out: FinanceRefusal = { code, status: error.status };
  if (details && 'current' in details) out.current = details.current;
  if (details && Array.isArray(details.problems))
    out.problems = details.problems.filter((p): p is string => typeof p === 'string');
  if (details && 'reason' in details) out.reason = details.reason;
  if (details && Array.isArray(details.reasons)) out.reasons = details.reasons;
  const holder = details?.holder as Record<string, unknown> | null | undefined;
  if (holder && typeof holder === 'object' && typeof holder.dossierId === 'string')
    out.holder = {
      dossierId: holder.dossierId,
      shop: typeof holder.shop === 'string' ? holder.shop : null,
      date: typeof holder.date === 'string' ? holder.date : null,
    };
  return out;
}

/**
 * The year-end checklist a stale save's refusal carries, read as every answer is (a newer box's extra question or note
 * is left out, not the whole checklist); null when it carries none this app can read.
 */
export function yearEndOfRefusal(refusal: FinanceRefusal | null): FinanceYearEnd | null {
  if (refusal?.code !== 'stale' || refusal.current === undefined) return null;
  const decoded = decodeForUi(FinanceYearEnd, refusal.current);
  return decoded.ok ? decoded.data : null;
}

/** Whether a change was refused because the object changed elsewhere first. */
export function isStaleRefusal(error: unknown): boolean {
  return financeRefusal(error)?.code === 'stale';
}

const KEY_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/**
 * A new key for one approval or reversal (`IdempotencyKey`: 16 to 64 of `[A-Za-z0-9_-]`): the app keeps it for every
 * try of that one attempt, so pressing twice or retrying after a lost answer posts once.
 */
export function newIdempotencyKey(random: (n: number) => Uint8Array = randomBytes): string {
  const bytes = random(24);
  let out = '';
  for (const b of bytes) out += KEY_CHARS[b % KEY_CHARS.length];
  return out;
}

/** One press id per *Book all* press (`BookAllPressId`: 8 to 64 of `[A-Za-z0-9_-]`), kept on every approval of it. */
export function newBookAllPressId(random: (n: number) => Uint8Array = randomBytes): string {
  return `press_${newIdempotencyKey(random)}`;
}

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

/**
 * One key per attempt: the same key while the same thing is tried again (the same proposal at the same version), a new
 * one once it went through or once what is tried changed.
 */
export function attemptKeys(random?: (n: number) => Uint8Array) {
  let held: { what: string; key: string } | null = null;
  return {
    for(what: string): string {
      if (held?.what !== what) held = { what, key: newIdempotencyKey(random) };
      return held.key;
    },
    done(): void {
      held = null;
    },
  };
}
