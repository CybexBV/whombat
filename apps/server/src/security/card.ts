/**
 * A security message as a card that stays true (docs/decisions/security-watch.md SEC-25): made from the findings when
 * they are told, and resolved on every read from the findings and the plan as they are then, so an update shows while it
 * runs and a finding that went shows as fixed. The stored card keeps what was known when it was told: the words, and the
 * facts of a finding whose row is gone.
 */
import {
  LOOK_SUMMARY_MAX,
  LOOK_TITLE_MAX,
  SECURITY_CARD_ITEMS_MAX,
  SECURITY_CARD_LINKS_MAX,
  SECURITY_WHY_MAX,
  type SecurityCard,
  type SecurityCardItem,
  type SecurityCounts,
  type StoredSecurityCard,
  topics,
} from '@whombat/core';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { lookResearches, messages, type SecurityFindingRow, securityFindings } from '../db/schema/index';
import { tServer } from '../i18n/catalog';
import { lookPlanViewOf } from '../looks/research';
import { loadMessageRow, loadMessages, type MessageRow } from '../read/messages';
import { advisoryLinks, fixWords, importanceOf, plainSentence } from './advice';
import { ADVISORIES_KEEP } from './findings';
import { hrefOf } from './inventory';
import { advisorySeverity } from './match';

/** How many problems a finding has, by how bad they are. */
export function countsOf(f: Pick<SecurityFindingRow, 'advisories'>): SecurityCounts {
  const counts = { critical: 0, high: 0, medium: 0, low: 0, unknown: 0, exploited: 0 };
  // “Waiting updates” has a stand-in instead of advisories: nobody said how many problems it is.
  const real = f.advisories.filter((a) => a.id !== 'updates');
  for (const a of real) {
    counts[advisorySeverity(a)]++;
    if (a.exploited) counts.exploited++;
  }
  return { ...counts, more: real.length >= ADVISORIES_KEEP };
}

const places = (f: Pick<SecurityFindingRow, 'targets'>): SecurityCardItem['places'] =>
  f.targets.slice(0, 40).map((t) => {
    const href = hrefOf(t.thing);
    return {
      name: t.name.slice(0, 160),
      ...(href ? { href } : {}),
      ...(t.installed ? { installed: t.installed.slice(0, 120) } : {}),
      canUpdate: t.canUpdate === true,
    };
  });

/** A finding as the card tells it now. */
export function cardItemOf(f: SecurityFindingRow, locale: string): SecurityCardItem {
  return {
    findingId: f.id,
    name: plainSentence(f.name, 120) || f.name.slice(0, 120),
    state: f.goneAt ? 'fixed' : f.ignoredAt ? 'ignored' : 'open',
    importance: importanceOf(f),
    severity: f.severity,
    why: plainSentence(f.why ?? '', SECURITY_WHY_MAX) || null,
    places: places(f),
    fixed: f.fixed?.slice(0, 120) || null,
    fix: fixWords(f, locale) || null,
    counts: countsOf(f),
    advisories: advisoryLinks(f).slice(0, SECURITY_CARD_LINKS_MAX),
  };
}

/** The card of a message about these findings, the urgent ones first. */
export function securityCardOf(
  rows: readonly SecurityFindingRow[],
  words: { title: string; summary: string | null },
  locale: string,
): StoredSecurityCard {
  const items = rows.slice(0, SECURITY_CARD_ITEMS_MAX).map((f) => cardItemOf(f, locale));
  const names = [...new Set(items.map((i) => i.name))].slice(0, 3);
  const where = [...new Set(items.flatMap((i) => i.places.map((p) => p.name)))].slice(0, 2);
  return {
    kind: 'security',
    title: words.title.slice(0, LOOK_TITLE_MAX),
    summary: words.summary?.slice(0, LOOK_SUMMARY_MAX) || null,
    items,
    ask: tServer(locale, 'security.ask.how', {
      what: new Intl.ListFormat(locale).format(names),
      where: new Intl.ListFormat(locale).format(where),
    }).slice(0, 300),
  };
}

