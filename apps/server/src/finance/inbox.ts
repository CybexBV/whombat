/**
 * Finance in the owner's Inbox (docs/decisions/finance.md): one item per administration (or staging) and reason with
 * open questions, so a backfill of hundreds of invoices gives a few rows. Fixed words: how many and why, and the
 * business's own short name; never an amount, a supplier or a number. One way forward, *Open*, to To do with that
 * business and reason. The item leaves when its questions are answered: Finance never snoozes or drops it, and
 * the server refuses *Ignore* on it. Only the owner sees it, and only while Finance is on.
 *
 * An app from before Finance (below `FINANCE_MINOR`) has no page to open: it gets the item without *Open*, saying to
 * update the app or use a browser. An app from before To do (below `FINANCE_TODO_MINOR`) opens its Questions page.
 */
import {
  type HomeOverview,
  type NeedsYouItem,
  type QuestionReason,
  QuestionReason as Reasons,
  topics,
} from '@whombat/core';
import { FINANCE_ANSWERS_MINOR, FINANCE_MINOR, FINANCE_TODO_MINOR } from '@whombat/protocol/session';
import { and, count, eq, gte, inArray, min, sql } from 'drizzle-orm';
import {
  burrows,
  financeAdministrations,
  financeBankLines,
  financeMilestones,
  financePeriods,
  financeQuestions,
} from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { registerAnswerOnly, registerNeedsYouSource, type SourceCtx, sourceLocale } from '../home/registry';
import { type ServerMessageKey, tpServer, tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import type { Services } from '../services';
import { BANK_LINK_SUFFIX, bankLinkGroups, financeBankLinkInboxItem } from './bank-link/inbox';
import { bankLinkViews, readsBankLink } from './bank-link/views';
import { financeEnabled } from './module';

/** The Inbox ref kind of Finance's items (`finance`, id `<administration id | staging>:<reason>` or `<adminId>:waiting_lines`). */
export const FINANCE_REF_KIND = 'finance';
/** Suffix of the 14-day waiting bank-line reminder's ref id (`<adminId>:waiting_lines`). */
export const WAITING_LINES_SUFFIX = ':waiting_lines';
/** Days a bank line must wait (from `greatest(coalesce(waitingSince, createdAt), c1At)`) before joining the reminder. */
export const WAITING_REMINDER_DAYS = 14;
const WAITING_REMINDER_MS = WAITING_REMINDER_DAYS * 86_400_000;

/** What a question item opens: To do with one business (or staging) and one reason. */
export function financeTodoHref(adminId: string | null, reason: QuestionReason): string {
  return `/finance/todo?admin=${adminId ?? 'staging'}&reason=${reason}`;
}

/** What a waiting-lines reminder opens: To do filtered to that business's bank-line items. */
export function financeWaitingHref(adminId: string): string {
  return `/finance/todo?admin=${adminId}&only=bank`;
}

/** What a waiting-lines reminder opens on apps from minor 30 below minor 40: the Bank tab for that business. */
export function financeBankHref(adminId: string): string {
  return `/finance/bank?admin=${adminId}`;
}

/** The same page on an app from before To do, which has the Questions page instead. */
const TODO_PATH = '/finance/todo?';
const QUESTIONS_PATH = '/finance/questions?';

/** Open questions of one administration (or staging) and reason. */
export interface QuestionGroup {
  adminId: string | null;
  /** The administration's short name, as the owner set it. */
  business: string | null;
  reason: QuestionReason;
  count: number;
  /** When the oldest of them was asked. */
  since: Date;
}

/** The item for one group (pure). */
export function financeInboxItem(group: QuestionGroup, locale?: string | null): NeedsYouItem {
  const key = group.adminId ?? 'staging';
  const href = financeTodoHref(group.adminId, group.reason);
  const body = group.adminId
    ? tServer(locale, 'finance.inbox.forBusiness', { business: group.business ?? '' })
    : tServer(
        locale,
        group.reason === 'choose_administration' ? 'finance.inbox.whichBusiness' : 'finance.inbox.noBusiness',
      );
  return {
    id: `finance:${key}:${group.reason}`,
    ref: { kind: FINANCE_REF_KIND, id: `${key}:${group.reason}` },
    kind: 'alert',
    severity: 'info',
    nature: 'you',
    title: tpServer(locale, `finance.inbox.${group.reason}` as ServerMessageKey, group.count),
    body,
    at: group.since.toISOString(),
    actions: [
      { id: 'open', label: tServer(locale, 'finance.inbox.open'), style: 'primary', kind: 'open', href },
    ],
    href,
  };
}

/** The open questions grouped by administration and reason: staging first, then the oldest first. */
export async function questionGroups(db: SourceCtx['db'], burrowId: string): Promise<QuestionGroup[]> {
  const [rows, admins] = await Promise.all([
    db
      .select({
        adminId: financeQuestions.adminId,
        reason: financeQuestions.reason,
        n: count(),
        since: min(financeQuestions.createdAt),
      })
      .from(financeQuestions)
      .where(and(eq(financeQuestions.burrowId, burrowId), eq(financeQuestions.status, 'open')))
      .groupBy(financeQuestions.adminId, financeQuestions.reason),
    db
      .select({ id: financeAdministrations.id, name: financeAdministrations.name })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.burrowId, burrowId)),
  ]);
  const names = new Map(admins.map((a) => [a.id, a.name]));
  return rows
    .filter((r): r is typeof r & { reason: QuestionReason } => Reasons.safeParse(r.reason).success)
    .map((r) => ({
      adminId: r.adminId,
      business: r.adminId ? (names.get(r.adminId) ?? null) : null,
      reason: r.reason,
      count: Number(r.n),
      since: r.since ? new Date(r.since) : new Date(0),
    }))
    .sort(
      (a, b) =>
        Number(a.adminId !== null) - Number(b.adminId !== null) || a.since.getTime() - b.since.getTime(),
    );
}

