/**
 * The owner's rule books payments as they arrive, both ways they come in: a statement the owner imports, and the bank
 * link's settled day (which goes through the same import path), against Ponto's recorded answers
 * (`test/fake-ponto.ts`, no network). A payment from before the rule stays the owner's, and so does one a receipt
 * waiting for its card payment may be: the receipt is paired first, and a group's answer leaves it to the receipt too.
 * Needs Postgres: the import and the link store statements and lines through the commit pipeline, and their hook runs
 * matching and the rules against those rows.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { financeBankLines, financeBankRules, financeProposals } from '../../db/schema/index';
import { IDS } from '../../seed/test-world';
import { bankLinkWorld, camt, line } from '../../test/bank-link';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import { receiptsWorld } from '../receipts/receipts-world';
import { listenForBankLines } from './bank-lines';

const t = useTestServer({ seed: true, app: true });
const w = bankLinkWorld(t);
const receipts = receiptsWorld(t);
const KPN = { name: 'Voorbeeld Telecom B.V.', iban: 'NL02ABNA0123456789' };
const PUMP = { name: 'Voorbeeld Tankstation', iban: 'NL39RABO0300065264' };

let stop: () => void = () => {};
beforeAll(async () => {
  await w.start();
  // The hook the import and the link hand their new lines to: matching, then the rules.
  stop = listenForBankLines();
});
afterAll(() => stop());

/** A payment to the party in a statement file. */
const paid = (amount: string, day: string, ref: string, party = KPN) => `
      <Ntry>
        <Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>${day}</Dt></BookgDt><ValDt><Dt>${day}</Dt></ValDt>
        <AcctSvcrRef>${ref}</AcctSvcrRef>
        <NtryDtls><TxDtls>
          <RltdPties>
            <Cdtr><Pty><Nm>${party.name}</Nm></Pty></Cdtr>
            <CdtrAcct><Id><IBAN>${party.iban}</IBAN></Id></CdtrAcct>
          </RltdPties>
          <RmtInf><Ustrd>Abonnement</Ustrd></RmtInf>
        </TxDtls></NtryDtls>
      </Ntry>`;

/** A receipt from the pump's till, under another name than the bank's, that the owner says the business card paid. */
async function cardReceipt(adminId: string, date: string, total: number): Promise<string> {
  receipts.w.owner ||= (await sessionFor(t.services, IDS.mara)).cookie;
  receipts.w.adminId = adminId;
  return receipts.book({ shop: 'Benzine Zuid', date, total, bought: 'office', paidWith: 'card' });
}

async function linesOn(bankAccountId: string, day: string) {
  const rows = await t.services.db
    .select({
      id: financeBankLines.id,
      status: financeBankLines.status,
      proposalId: financeBankLines.proposalId,
      bookingDate: financeBankLines.bookingDate,
    })
    .from(financeBankLines)
    .where(eq(financeBankLines.bankAccountId, bankAccountId));
  return rows.filter((r) => r.bookingDate === day);
}

/** The owner answers a payment as a cost without a receipt, and keeps the answer for new payments from the party. */
async function remember(bankLineId: string) {
  const answered = await w.call('POST', `/bank/lines/${bankLineId}/answer`, {
    answer: 'receipt_lost',
    accountCode: '4210',
    expectedDraft: null,
  });
  expect(answered.statusCode, answered.body).toBe(200);
  const rule = await w.call('POST', '/bank/rules', {
    bankLineId,
    answer: { answer: 'receipt_lost', accountCode: '4210' },
  });
  expect(rule.statusCode, rule.body).toBe(200);
}

async function madeByRule(proposalId: string | null) {
  if (!proposalId) return false;
  const [row] = await t.services.db
    .select({
      madeBy: financeProposals.madeBy,
      status: financeProposals.status,
      origin: financeProposals.origin,
    })
    .from(financeProposals)
    .where(eq(financeProposals.id, proposalId));
  return (
    row?.madeBy === 'rule' && row.status === 'posted' && row.origin?.kind === 'answer' && !!row.origin.rule
  );
}

