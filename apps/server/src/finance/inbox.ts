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
} from '@whombat/core';
import { FINANCE_MINOR, FINANCE_TODO_MINOR } from '@whombat/protocol/session';
import { and, count, eq, min } from 'drizzle-orm';
import { financeAdministrations, financeQuestions } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { registerAnswerOnly, registerNeedsYouSource, type SourceCtx, sourceLocale } from '../home/registry';
import { type ServerMessageKey, tpServer, tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import type { Services } from '../services';
import { financeEnabled } from './module';

/** The Inbox ref kind of Finance's items (`finance`, id `<administration id | staging>:<reason>`). */
export const FINANCE_REF_KIND = 'finance';

/** What an item opens: To do with one business (or staging) and one reason. */
export function financeTodoHref(adminId: string | null, reason: QuestionReason): string {
  return `/finance/todo?admin=${adminId ?? 'staging'}&reason=${reason}`;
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

/** Finance's items for the person reading the Inbox: the owner's, while Finance is on. */
export async function financeNeedsYou(ctx: SourceCtx): Promise<NeedsYouItem[]> {
  const owner = await thePerson(ctx.db, ctx.burrowId);
  if (!owner || owner.id !== ctx.personId) return [];
  if (!(await financeEnabled(ctx.db, ctx.burrowId))) return [];
  const groups = await questionGroups(ctx.db, ctx.burrowId);
  if (groups.length === 0) return [];
  const locale = await sourceLocale(ctx);
  return groups.map((g) => financeInboxItem(g, locale));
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

/** An item as an app from before To do reads it: *Open* goes to its Questions page, with the same business and reason. */
function forQuestionsPage(item: NeedsYouItem): NeedsYouItem {
  if (item.ref.kind !== FINANCE_REF_KIND) return item;
  const back = (href: string | undefined) =>
    href?.startsWith(TODO_PATH) ? `${QUESTIONS_PATH}${href.slice(TODO_PATH.length)}` : href;
  return {
    ...item,
    ...(item.href ? { href: back(item.href) } : {}),
    actions: item.actions.map((a) => (a.href ? { ...a, href: back(a.href) as string } : a)),
  };
}

/**
 * `home.overview` as an app at `minor` reads it: Finance's items adapted for an app from before Finance (no *Open*) or
 * from before To do (*Open* to the Questions page).
 */
export async function financeAnswerFor(
  services: Services,
  op: string,
  body: unknown,
  minor: number | undefined,
): Promise<unknown> {
  if (op !== 'home.overview' || readsTodo(minor) || !body || typeof body !== 'object') return body;
  const overview = body as HomeOverview;
  const has = (list: unknown) =>
    Array.isArray(list) && (list as NeedsYouItem[]).some((i) => i.ref?.kind === FINANCE_REF_KIND);
  if (!has(overview.needsYou) && !has(overview.needsYouList)) return body;
  const adapt = readsFinance(minor)
    ? forQuestionsPage
    : (
        (words) => (i: NeedsYouItem) =>
          forOlderApp(i, words)
      )(tServer(await burrowLocale(services), 'finance.inbox.olderApp'));
  return {
    ...overview,
    ...(Array.isArray(overview.needsYou) ? { needsYou: overview.needsYou.map(adapt) } : {}),
    ...(Array.isArray(overview.needsYouList) ? { needsYouList: overview.needsYouList.map(adapt) } : {}),
  };
}