/** Waiting bank lines of one administration that have waited over 14 days (count only; never amounts). */
export interface WaitingLineGroup {
  adminId: string;
  business: string;
  count: number;
  /** Oldest effective waiting timestamp among the counted lines. */
  since: Date;
}

/** The Inbox item for one business's waiting bank lines (pure). */
export function financeWaitingInboxItem(group: WaitingLineGroup, locale?: string | null): NeedsYouItem {
  const href = financeWaitingHref(group.adminId);
  return {
    id: `finance:${group.adminId}:waiting_lines`,
    ref: { kind: FINANCE_REF_KIND, id: `${group.adminId}:waiting_lines` },
    kind: 'alert',
    severity: 'info',
    nature: 'you',
    title: tpServer(locale, 'finance.inbox.waiting_lines', group.count),
    body: tServer(locale, 'finance.inbox.forBusiness', { business: group.business }),
    at: group.since.toISOString(),
    actions: [
      { id: 'open', label: tServer(locale, 'finance.inbox.open'), style: 'primary', kind: 'open', href },
    ],
    href,
  };
}

/**
 * Counts, per business, bank lines in open months on or after `startDate` (any currency) that still wait (`new` or
 * `proposed`), have no open `paid_by_other` question, and whose effective wait
 * `greatest(coalesce(waiting_since, created_at), c1_at)` is strictly older than 14 days before `now`.
 */
export async function waitingLineGroups(
  db: SourceCtx['db'],
  burrowId: string,
  now: Date,
): Promise<WaitingLineGroup[]> {
  const [milestone] = await db
    .select({ at: financeMilestones.at })
    .from(financeMilestones)
    .where(eq(financeMilestones.key, 'c1_answers'))
    .limit(1);
  const c1At = milestone?.at ?? now;
  const cutoff = new Date(now.getTime() - WAITING_REMINDER_MS);
  if (c1At >= cutoff) return [];

  const rows = await db
    .select({
      adminId: financeBankLines.adminId,
      business: financeAdministrations.name,
      n: count(),
      since: sql<Date>`min(greatest(coalesce(${financeBankLines.waitingSince}, ${financeBankLines.createdAt}), ${c1At.toISOString()}::timestamptz))`,
    })
    .from(financeBankLines)
    .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeBankLines.adminId))
    .where(
      and(
        eq(financeBankLines.burrowId, burrowId),
        inArray(financeBankLines.status, ['new', 'proposed']),
        gte(financeBankLines.bookingDate, financeAdministrations.startDate),
        sql`greatest(coalesce(${financeBankLines.waitingSince}, ${financeBankLines.createdAt}), ${c1At.toISOString()}::timestamptz) < ${cutoff.toISOString()}::timestamptz`,
        sql`not exists (
          select 1 from ${financePeriods} fp
          where fp.admin_id = ${financeBankLines.adminId}
            and fp.status = 'closed'
            and ${financeBankLines.bookingDate} between fp.starts_on and fp.ends_on
        )`,
        sql`not exists (
          select 1 from ${financeQuestions} fq
          where fq.bank_line_id = ${financeBankLines.id}
            and fq.status = 'open'
            and fq.reason = 'paid_by_other'
        )`,
      ),
    )
    .groupBy(financeBankLines.adminId, financeAdministrations.name);

  return rows
    .map((r) => ({
      adminId: r.adminId,
      business: r.business,
      count: Number(r.n),
      since: r.since ? new Date(r.since) : c1At,
    }))
    .filter((r) => r.count > 0)
    .sort((a, b) => a.since.getTime() - b.since.getTime() || a.adminId.localeCompare(b.adminId));
}

