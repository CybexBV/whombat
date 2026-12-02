/**
 * A mailbox's test run in fixture mode (Whombat finance.md, session minor 35): one run that has read the newest mail of
 * the folders asked, with one document of each kind the dialog shows, so the visual suite sees every group.
 *
 * i18n-ignore-file: the fixture world's own made-up mail, like packages/fixtures.
 */
import type { FinanceMailTrial, FinanceMailTrialItem } from '@whombat/core';
import { HOLD, TRADE } from './financeFixtureWorld';

const DAY = 24 * 3_600_000;

/** A run over `folders` (the ids asked), as the box answers it once done. */
export function fixtureMailTrial(id: string, now: number): FinanceMailTrial {
  const at = (daysAgo: number) => new Date(now - daysAgo * DAY).toISOString();
  const date = (daysAgo: number) => at(daysAgo).slice(0, 10);
  const item = (
    o: Partial<FinanceMailTrialItem> & Pick<FinanceMailTrialItem, 'outcome'>,
  ): FinanceMailTrialItem => ({
    reason: null,
    receivedAt: at(1),
    sender: 'billing@example.com',
    subject: 'Your invoice',
    fileName: 'invoice.pdf',
    kind: 'purchase_invoice',
    party: null,
    invoiceNumber: null,
    issueDate: null,
    total: null,
    currency: 'EUR',
    administrationIds: [],
    ...o,
  });
  const items: FinanceMailTrialItem[] = [
    item({
      outcome: 'in',
      party: 'Hostwerk B.V.',
      invoiceNumber: 'HW-2026-1142',
      issueDate: date(4),
      receivedAt: at(4),
      fileName: 'invoice-1142.pdf',
      total: 2420,
      administrationIds: [HOLD],
    }),
    item({
      outcome: 'in',
      party: 'De Drukkerij',
      invoiceNumber: '2026-0871',
      issueDate: date(11),
      receivedAt: at(11),
      fileName: 'factuur_0871.pdf',
      total: 31865,
      administrationIds: [TRADE],
    }),
    item({
      outcome: 'in',
      party: 'Fietsplan Lease',
      invoiceNumber: 'FL-77310',
      issueDate: date(17),
      receivedAt: at(17),
      fileName: 'FL-77310.xml',
      total: 5900,
      administrationIds: [HOLD],
    }),
    item({
      outcome: 'in',
      reason: 'unreadable',
      sender: 'scanner@example.com',
      receivedAt: at(19),
      fileName: 'scan_0040.pdf',
      kind: null,
    }),
    item({
      outcome: 'ask',
      reason: 'no_evidence',
      party: 'Stroomhuis Energie',
      invoiceNumber: 'SE-55120',
      issueDate: date(8),
      receivedAt: at(8),
      fileName: 'nota.pdf',
      total: 8640,
      administrationIds: [HOLD, TRADE],
    }),
    item({
      outcome: 'left_alone',
      reason: 'not_invoice',
      party: null,
      sender: 'billing@example.com',
      receivedAt: at(4),
      fileName: 'terms-2026.pdf',
      kind: 'other',
    }),
    item({
      outcome: 'left_alone',
      reason: 'no_text',
      sender: 'events@example.com',
      receivedAt: at(13),
      fileName: 'ticket-0412.pdf',
      kind: null,
    }),
    item({
      outcome: 'left_alone',
      reason: 'private',
      party: 'Sportschool Oost',
      invoiceNumber: '55120',
      issueDate: date(28),
      receivedAt: at(28),
      fileName: 'factuur-55120.pdf',
      total: 3995,
    }),
    item({
      outcome: 'known',
      reason: 'same_file',
      party: 'Hostwerk B.V.',
      invoiceNumber: 'HW-2026-1098',
      issueDate: date(29),
      receivedAt: at(29),
      fileName: 'invoice-1098.pdf',
      total: 2420,
    }),
  ];
  return {
    id: id as FinanceMailTrial['id'],
    status: 'done',
    problem: null,
    mails: 100,
    read: 100,
    withoutDocuments: 91,
    oldest: at(30),
    newest: at(0),
    counts: { in: 4, ask: 1, leftAlone: 3, known: 1, notTaken: 0 },
    items,
    more: 0,
  };
}