describe('the owner’s rule on payments as they arrive', () => {
  it('books what a statement import brings in, and leaves what came before it', async () => {
    const s = await w.setup('Rule arrives');
    await w.importCamt(
      s.adminId,
      camt(
        s.iban,
        'Rule-1121',
        ['2026-11-21', '2026-11-21'],
        ['1000.00', '958.00'],
        paid('42.00', '2026-11-21', 'R-1'),
      ),
    );
    await t.services.background.settle();
    const [before] = await linesOn(s.bankAccountId, '2026-11-21');
    expect(before?.status).toBe('new');

    await remember(before?.id as string);

    // A statement the owner imports.
    await w.importCamt(
      s.adminId,
      camt(
        s.iban,
        'Rule-1122',
        ['2026-11-22', '2026-11-22'],
        ['958.00', '916.00'],
        paid('42.00', '2026-11-22', 'R-2'),
      ),
    );
    await t.services.background.settle();
    const [imported] = await linesOn(s.bankAccountId, '2026-11-22');
    expect(imported?.status).toBe('booked');
    expect(await madeByRule(imported?.proposalId ?? null)).toBe(true);

    const rules = (await w.call('GET', `/bank/rules?administrationId=${s.adminId}`)).json().rules;
    expect(rules).toMatchObject([{ uses: 1 }]);
  });

  it('books what the bank link brings in on a later day', async () => {
    const s = await w.setup('Rule links');
    const party = { counterpartName: KPN.name, counterpartReference: KPN.iban };
    s.ponto.book(s.account.id, line('tx-before', '2026-11-21', '-42.00', party));
    s.account.balance = '958.00';
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ problem: null, lines: 1 });
    await t.services.background.settle();
    const [before] = await linesOn(s.bankAccountId, '2026-11-21');
    expect(before?.status).toBe('new');
    await remember(before?.id as string);
    // The link's lines carry the days this test reads on, the rule the real clock: put the rule between the two reads,
    // or the later payment counts as from before the rule once the real time passes the second read.
    await t.services.db
      .update(financeBankRules)
      .set({ madeAt: new Date('2026-11-30T10:00:00.000Z') })
      .where(eq(financeBankRules.adminId, s.adminId));

    s.ponto.book(s.account.id, line('tx-after', '2026-12-01', '-42.00', party));
    s.account.balance = '916.00';
    // The link read happens after `remember()` stamped `madeAt` with the wall clock.
    const laterRead = new Date(Math.max(Date.parse('2026-12-08T09:00:00.000Z'), Date.now() + 60_000));
    s.account.synchronizedAt = new Date(laterRead.getTime() - 90 * 60_000).toISOString();
    expect(await w.read(s, laterRead.toISOString())).toMatchObject({ problem: null, lines: 1 });
    await t.services.background.settle();
    const [linked] = await linesOn(s.bankAccountId, '2026-12-01');
    expect(linked?.status).toBe('booked');
    expect(await madeByRule(linked?.proposalId ?? null)).toBe(true);
  });

  it('leaves a statement’s card payment a receipt waits for to that receipt', async () => {
    const s = await w.setup('Rule receipt');
    await w.importCamt(
      s.adminId,
      camt(
        s.iban,
        'Pump-1121',
        ['2026-11-21', '2026-11-21'],
        ['1000.00', '958.00'],
        paid('42.00', '2026-11-21', 'P-1', PUMP),
      ),
    );
    await t.services.background.settle();
    const [before] = await linesOn(s.bankAccountId, '2026-11-21');
    await remember(before?.id as string);
    const receipt = await cardReceipt(s.adminId, '2026-11-22', 4500);

    await w.importCamt(
      s.adminId,
      camt(
        s.iban,
        'Pump-1122',
        ['2026-11-22', '2026-11-22'],
        ['958.00', '913.00'],
        paid('45.00', '2026-11-22', 'P-2', PUMP),
      ),
    );
    await t.services.background.settle();
    const [card] = await linesOn(s.bankAccountId, '2026-11-22');
    expect(card?.status).toBe('new');
    expect((await receipts.askOf(receipt))?.paidBy).toMatchObject({ id: card?.id });
  });

  it('leaves a card payment a receipt waits for out of a group’s answer', async () => {
    const s = await w.setup('Group receipt');
    await w.importCamt(
      s.adminId,
      camt(
        s.iban,
        'Pump-G',
        ['2026-11-21', '2026-11-22'],
        ['1000.00', '913.00'],
        paid('42.00', '2026-11-21', 'G-1', PUMP) + paid('45.00', '2026-11-22', 'G-2', PUMP),
      ),
    );
    await t.services.background.settle();
    const [first] = await linesOn(s.bankAccountId, '2026-11-21');
    const [card] = await linesOn(s.bankAccountId, '2026-11-22');
    // While the group is open, the owner types the pump's receipt and says the business card paid it.
    const receipt = await cardReceipt(s.adminId, '2026-11-22', 4500);
    expect((await receipts.askOf(receipt))?.paidBy).toMatchObject({ id: card?.id });

    const body = { answer: 'receipt_lost', accountCode: '4210', expectedDraft: null };
    const bankLineIds = [first?.id, card?.id];
    // Opened on the receipt's payment: nothing is answered.
    const refused = await w.call('POST', `/bank/lines/${card?.id}/group-answer`, { body, bankLineIds });
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error.details).toMatchObject({ code: 'stale', reason: 'document_fits' });
    expect((await linesOn(s.bankAccountId, '2026-11-21'))[0]?.proposalId).toBeNull();
    // Opened on the other: that one is answered, the receipt's payment is named and left to the receipt.
    const answered = await w.call('POST', `/bank/lines/${first?.id}/group-answer`, { body, bankLineIds });
    expect(answered.statusCode, answered.body).toBe(200);
    expect(answered.json()).toMatchObject({
      done: 1,
      refused: [{ bankLineId: card?.id, code: 'not_ready', reason: 'document_fits' }],
    });
    const [left] = await linesOn(s.bankAccountId, '2026-11-22');
    expect(left).toMatchObject({ status: 'new', proposalId: null });
    expect((await receipts.askOf(receipt))?.paidBy).toMatchObject({ id: card?.id });
  });

  it('leaves the card payments a receipt waits for out of “the others the same way” and To do’s group', async () => {
    const s = await w.setup('Same receipt');
    await w.importCamt(
      s.adminId,
      camt(
        s.iban,
        'Pump-S',
        ['2026-11-21', '2026-11-24'],
        ['1000.00', '818.00'],
        paid('42.00', '2026-11-21', 'S-1', PUMP) +
          paid('45.00', '2026-11-22', 'S-2', PUMP) +
          paid('45.00', '2026-11-23', 'S-3', PUMP) +
          paid('50.00', '2026-11-24', 'S-4', PUMP),
      ),
    );
    await t.services.background.settle();
    const [first] = await linesOn(s.bankAccountId, '2026-11-21');
    const [card] = await linesOn(s.bankAccountId, '2026-11-22');
    const [twin] = await linesOn(s.bankAccountId, '2026-11-23');
    const [other] = await linesOn(s.bankAccountId, '2026-11-24');
    const answered = await w.call('POST', `/bank/lines/${first?.id}/answer`, {
      answer: 'receipt_lost',
      accountCode: '4210',
      expectedDraft: null,
    });
    expect(answered.statusCode, answered.body).toBe(200);
    const offer = answered.json().sameWay;
    expect(offer?.bankLineIds).toEqual([card?.id, twin?.id, other?.id]);
    const groupOf = async () =>
      ((await w.call('GET', `/todo?administrationId=${s.adminId}`)).json().paymentGroups ?? []).flatMap(
        (g: { lines: { id: string }[] }) => g.lines.map((l) => l.id),
      );
    expect(await groupOf()).toEqual([card?.id, twin?.id, other?.id]);

    // While the offer is open, the owner types the pump's receipt and says the business card paid it: either payment
    // of its amount may be the card's, so both are left to the receipt.
    const receipt = await cardReceipt(s.adminId, '2026-11-22', 4500);
    expect((await receipts.askOf(receipt))?.paidBy).toBeTruthy();
    expect(await groupOf()).toEqual([]);

    // The yes leaves them to the receipt, and offers only the other one next.
    const yes = await w.call('POST', `/bank/lines/${first?.id}/same-way`, {
      answer: offer.answer,
      bankLineIds: [card?.id, twin?.id],
    });
    expect(yes.statusCode, yes.body).toBe(200);
    expect(yes.json()).toMatchObject({ done: 0, refused: [], left: 1, next: { bankLineIds: [other?.id] } });
    for (const day of ['2026-11-22', '2026-11-23'])
      expect((await linesOn(s.bankAccountId, day))[0]).toMatchObject({ status: 'new', proposalId: null });
  });

  it('leaves a bank link’s card payment a receipt waits for to that receipt', async () => {
    const s = await w.setup('Rule receipt link');
    const party = { counterpartName: PUMP.name, counterpartReference: PUMP.iban };
    s.ponto.book(s.account.id, line('pump-before', '2026-11-21', '-42.00', party));
    s.account.balance = '958.00';
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ problem: null, lines: 1 });
    await t.services.background.settle();
    const [before] = await linesOn(s.bankAccountId, '2026-11-21');
    await remember(before?.id as string);
    const receipt = await cardReceipt(s.adminId, '2026-12-01', 4500);

    s.ponto.book(s.account.id, line('pump-after', '2026-12-01', '-45.00', party));
    s.account.balance = '913.00';
    const laterRead = new Date(Math.max(Date.parse('2026-12-08T09:00:00.000Z'), Date.now() + 60_000));
    s.account.synchronizedAt = new Date(laterRead.getTime() - 90 * 60_000).toISOString();
    expect(await w.read(s, laterRead.toISOString())).toMatchObject({ problem: null, lines: 1 });
    await t.services.background.settle();
    const [card] = await linesOn(s.bankAccountId, '2026-12-01');
    expect(card?.status).toBe('new');
    expect((await receipts.askOf(receipt))?.paidBy).toMatchObject({ id: card?.id });
  });
});