/** Finance's items for the person reading the Inbox: the owner's, while Finance is on. */
export async function financeNeedsYou(ctx: SourceCtx): Promise<NeedsYouItem[]> {
  const owner = await thePerson(ctx.db, ctx.burrowId);
  if (!owner || owner.id !== ctx.personId) return [];
  if (!(await financeEnabled(ctx.db, ctx.burrowId))) return [];
  const [groups, waiting, links] = await Promise.all([
    questionGroups(ctx.db, ctx.burrowId),
    waitingLineGroups(ctx.db, ctx.burrowId, ctx.now),
    bankLinkInboxGroups(ctx.db, ctx.burrowId, ctx.now),
  ]);
  if (groups.length === 0 && waiting.length === 0 && links.length === 0) return [];
  const locale = await sourceLocale(ctx);
  return [
    ...groups.map((g) => financeInboxItem(g, locale)),
    ...waiting.map((w) => financeWaitingInboxItem(w, locale)),
    ...links.map((l) => financeBankLinkInboxItem(l, locale)),
  ];
}

/** The bank link's items, per business: only when the box has a link. */
async function bankLinkInboxGroups(db: SourceCtx['db'], burrowId: string, now: Date) {
  const views = await bankLinkViews(db, burrowId, now);
  if (views.length === 0) return [];
  const admins = await db
    .select({ id: financeAdministrations.id, name: financeAdministrations.name })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.burrowId, burrowId));
  return bankLinkGroups(views, new Map(admins.map((a) => [a.id, a.name])), now);
}

/**
 * Hourly round: checks every burrow with Finance enabled and notifies its owner's Inbox when a business's waiting-lines
 * count changed (for instance when lines cross the 14-day threshold without any command running), and the Inbox and
 * Finance when what the bank link needs of the owner changed (an account behind for a day, a consent that ends, a
 * provider that hasn't answered for a day all come with time alone).
 */
export function createWaitingReminderRefresher(): (services: Services) => Promise<void> {
  const lastSignatureByBurrow = new Map<string, { waiting: string; links: string }>();
  return async (services: Services) => {
    const allBurrows = await services.db.select({ id: burrows.id }).from(burrows);
    const now = services.clock();
    for (const b of allBurrows) {
      if (!(await financeEnabled(services.db, b.id))) {
        lastSignatureByBurrow.delete(b.id);
        continue;
      }
      const [waiting, links] = await Promise.all([
        waitingLineGroups(services.db, b.id, now),
        bankLinkInboxGroups(services.db, b.id, now),
      ]);
      const sig = {
        waiting: waiting.map((w) => `${w.adminId}:${w.count}`).join(','),
        links: links.map((l) => `${l.adminId}:${l.reason}:${l.count}`).join(','),
      };
      const prev = lastSignatureByBurrow.get(b.id);
      lastSignatureByBurrow.set(b.id, sig);
      if (prev === undefined || (prev.waiting === sig.waiting && prev.links === sig.links)) continue;
      const owner = await thePerson(services.db, b.id);
      if (!owner) continue;
      const at = now.toISOString();
      services.bus.publish({
        topic: topics.me(owner.id),
        event: { type: 'home.changed', parts: ['needsYou'] },
        eventId: null,
        at,
        outboxId: null,
      });
      if (prev.links !== sig.links)
        services.bus.publish({
          topic: topics.me(owner.id),
          event: { type: 'finance.changed', administrationId: null, areas: ['bank'] },
          eventId: null,
          at,
          outboxId: null,
        });
    }
  };
}

/** Registers the source, and that its items leave only by being answered (idempotent). */
export function registerFinanceInboxSource(): void {
  registerNeedsYouSource('finance', financeNeedsYou);
  registerAnswerOnly(FINANCE_REF_KIND);
}

/** Whether a session at `minor` has Finance's pages; outside a session (`undefined`), it does. */
export const readsFinance = (minor: number | undefined) => minor === undefined || minor >= FINANCE_MINOR;

