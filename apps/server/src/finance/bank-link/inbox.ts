/**
 * The bank link in the owner's Inbox (docs/architecture/finance.md, “The bank link”): one item per business whose bank
 * accounts the link covers, while the link needs the owner: it can't read, the bank's consent ended or ends within 15
 * days, or an account has been behind for over a day. The most pressing reason speaks. Fixed words: why, how many, and
 * the business's own short name; never an account number or an amount. *Open* goes to To do, which says what to do.
 */
import type { FinanceBankLink, NeedsYouItem } from '@whombat/core';
import { type ServerMessageKey, tpServer, tServer } from '../../i18n/catalog';
import { BEHIND_SAYS_AFTER_MS, linkNeeds } from './views';

/** Suffix of a bank link item's ref id (`<adminId>:bank_link`). */
export const BANK_LINK_SUFFIX = ':bank_link';

export type BankLinkReason = 'problem' | 'ended' | 'behind' | 'ending';

export interface BankLinkGroup {
  adminId: string;
  business: string;
  reason: BankLinkReason;
  /** Accounts behind, for `behind`; 1 otherwise. */
  count: number;
  since: Date;
}

/** What a bank link item opens: To do with that business's bank items, where the link's row says what to do. */
export function financeBankLinkHref(adminId: string): string {
  return `/finance/todo?admin=${adminId}&only=bank`;
}

const ORDER: BankLinkReason[] = ['problem', 'ended', 'behind', 'ending'];

/** Per business, the most pressing reason its bank link needs the owner (pure). */
export function bankLinkGroups(
  views: readonly FinanceBankLink[],
  names: ReadonlyMap<string, string>,
  now: Date,
): BankLinkGroup[] {
  const best = new Map<string, BankLinkGroup>();
  const offer = (g: BankLinkGroup) => {
    const was = best.get(g.adminId);
    if (!was || ORDER.indexOf(g.reason) < ORDER.indexOf(was.reason)) best.set(g.adminId, g);
    else if (was.reason === g.reason && g.reason === 'behind')
      best.set(g.adminId, {
        ...was,
        count: was.count + g.count,
        since: g.since < was.since ? g.since : was.since,
      });
  };
  const needs = new Map(linkNeeds(views, now).map((n) => [n.linkId, n]));
  for (const link of views) {
    const need = needs.get(link.id);
    if (!need) continue;
    for (const adminId of need.administrationIds) {
      const business = names.get(adminId) ?? '';
      const own = link.accounts.filter((a) => a.administrationId === adminId);
      const at = (d: string | null | undefined) => (d ? new Date(d) : now);
      if (need.problem) offer({ adminId, business, reason: 'problem', count: 1, since: at(link.lastReadAt) });
      const ended = own.filter((a) => a.consent === 'ended');
      const ending = own.filter((a) => a.consent === 'ending');
      if (ended.length > 0)
        offer({ adminId, business, reason: 'ended', count: 1, since: at(ended[0]?.consentEndsAt) });
      const behind = own.filter(
        (a) =>
          a.status === 'behind' &&
          a.behind !== 'consent' &&
          a.behindSince !== null &&
          now.getTime() - Date.parse(a.behindSince) > BEHIND_SAYS_AFTER_MS,
      );
      if (behind.length > 0)
        offer({
          adminId,
          business,
          reason: 'behind',
          count: behind.length,
          since: new Date(Math.min(...behind.map((a) => Date.parse(a.behindSince as string)))),
        });
      if (ending.length > 0) {
        const ends = Math.min(...ending.map((a) => Date.parse(a.consentEndsAt ?? '') || now.getTime()));
        offer({
          adminId,
          business,
          reason: 'ending',
          count: 1,
          since: new Date(Math.min(ends - 15 * 86_400_000, now.getTime())),
        });
      }
    }
  }
  return [...best.values()].sort(
    (a, b) => a.since.getTime() - b.since.getTime() || a.adminId.localeCompare(b.adminId),
  );
}

/** The item for one business (pure). */
export function financeBankLinkInboxItem(group: BankLinkGroup, locale?: string | null): NeedsYouItem {
  const href = financeBankLinkHref(group.adminId);
  const key = `finance.inbox.bank_link_${group.reason}` as ServerMessageKey;
  return {
    id: `finance:${group.adminId}${BANK_LINK_SUFFIX}`,
    ref: { kind: 'finance', id: `${group.adminId}${BANK_LINK_SUFFIX}` },
    kind: 'alert',
    severity: group.reason === 'ending' ? 'info' : 'warn',
    nature: 'you',
    title: group.reason === 'behind' ? tpServer(locale, key, group.count) : tServer(locale, key),
    body: tServer(locale, 'finance.inbox.forBusiness', { business: group.business }),
    at: group.since.toISOString(),
    actions: [
      { id: 'open', label: tServer(locale, 'finance.inbox.open'), style: 'primary', kind: 'open', href },
    ],
    href,
  };
}
