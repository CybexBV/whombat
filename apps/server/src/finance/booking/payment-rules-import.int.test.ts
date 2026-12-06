/**
 * The owner's rule books payments as they arrive, both ways they come in: a statement the owner imports, and the bank
 * link's settled day (which goes through the same import path), against Ponto's recorded answers
 * (`test/fake-ponto.ts`, no network). A payment from before the rule stays the owner's.
 * Needs Postgres: the import and the link store statements and lines through the commit pipeline, and their hook runs
 * matching and the rules against those rows.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { financeBankLines, financeProposals } from '../../db/schema/index';
import { bankLinkWorld, camt, line } from '../../test/bank-link';
import { useTestServer } from '../../test/harness';
import { listenForBankLines } from './bank-lines';

const t = useTestServer({ seed: true, app: true });
const w = bankLinkWorld(t);
const KPN = { name: 'Voorbeeld Telecom B.V.', iban: 'NL02ABNA0123456789' };

let stop: () => void = () => {};
beforeAll(async () => {
  await w.start();
  // The hook the import and the link hand their new lines to: matching, then the rules.
  stop = listenForBankLines();
});
afterAll(() => stop());

/** A payment to the party in a statement file. */
const paid = (amount: string, day: string, ref: string) => `
      <Ntry>
        <Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>${day}</Dt></BookgDt><ValDt><Dt>${day}</Dt></ValDt>
        <AcctSvcrRef>${ref}</AcctSvcrRef>
        <NtryDtls><TxDtls>
          <RltdPties>
            <Cdtr><Pty><Nm>${KPN.name}</Nm></Pty></Cdtr>
            <CdtrAcct><Id><IBAN>${KPN.iban}</IBAN></Id></CdtrAcct>
          </RltdPties>
          <RmtInf><Ustrd>Abonnement</Ustrd></RmtInf>
        </TxDtls></NtryDtls>
      </Ntry>`;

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

    s.ponto.book(s.account.id, line('tx-after', '2026-12-01', '-42.00', party));
    s.account.balance = '916.00';
    s.account.synchronizedAt = '2026-12-08T07:31:00.000Z';
    expect(await w.read(s, '2026-12-08T09:00:00.000Z')).toMatchObject({ problem: null, lines: 1 });
    await t.services.background.settle();
    const [linked] = await linesOn(s.bankAccountId, '2026-12-01');
    expect(linked?.status).toBe('booked');
    expect(await madeByRule(linked?.proposalId ?? null)).toBe(true);
  });
});