/** An item as an app without Finance's pages reads it: no *Open*, and words that say what to do instead. */
function forOlderApp(item: NeedsYouItem, words: string): NeedsYouItem {
  if (item.ref.kind !== FINANCE_REF_KIND) return item;
  const { href: _href, ...rest } = item;
  return { ...rest, body: words, actions: [] };
}

/** Whether a session at `minor` has the To do page; outside a session (`undefined`), it does. */
export const readsTodo = (minor: number | undefined) => minor === undefined || minor >= FINANCE_TODO_MINOR;

/** Whether a session at `minor` knows C1's `only=bank` To do filter; outside a session (`undefined`), it does. */
export const readsWaitingFilter = (minor: number | undefined) =>
  minor === undefined || minor >= FINANCE_ANSWERS_MINOR;

function isWaitingLinesItem(item: NeedsYouItem): boolean {
  return item.ref.kind === FINANCE_REF_KIND && item.ref.id.endsWith(WAITING_LINES_SUFFIX);
}

/** Rewrites a waiting-lines Inbox item's target to the Bank tab for apps at minor 30–39 (no `only=bank` filter). */
function forWaitingToBankTab(item: NeedsYouItem): NeedsYouItem {
  if (!isWaitingLinesItem(item)) return item;
  const adminId = item.ref.id.slice(0, -WAITING_LINES_SUFFIX.length);
  const href = financeBankHref(adminId);
  return {
    ...item,
    ...(item.href ? { href } : {}),
    actions: item.actions.map((a) => (a.href ? { ...a, href } : a)),
  };
}

/** An item as an app from before To do reads it: questions go to Questions, waiting lines to Bank tab. */
function forQuestionsPage(item: NeedsYouItem): NeedsYouItem {
  if (item.ref.kind !== FINANCE_REF_KIND) return item;
  if (isWaitingLinesItem(item)) return forWaitingToBankTab(item);
  const back = (href: string | undefined) =>
    href?.startsWith(TODO_PATH) ? `${QUESTIONS_PATH}${href.slice(TODO_PATH.length)}` : href;
  return {
    ...item,
    ...(item.href ? { href: back(item.href) } : {}),
    actions: item.actions.map((a) => (a.href ? { ...a, href: back(a.href) as string } : a)),
  };
}

const isBankLinkItem = (item: NeedsYouItem) =>
  item.ref.kind === FINANCE_REF_KIND && item.ref.id.endsWith(BANK_LINK_SUFFIX);

/**
 * `home.overview` as an app at `minor` reads it:
 * - below minor 30 (`FINANCE_MINOR`): no *Open* button and older-app guidance on every Finance item;
 * - minor 30–32: question items open Questions (`/finance/questions?...`), waiting-lines items open Bank (`/finance/bank?admin=...`);
 * - minor 33–39: question items keep To do (`/finance/todo?...`), waiting-lines items open Bank (`/finance/bank?admin=...`);
 * - minor 40–52: unchanged (`only=bank` on waiting-lines items), but a bank link item, which such an app has nowhere to
 *   show, gets no *Open* and the older-app guidance;
 * - minor 53+: unchanged.
 */
export async function financeAnswerFor(
  services: Services,
  op: string,
  body: unknown,
  minor: number | undefined,
): Promise<unknown> {
  if (op !== 'home.overview' || readsBankLink(minor) || !body || typeof body !== 'object') return body;
  const overview = body as HomeOverview;
  const has = (list: unknown) =>
    Array.isArray(list) && (list as NeedsYouItem[]).some((i) => i.ref?.kind === FINANCE_REF_KIND);
  if (!has(overview.needsYou) && !has(overview.needsYouList)) return body;
  const words = tServer(await burrowLocale(services), 'finance.inbox.olderApp');
  const older = (i: NeedsYouItem) => forOlderApp(i, words);
  const byMinor = readsWaitingFilter(minor)
    ? (i: NeedsYouItem) => i
    : readsTodo(minor)
      ? forWaitingToBankTab
      : readsFinance(minor)
        ? forQuestionsPage
        : older;
  const adapt = (i: NeedsYouItem) => (isBankLinkItem(i) ? older(i) : byMinor(i));
  return {
    ...overview,
    ...(Array.isArray(overview.needsYou) ? { needsYou: overview.needsYou.map(adapt) } : {}),
    ...(Array.isArray(overview.needsYouList) ? { needsYouList: overview.needsYouList.map(adapt) } : {}),
  };
}
