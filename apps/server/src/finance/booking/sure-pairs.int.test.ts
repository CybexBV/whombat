/**
 * What Whombat pairs by itself (`sure-pairs.ts`): a waiting payment that surely pays a booked invoice's open amount is
 * booked without the owner's press, as To do's one press books it, and its booking says Whombat paired it:
 * - on import (matching, before the owner's rules), for a card payment that names only the shop;
 * - a subscription's card payment by the card's own day, its shop's name fitting two companies of one brand, on import
 *   and in the hourly catch-up, and never a month whose bill isn't in;
 * - when the invoice is booked after its payment came (the `itemsBooked` listener);
 * - for a booked receipt the owner said the business's card paid;
 * - never for two payments that could be the one, nor in a closed month;
 * - *Undo* takes it back on its own day, and the payment then stays the owner's, also through the hourly catch-up;
 * - the list and count of what Whombat booked by itself carry it from the sure pairs' minor, never below it.
 * Needs Postgres: the pairs are weighed over the whole box's open items, reservations and drafts, and booked through
 * the ledger, the write lock and the hand-off after an approval commits.
 */
import { FINANCE_SURE_PAIRS_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { financeBankLines, financeProposals } from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { financeVatKit } from '../../test/finance-vat';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import { financeApproveProposal } from '../commands/booking';
import { receiptsWorld } from '../receipts/receipts-world';
import { matchStoredBankLines } from './bank-lines';
import { listenForBookedItems } from './items-booked';
import { bookSureEverywhere } from './sure-pairs';

const t = useTestServer({ seed: true, app: true });
const kit = financeVatKit(t);
const receipts = receiptsWorld(t);
const { db, key, apiCall, adminBody, seedParty, seedDossier, draftForDossier, seedBankLine } = kit;

const MINOR = FINANCE_SURE_PAIRS_MINOR;
const OWN_IBAN = 'NL91ABNA0417164300';

let adminId = '';
let bankAccountId = '';
let stop: () => void = () => {};

/** A card payment's words as the bank writes them: the shop, the card's moment, the terminal. */
const cardWords = (shop: string, moment: string) =>
  `${shop} ${moment} TERMINALID: Q1W2E3R4 CARD NO: 4000 12** **** 0001 TRANSACTION NO.: I12345`;

beforeAll(async () => {
  await kit.init();
  adminId = (await apiCall('finance.administrationsCreate', { body: adminBody('SureCo') })).administration
    .id as string;
  const bank = await apiCall('finance.bankAccountsUpsert', {
    params: { administrationId: adminId },
    body: { iban: OWN_IBAN, name: 'Checking', currency: 'EUR', accountCode: '1100' },
  });
  bankAccountId = bank.bankAccount.id as string;
  // The hand-off after an invoice is booked: the payment that came first pairs with it then.
  stop = listenForBookedItems();
});
afterAll(() => stop());

/** A supplier's invoice of €121.00 (or `net` and 21 % on it), with Whombat's draft. */
async function invoice(supplier: string, number: string, issueDate: string, net = 10_000) {
  const party = await seedParty(adminId, supplier, { accountCode: '4220', vatCode: 'nl_high' });
  const dossierId = await seedDossier({
    adminId,
    counterpartyId: party,
    issueDate,
    invoiceNumber: number,
    net,
    vat: Math.round(net * 0.21),
    vatRate: '21',
    supplierName: supplier,
  });
  return { dossierId, draft: await draftForDossier(dossierId) };
}

async function approve(draft: { id: string; version: number }) {
  const out = await t.commit(IDS.mara, financeApproveProposal, {
    proposalId: draft.id,
    expectedVersion: draft.version,
    idempotencyKey: key(),
  });
  expect(out.status).toBe('ok');
  await t.services.background.settle();
}

/** A card payment the bank wrote with the shop's name only, stored as a statement stores it. */
const storeCard = (amount: number, bookingDate: string, shop: string, moment: string) =>
  seedBankLine({
    adminId,
    bankAccountId,
    amount,
    bookingDate,
    counterpartyName: null,
    counterpartyIban: null,
    description: cardWords(shop, moment),
  });

/** Matching, as an import hands it the lines it stored. */
async function match(...bankLineIds: string[]) {
  await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds });
  await t.services.background.settle();
}

/** A card payment stored and handed to matching. */
async function cardPayment(amount: number, bookingDate: string, shop: string, moment: string) {
  const id = await storeCard(amount, bookingDate, shop, moment);
  await match(id);
  return id;
}