/** The security cards among these messages as they are now, by message id. */
export async function securityCards(
  db: Db | Tx,
  rows: readonly Pick<MessageRow, 'id' | 'card'>[],
): Promise<Map<string, SecurityCard>> {
  const stored = rows.flatMap((r) => (r.card?.kind === 'security' ? [{ id: r.id, card: r.card }] : []));
  if (!stored.length) return new Map();
  const ids = [...new Set(stored.flatMap((s) => s.card.items.map((i) => i.findingId)))];
  const [found, plans] = await Promise.all([
    db.select().from(securityFindings).where(inArray(securityFindings.id, ids)),
    db
      .select()
      .from(lookResearches)
      .where(
        inArray(
          lookResearches.planMessageId,
          stored.map((s) => s.id),
        ),
      )
      .orderBy(desc(lookResearches.startedAt)),
  ]);
  // The one still in force, else the last there was.
  plans.sort((a, b) => Number(a.goneAt !== null) - Number(b.goneAt !== null));
  const byId = new Map(found.map((f) => [f.id, f]));
  return new Map(
    stored.map(({ id, card }) => {
      const plan = plans.find((p) => p.planMessageId === id);
      return [
        id,
        {
          ...card,
          items: card.items.map((item): SecurityCardItem => {
            const f = byId.get(item.findingId);
            // Its row is kept for months after it went, so one that isn't there any more was fixed long ago.
            if (!f || f.goneAt) return { ...item, state: 'fixed', places: item.places.map(cannot) };
            return {
              ...item,
              state: f.ignoredAt ? 'ignored' : 'open',
              importance: importanceOf(f),
              severity: f.severity,
              places: places(f),
              fixed: f.fixed?.slice(0, 120) || null,
              counts: countsOf(f),
              advisories: advisoryLinks(f).slice(0, SECURITY_CARD_LINKS_MAX),
            };
          }),
          plan: plan ? lookPlanViewOf(plan) : null,
        },
      ];
    }),
  );
}

const cannot = (p: SecurityCardItem['places'][number]) => ({ ...p, canUpdate: false });

/** Sends the cards these findings are on again: they resolve on read, so the frame carries them as they are now. */
export async function republishSecurityCards(
  ctx: ApplyContext,
  rows: readonly Pick<SecurityFindingRow, 'threadRootId'>[],
): Promise<void> {
  for (const id of new Set(rows.flatMap((r) => (r.threadRootId ? [r.threadRootId] : [])))) {
    const message = await loadMessageRow(ctx.tx, id);
    if (message?.card?.kind !== 'security') continue;
    const [loaded] = await loadMessages(ctx.tx, [message], null);
    if (loaded)
      ctx.publish(topics.conversation(message.conversationId), { type: 'message.updated', message: loaded });
  }
}

/**
 * Gives the messages about findings that are still there their card: those told before there was one (SEC-28). The words
 * stay as they were sent.
 */
export async function dressToldMessages(
  ctx: ApplyContext,
  live: readonly SecurityFindingRow[],
  locale: string,
): Promise<void> {
  const told = live.filter((f) => f.threadRootId);
  const roots = [...new Set(told.map((f) => f.threadRootId as string))];
  if (!roots.length) return;
  const bare = await ctx.tx
    .select({ id: messages.id, card: messages.card })
    .from(messages)
    .where(
      and(
        inArray(messages.id, roots),
        eq(messages.burrowId, ctx.burrow.id),
        eq(messages.authorId, ctx.actor.id),
        isNull(messages.deletedAt),
      ),
    );
  for (const m of bare) {
    if (m.card && m.card.kind !== 'look_plan') continue;
    const rows = told
      .filter((f) => f.threadRootId === m.id)
      .sort((a, b) => Number(b.urgent) - Number(a.urgent) || Number(b.exploited) - Number(a.exploited));
    const [plan] = await ctx.tx
      .select({ title: lookResearches.title, summary: lookResearches.summary })
      .from(lookResearches)
      .where(eq(lookResearches.planMessageId, m.id))
      .orderBy(desc(lookResearches.startedAt))
      .limit(1);
    const [first] = rows;
    if (!first) continue;
    const title =
      plan?.title ||
      (rows.length === 1
        ? tServer(locale, 'security.plain.title', { name: first.name })
        : tServer(locale, 'security.plain.titleMany', { count: rows.length }));
    await ctx.tx
      .update(messages)
      .set({
        card: securityCardOf(
          rows,
          { title: plainSentence(title, LOOK_TITLE_MAX), summary: plan?.summary ?? null },
          locale,
        ),
      })
      .where(eq(messages.id, m.id));
    await republishSecurityCards(ctx, rows.slice(0, 1));
  }
}
