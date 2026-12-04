/**
 * The bank link in the owner's Inbox (docs/architecture/finance.md, “The bank link”): one item per business whose bank
 * accounts the link covers, while the link needs the owner: it can't read, the bank's consent ended or ends within 15
 * days, or an account has been behind for over a day. The most pressing reason speaks. Fixed words: why, how many, and
 * the business's own short name; never an account number or an amount. *Open* goes to To do, which says what to do.
 */
import type { FinanceBankLink, NeedsYouItem } from '@whombat/core';
import { type ServerMessageKey, tpServer, tServer } from '../../i18n/catalog';
import { CONSENT_ENDING_DAYS } from './schedule';
import { behindTooLong, endedOn, linkNeeds } from './views';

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
  // Never later than now: an item's time says since when it needs the owner.
  const at = (...ds: (string | null | undefined)[]) => {
    const d = ds.find((x): x is string => typeof x === 'string');
    return d && Date.parse(d) < now.getTime() ? new Date(d) : now;
  };
  for (const link of views) {
    for (const need of linkNeeds([link], now)) {
      for (const adminId of need.administrationIds) {
        const business = names.get(adminId) ?? '';
        const own = link.accounts.filter((a) => a.administrationId === adminId);
        if (need.problem)
          offer({
            adminId,
            business,
            reason: 'problem',
            count: 1,
            since: at(link.problemSince, link.lastReadAt),
          });
        const ended = own.filter((a) => a.consent === 'ended');
        const ending = own.filter((a) => a.consent === 'ending');
        // Since the first of them ended.
        const endedFirst = ended
          .map((a) => endedOn(a, now))
          .filter((d): d is string => d !== null)
          .sort()[0];
        if (ended.length > 0)
          offer({
            adminId,
            business,
            reason: 'ended',
            count: 1,
            since: at(endedFirst, ended[0]?.behindSince, link.lastReadAt),
          });
        const behind = behindTooLong(own, now);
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
            since: new Date(Math.min(ends - CONSENT_ENDING_DAYS * 86_400_000, now.getTime())),
          });
        }
      }
    }
  }
  return [...best.values()].sort(
    (a, b) =>
      a.since.getTime() - b.since.getTime() || (a.adminId < b.adminId ? -1 : a.adminId > b.adminId ? 1 : 0),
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