async function lineNow(id: string) {
  const [line] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, id));
  if (!line) throw new Error('line');
  const [proposal] = line.proposalId
    ? await db().select().from(financeProposals).where(eq(financeProposals.id, line.proposalId))
    : [];
  return { line, proposal };
}

type Booking = { proposalId: string; paired?: { invoiceNumber: string | null }; undone: boolean };

const booked = async (minor = MINOR) =>
  (await apiCall('finance.bankRuleBooked', { query: {} }, minor)).bookings as Booking[];

describe('what Whombat pairs by itself', () => {
  it('books a booked invoice’s card payment on import, says Whombat paired it, and lists it from the minor', async () => {
    const { draft } = await invoice('Voorbeeld Hosting GmbH', 'VH-2026-0501', '2026-05-01');
    await approve(draft);
    const lineId = await cardPayment(
      -12_100,
      '2026-05-04',
      'VOORBEELD HOSTING UTRECHT NLD',
      '02-05-2026 10:42',
    );

    const { line, proposal } = await lineNow(lineId);
    expect(line.status).toBe('booked');
    expect(proposal).toMatchObject({
      status: 'posted',
      madeBy: 'rule',
      origin: { kind: 'pays_item', pairedBy: 'whombat' },
    });

    expect((await booked()).find((b) => b.proposalId === proposal?.id)).toMatchObject({
      paired: { invoiceNumber: 'VH-2026-0501' },
      undone: false,
    });
    const todo = await apiCall('finance.todo', { query: { limit: 20 } }, MINOR);
    expect(todo.ruleBooked).toMatchObject({ paired: 1 });
    // An app from before the sure pairs reads only what the rules booked, and the draft as the owner's own.
    const older = MINOR - 1;
    expect((await booked(older)).some((b) => b.proposalId === proposal?.id)).toBe(false);
    expect((await apiCall('finance.todo', { query: { limit: 20 } }, older)).ruleBooked ?? null).toBeNull();
    const asOlder = await apiCall(
      'finance.proposalsGet',
      { params: { proposalId: proposal?.id as string } },
      older,
    );
    expect(asOlder.proposal.origin).toEqual({ kind: 'pays_item' });
  });

  it('books the payment that came first once its invoice is booked', async () => {
    const { draft } = await invoice('Voorbeeld Onderdelen B.V.', 'VO-88123', '2026-05-06');
    const lineId = await cardPayment(
      -12_100,
      '2026-05-08',
      'VOORBEELD ONDERDELEN UTRECHT NLD',
      '07-05-2026 09:15',
    );
    // The invoice isn't booked yet: its payment waits for that booking's own check.
    expect((await lineNow(lineId)).line.status).toBe('new');

    await approve(draft);
    const { line, proposal } = await lineNow(lineId);
    expect(line.status).toBe('booked');
    expect(proposal?.origin).toEqual({ kind: 'pays_item', pairedBy: 'whombat' });
  });

  it('books a booked receipt’s card payment when the owner said the business card paid it', async () => {
    receipts.w.owner = (await sessionFor(t.services, IDS.mara)).cookie;
    receipts.w.adminId = adminId;
    await receipts.book({
      shop: 'Voorbeeld Kantoorhandel',
      date: '2026-05-11',
      total: 4_235,
      bought: 'office',
      paidWith: 'card',
    });
    const lineId = await cardPayment(
      -4_235,
      '2026-05-12',
      'VOORBEELD KANTOORHANDEL UTRECHT NLD',
      '11-05-2026 16:20',
    );
    const { line, proposal } = await lineNow(lineId);
    expect(line.status).toBe('booked');
    expect(proposal?.origin).toEqual({ kind: 'pays_item', pairedBy: 'whombat' });
  });

  it('leaves two payments that could be the one, and a closed month, to the owner', async () => {
    const { draft } = await invoice('Voorbeeld Opslag B.V.', 'VS/55001', '2026-05-13');
    await approve(draft);
    const first = await storeCard(-12_100, '2026-05-14', 'VOORBEELD OPSLAG UTRECHT NLD', '13-05-2026 11:00');
    const second = await storeCard(-12_100, '2026-05-15', 'VOORBEELD OPSLAG UTRECHT NLD', '14-05-2026 11:00');
    await match(first, second);
    expect((await lineNow(first)).line.status).toBe('new');
    expect((await lineNow(second)).line.status).toBe('new');

    const late = await invoice('Voorbeeld Verhuur B.V.', 'VV-30001', '2026-03-27');
    await approve(late.draft);
    const closed = await apiCall('finance.periodsClose', {
      params: { administrationId: adminId, period: '2026-03' },
    });
    expect(closed.period).toMatchObject({ status: 'closed' });
    const lineId = await cardPayment(
      -12_100,
      '2026-03-30',
      'VOORBEELD VERHUUR UTRECHT NLD',
      '29-03-2026 12:00',
    );
    expect((await lineNow(lineId)).line.status).toBe('new');
    expect(await bookSureEverywhere(t.services, TEST_BURROW_ID)).toBe(0);
    expect((await lineNow(lineId)).line.status).toBe('new');
  });

  it('pairs a subscription’s card payments by the card’s day, its shop fitting two companies of the brand', async () => {
    // The card's shop, “VOORBEELD AI”, matches both parties' names and is neither's exactly; only the Irish one bills
    // €181.50 (the other's bill is of another amount).
    const pbc = await seedParty(adminId, 'Voorbeeld AI, PBC');
    await seedDossier({
      adminId,
      counterpartyId: pbc,
      issueDate: '2026-06-20',
      invoiceNumber: 'VAP-2026-0001',
      net: 2_000,
      vat: 420,
      vatRate: '21',
      supplierName: 'Voorbeeld AI, PBC',
    });
    const ireland = await seedParty(adminId, 'Voorbeeld AI Ireland, Limited', {
      accountCode: '4220',
      vatCode: 'nl_high',
    });
    const bill = async (issueDate: string, invoiceNumber: string) => {
      const dossierId = await seedDossier({
        adminId,
        counterpartyId: ireland,
        issueDate,
        invoiceNumber,
        net: 15_000,
        vat: 3_150,
        vatRate: '21',
        supplierName: 'Voorbeeld AI Ireland, Limited',
      });
      await approve(await draftForDossier(dossierId));
    };
    await bill('2026-06-25', 'VAI-2026-0006');
    await bill('2026-07-25', 'VAI-2026-0007');
    const sub = (bookingDate: string, moment: string) =>
      storeCard(-18_150, bookingDate, 'VOORBEELD AI* CLAUDE SUB', moment);

    // On import: June's payment, booked by the bank a day after the card's day.
    const june = await sub('2026-06-26', '25-06-2026 08:25');
    await match(june);
    expect((await lineNow(june)).proposal?.origin).toEqual({ kind: 'pays_item', pairedBy: 'whombat' });

    // Stored without matching: the hourly catch-up books July's; August's bill isn't in, so its payment waits.
    const july = await sub('2026-07-27', '25-07-2026 08:25');
    const august = await sub('2026-08-26', '25-08-2026 08:25');
    expect(await bookSureEverywhere(t.services, TEST_BURROW_ID)).toBe(1);
    const { line, proposal } = await lineNow(july);
    expect(line.status).toBe('booked');
    expect(proposal).toMatchObject({ status: 'posted', origin: { kind: 'pays_item', pairedBy: 'whombat' } });
    expect((await booked()).find((b) => b.proposalId === proposal?.id)).toMatchObject({
      paired: { invoiceNumber: 'VAI-2026-0007' },
    });
    expect((await lineNow(august)).line.status).toBe('new');
  });

  it('takes a pairing back with Undo, and leaves that payment to the owner from then on', async () => {
    const { draft } = await invoice('Voorbeeld Software B.V.', 'VSW-71001', '2026-05-18');
    await approve(draft);
    const lineId = await cardPayment(
      -12_100,
      '2026-05-19',
      'VOORBEELD SOFTWARE UTRECHT NLD',
      '18-05-2026 08:30',
    );
    const { proposal } = await lineNow(lineId);
    expect(proposal?.status).toBe('posted');

    const undo = await apiCall(
      'finance.bankRuleUndo',
      { params: { proposalId: proposal?.id as string }, body: { idempotencyKey: key() } },
      MINOR,
    );
    expect(undo.bankLine).toMatchObject({ id: lineId, status: 'new' });
    expect((await booked()).find((b) => b.proposalId === proposal?.id)).toMatchObject({ undone: true });

    // The hourly catch-up and a new booking of the invoice's business leave it where the owner put it.
    await bookSureEverywhere(t.services, TEST_BURROW_ID);
    expect((await lineNow(lineId)).line.status).toBe('new');
    // To do still offers it in one press.
    const todo = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 100 } }, MINOR);
    const rows = todo.items as { pair?: { bankLine: { id: string } } }[];
    expect(rows.some((r) => r.pair?.bankLine.id === lineId)).toBe(true);
  });
});
