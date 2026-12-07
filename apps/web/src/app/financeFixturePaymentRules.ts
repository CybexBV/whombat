/**
 * Payment groups, the owner's rules and the money-in answers in fixture mode (behind
 * `localStorage['whombat:fixture-finance-payment-rules']`, so the seeded world's other screens stay as they are):
 * Example Trading's monthly phone bill, a printer's card payments and a customer's payments wait as groups, a hosting
 * company that sends invoices has one payment waiting for its invoice and one asking for it, and the owner's rule for the
 * energy company booked three payments and left a much larger one to the owner, Whombat paired a server company's card
 * payment with its booked invoice by itself, and booked the tax office's VAT refund of the last quarter on the answer
 * its own words make sure of. Trading's months stay open for them.
 * Every name and account is made up (the accounts with fitting check digits). Without the switch the rules' endpoints
 * answer with nothing kept.
 */
import type {
  FinanceBankAnswerBody,
  FinanceBankAnswerGroupDone,
  FinanceBankLine,
  FinanceBankRule,
  FinanceMissingInvoice,
  FinancePaymentGroup,
  FinancePaymentHint,
  FinanceRuleBooking,
  FinanceSameWayAnswer,
  FinanceSameWayRefusal,
  FinanceTodoItem,
  FinanceTodoList,
} from '@whombat/core';
import {
  addMonths,
  DUTCH_TAX_OFFICE_IBANS,
  invoiceAsksOn,
  isTaxOfficeLine,
  monthOf,
  paymentDirection,
  paymentGroupKey,
  paymentGroups,
  paymentPartyKey,
  RULE_AMOUNT_FACTOR,
  ruleAnswerAllowed,
  sameWayAnswerOf,
  waitsForInvoice,
} from '@whombat/core/finance';
import { fixtureApplyBankAnswer, fixtureCanAnswer } from './financeFixtureAnswers';
import { fixtureItemAsks } from './financeFixtureItemPayment';
import { addDocument, addEntry, addProposal, line, STAMP, TRADE, type World } from './financeFixtureWorld';

/** The switch: `localStorage['whombat:fixture-finance-payment-rules']`. */
export const FINANCE_PAYMENT_RULES_FIXTURE_KEY = 'whombat:fixture-finance-payment-rules';

/** Whether the switch is on. */
export function financePaymentRulesSeeded(): boolean {
  try {
    return (
      typeof localStorage !== 'undefined' && localStorage.getItem(FINANCE_PAYMENT_RULES_FIXTURE_KEY) === '1'
    );
  } catch {
    // Storage may be shut: off.
    return false;
  }
}

const TELECOM = { name: 'Voorbeeld Telecom B.V.', iban: 'NL02ABNA0123456789' };
const ENERGY = { name: 'Voorbeeld Energie B.V.', iban: 'NL61RABO0300123456' };
const HOSTING = { name: 'Voorbeeld Hosting B.V.', iban: 'NL63TRIO0212345678' };
const CUSTOMER = { name: 'Voorbeeld Klant B.V.', iban: 'NL16BUNQ2034567890' };
const PARKING = { name: 'Voorbeeld Parkeren B.V.', iban: null };
/** The server company whose card payment Whombat paired with its booked invoice by itself. */
const SERVERS = { name: 'Voorbeeld Servers B.V.', invoice: 'VS-2026-118' };
/** The tax office, whose VAT refund Whombat booked by itself. Its account is public. */
const TAX_OFFICE = { name: 'Belastingdienst', iban: DUTCH_TAX_OFFICE_IBANS[0] ?? null };

/** The quarter before the one `day` is in, as a period key: `2026-Q3` for a day in October. */
const quarterBefore = (day: string) => {
  const q = Math.floor((Number(day.slice(5, 7)) - 1) / 3);
  const year = Number(day.slice(0, 4));
  return q === 0 ? `${year - 1}-Q4` : `${year}-Q${q}`;
};

/** A card payment's words as the bank writes them, the shop's name and place in their own columns. */
const cardWords = (day: string, time: string, ref: string) =>
  `VOORBEELD PRINT        UTRECHT      NLD ${day.slice(8, 10)}-${day.slice(5, 7)}-${day.slice(0, 4)} ${time} ` +
  `TERMINALID: Q1W2E3R4 CARD NO: 4000 12** **** 0001 TRANSACTION NO.: ${ref}`;

const shiftDay = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** What the owner answered last for a party's payments, by group key. */
interface Last {
  answer: FinanceSameWayAnswer;
  accountName: string | null;
  on: string;
}

export function createPaymentRulesFixture(world: World, seeded: boolean, now: number) {
  const rules: FinanceBankRule[] = [];
  const bookings: FinanceRuleBooking[] = [];
  const last = new Map<string, Last>();
  /** The parties that send invoices Whombat has, by party key. */
  const senders = new Map<string, string>();
  let nextRule = 1;

  const accountName = (adminId: string, code: string) =>
    world.accounts.find((a) => a.administrationId === adminId && a.code === code)?.name ?? null;
  const answerAccount = (adminId: string, answer: FinanceSameWayAnswer) =>
    answer.answer === 'receipt_lost' || answer.answer === 'no_receipt_kind'
      ? accountName(adminId, answer.accountCode)
      : null;
  const lineOf = (id: string) => world.lines.find((l) => l.id === id);

  if (seeded) seed();

  function seed() {
    const admin = world.admins.find((a) => a.id === TRADE);
    const bank = world.banks.find((b) => b.administrationId === TRADE);
    if (!admin || !bank) return;
    const today = new Date(now).toISOString().slice(0, 10);
    const first = monthOf(admin.startDate);
    const months: string[] = [];
    for (let m = addMonths(monthOf(today), -1); m >= first && months.length < 11; m = addMonths(m, -1))
      months.unshift(m);
    // The year's payments wait in open months: Trading's books stay open from the first of them.
    const closed = world.closed[TRADE];
    if (closed && months[0] && closed >= months[0]) world.closed[TRADE] = null;
    const statementId = 'fsm_fxpayrules';
    const rows: FinanceBankLine[] = [];
    const add = (
      id: string,
      day: string,
      amount: number,
      party: { name: string | null; iban: string | null },
      description: string,
    ) => {
      const l: FinanceBankLine = {
        id: `fbn_fxpr${id}`,
        administrationId: TRADE,
        bankAccountId: bank.id,
        statementId,
        bookingDate: day,
        valueDate: day,
        amount,
        currency: 'EUR',
        counterpartyName: party.name,
        counterpartyIban: party.iban,
        description,
        endToEndId: null,
        status: 'new',
        proposalId: null,
      };
      rows.push(l);
      return l;
    };
    // The phone bill, every month: €840 in all.
    for (const [i, m] of months.entries())
      add(`tel${i}`, `${m}-14`, i === 0 ? -7_640 : -7_636, TELECOM, `Abonnement zakelijk ${m}`);
    // The printer, paid by card three times lately.
    const prints = [
      { amount: -2_495, time: '10:42' },
      { amount: -4_120, time: '16:05' },
      { amount: -1_875, time: '09:13' },
    ];
    for (const [i, m] of months.slice(-3).entries()) {
      const p = prints[i] ?? prints[0];
      if (p)
        add(
          `print${i}`,
          `${m}-04`,
          p.amount,
          { name: null, iban: null },
          cardWords(`${m}-04`, p.time, `I7${i}`),
        );
    }
    // A customer whose invoices aren't in Whombat paid twice.
    for (const [i, m] of months.slice(-2).entries())
      add(`cust${i}`, `${m}-21`, i === 0 ? 121_000 : 60_500, CUSTOMER, `Factuur 2026-0${41 + i}`);
    // Hosting sends invoices: one payment still waits for its invoice, an older one asks for it.
    add('host0', shiftDay(today, -20), -4_840, HOSTING, 'Hosting maandelijks');
    add('host1', shiftDay(today, -5), -4_840, HOSTING, 'Hosting maandelijks');
    // The energy company's payment far larger than the rule has seen: the year's settlement waits for the owner.
    add('nrg9', shiftDay(today, -2), -48_000, ENERGY, 'Jaarafrekening energie');
    // Three energy payments the owner's rule booked by itself.
    const booked = [-25, -14, -3].map((n, i) =>
      add(`nrg${i}`, shiftDay(today, n), -11_200, ENERGY, 'Termijn energie'),
    );
    const pairDay = shiftDay(today, -8);
    const paired = add(
      'pair0',
      pairDay,
      -12_100,
      { name: null, iban: null },
      cardWords(pairDay, '11:20', 'I90').replace('VOORBEELD PRINT  ', 'VOORBEELD SERVERS'),
    );
    // The tax office's refund of the last quarter's VAT, its quarter in its own words.
    const refundDay = shiftDay(today, -6);
    const refundQuarter = quarterBefore(refundDay);
    const refund = add(
      'vat0',
      refundDay,
      31_200,
      TAX_OFFICE,
      `TERUGGAAF NR. 000000000 OB.${refundQuarter.slice(-1)}EKWART${refundQuarter.slice(2, 4)}`,
    );
    const documentId = addDocument(world, 'statement-payrules.xml', 'application/xml', 'upload', null);
    world.statements.push({
      id: statementId,
      administrationId: TRADE,
      bankAccountId: bank.id,
      documentId,
      statementRef: 'PAYRULES',
      fromDate: rows.map((r) => r.bookingDate).sort()[0] ?? admin.startDate,
      toDate:
        rows
          .map((r) => r.bookingDate)
          .sort()
          .at(-1) ?? admin.startDate,
      openingBalance: 3_000_000,
      closingBalance: 3_000_000 + rows.reduce((s, r) => s + r.amount, 0),
      currency: 'EUR',
      balanced: true,
      lineCount: rows.length,
      linesInFile: rows.length,
      gap: null,
    });
    world.lines.push(...rows);

    const telecomKey = paymentGroupKey(rows[0] as FinanceBankLine);
    if (telecomKey)
      last.set(telecomKey, {
        answer: { answer: 'no_receipt_kind', accountCode: '4400' },
        accountName: accountName(TRADE, '4400'),
        on: shiftDay(`${first}-01`, -17),
      });
    senders.set(`iban:${HOSTING.iban}`, HOSTING.name);

    const madeAt = STAMP(shiftDay(today, -40));
    const energy: FinanceBankRule = {
      id: 'frl_fxenergy',
      administrationId: TRADE,
      partyIban: ENERGY.iban,
      name: ENERGY.name,
      direction: 'out',
      currency: 'EUR',
      answer: { answer: 'no_receipt_kind', accountCode: '4300' },
      accountName: accountName(TRADE, '4300'),
      largest: 11_200,
      madeAt,
      uses: booked.length,
      lastUsedAt: STAMP(booked.at(-1)?.bookingDate ?? today),
      stoppedAt: null,
    };
    rules.push(energy, {
      id: 'frl_fxparking',
      administrationId: TRADE,
      partyIban: PARKING.iban,
      name: PARKING.name,
      direction: 'out',
      currency: 'EUR',
      answer: { answer: 'no_receipt_kind', accountCode: '4600' },
      accountName: accountName(TRADE, '4600'),
      largest: 1_250,
      madeAt: STAMP(shiftDay(today, -90)),
      uses: 5,
      lastUsedAt: STAMP(shiftDay(today, -31)),
      stoppedAt: STAMP(shiftDay(today, -10)),
    });
    for (const l of booked) {
      const p = addProposal(world, TRADE, 'bank', l.bookingDate, `${ENERGY.name} · Energy`, [
        { ...line(bank.accountCode, l.amount, 'none'), bankLineId: l.id },
        line('4300', -l.amount, 'none'),
      ]);
      p.bankLineId = l.id;
      p.madeBy = 'rule';
      p.origin = { kind: 'answer', answer: 'no_receipt_kind', rule: energy.id };
      const entry = addEntry(world, TRADE, l.bookingDate, 'bank', p.description, p.lines);
      entry.proposalId = p.id;
      p.status = 'posted';
      p.entryId = entry.id;
      p.approvedAt = STAMP(l.bookingDate);
      l.status = 'booked';
      l.proposalId = p.id;
      bookings.unshift({
        proposalId: p.id,
        entryId: entry.id,
        ruleId: energy.id,
        bankLine: { ...l },
        answer: energy.answer,
        accountName: energy.accountName,
        bookedAt: STAMP(l.bookingDate),
        undone: false,
        canUndo: true,
      });
    }
    // The card payment Whombat paired with the server company's booked invoice, as To do's one press books it.
    const p = addProposal(world, TRADE, 'bank', paired.bookingDate, `${SERVERS.name} · ${SERVERS.invoice}`, [
      { ...line(bank.accountCode, paired.amount, 'none'), bankLineId: paired.id },
      { ...line('1600', -paired.amount, 'none'), itemRef: `fcp_fxservers:${SERVERS.invoice}` },
    ]);
    p.bankLineId = paired.id;
    p.madeBy = 'rule';
    p.origin = { kind: 'pays_item', pairedBy: 'whombat' };
    p.invoiceNumber = SERVERS.invoice;
    const entry = addEntry(world, TRADE, paired.bookingDate, 'bank', p.description, p.lines);
    entry.proposalId = p.id;
    p.status = 'posted';
    p.entryId = entry.id;
    p.approvedAt = STAMP(pairDay);
    paired.status = 'booked';
    paired.proposalId = p.id;
    bookings.unshift({
      proposalId: p.id,
      entryId: entry.id,
      bankLine: { ...paired },
      paired: { invoiceNumber: SERVERS.invoice },
      accountName: null,
      bookedAt: STAMP(pairDay),
      undone: false,
      canUndo: true,
    });
    // The VAT refund Whombat booked on the answer its own words make sure of.
    const vat = addProposal(world, TRADE, 'bank', refund.bookingDate, `VAT · ${refundQuarter}`, [
      { ...line(bank.accountCode, refund.amount, 'none'), bankLineId: refund.id },
      line('1540', -refund.amount, 'none'),
    ]);
    vat.bankLineId = refund.id;
    vat.madeBy = 'rule';
    vat.origin = { kind: 'answer', answer: 'vat', vatPeriod: refundQuarter, bookedBy: 'whombat' };
    const vatEntry = addEntry(world, TRADE, refund.bookingDate, 'bank', vat.description, vat.lines);
    vatEntry.proposalId = vat.id;
    vat.status = 'posted';
    vat.entryId = vatEntry.id;
    vat.approvedAt = STAMP(refundDay);
    refund.status = 'booked';
    refund.proposalId = vat.id;
    bookings.unshift({
      proposalId: vat.id,
      entryId: vatEntry.id,
      bankLine: { ...refund },
      answer: { answer: 'vat' },
      sure: { answer: 'vat', vatPeriod: refundQuarter, refund: true },
      accountName: null,
      bookedAt: STAMP(refundDay),
      undone: false,
      canUndo: true,
    });
    bookings.sort((a, b) => b.bookedAt.localeCompare(a.bookedAt));
  }

  /** The party's active rule for a payment, matched on its account, else its name. */
  const ruleFor = (l: FinanceBankLine) =>
    rules.find(
      (r) =>
        r.stoppedAt === null &&
        r.administrationId === l.administrationId &&
        r.direction === paymentDirection(l.amount) &&
        r.currency === l.currency &&
        (r.partyIban ? r.partyIban === l.counterpartyIban : !!r.name && r.name === l.counterpartyName),
    ) ?? null;
  const senderOf = (l: FinanceBankLine) => {
    const key = paymentPartyKey(l);
    return l.amount < 0 && key ? (senders.get(key) ?? null) : null;
  };

  /** What Whombat knows of a waiting payment, as the box gives it. */
  function hintFor(l: FinanceBankLine): FinancePaymentHint {
    const key = paymentGroupKey(l);
    const rule = ruleFor(l);
    const sender = senderOf(l);
    return {
      bankLineId: l.id,
      last: (key ? last.get(key) : undefined) ?? null,
      rule: rule
        ? {
            id: rule.id,
            answer: rule.answer,
            accountName: rule.accountName,
            waits: Math.abs(l.amount) > RULE_AMOUNT_FACTOR * rule.largest ? 'amount' : 'earlier',
          }
        : null,
      invoice: sender ? { name: sender, asksOn: invoiceAsksOn(l.bookingDate) } : null,
    };
  }

  const waitingLines = (adminId: string | null) => {
    // A payment a booked invoice or receipt points to waits under that item's row, as on the box: in no group.
    const claimed = new Set(fixtureItemAsks(world).flatMap((a) => (a.ask.paidBy ? [a.ask.paidBy.id] : [])));
    return world.lines.filter(
      (l) =>
        l.status === 'new' &&
        !l.proposalId &&
        (!adminId || l.administrationId === adminId) &&
        !isTaxOfficeLine(l) &&
        !claimed.has(l.id) &&
        fixtureCanAnswer(world, l),
    );
  };

  /** To do's groups and invoice waits, and the payments they stand for. */
  function payments(adminId: string | null, today: string) {
    const free = waitingLines(adminId);
    // A payment to a supplier that sends invoices is in no group, as on the box: it waits, then asks in its own row.
    const waits = free.filter((l) => senderOf(l) && waitsForInvoice(l.bookingDate, today));
    const waitIds = new Set(waits.map((l) => l.id));
    const groups = paymentGroups(free.filter((l) => !senderOf(l))).slice(0, 50);
    const standIn = new Set([...waitIds, ...groups.flatMap((g) => g.lines.map((l) => l.id))]);
    return { waits, groups, standIn };
  }

  const toGroup = (g: ReturnType<typeof paymentGroups<FinanceBankLine>>[number]): FinancePaymentGroup => {
    const newest = g.lines[g.lines.length - 1] as FinanceBankLine;
    return {
      key: g.key,
      administrationId: g.administrationId,
      name: g.name,
      direction: g.direction,
      currency: g.currency,
      waiting: g.lines.length,
      total: g.total,
      from: (g.lines[0] as FinanceBankLine).bookingDate,
      to: newest.bookingDate,
      line: { ...newest, canAnswer: true, paidByOtherAnswer: false },
      lines: g.lines.map((l) => ({
        id: l.id,
        bookingDate: l.bookingDate,
        amount: l.amount,
        description: (l.description || l.counterpartyName || '').slice(0, 140),
      })),
      hint: hintFor(newest),
    };
  };

  /** To do's page with the groups, the invoice waits and what the rules booked; each waiting payment's hint. */
  function todo(page: FinanceTodoList, query: URLSearchParams, today: string): FinanceTodoList {
    if (!seeded) return page;
    const staging = query.get('staging') === 'true' || query.get('staging') === '1';
    const narrowed = staging || !!query.get('reason') || !!query.get('only') || !!query.get('period');
    const withHint = (i: FinanceTodoItem): FinanceTodoItem =>
      i.bankLine && i.bankLine.status === 'new' ? { ...i, paymentHint: hintFor(i.bankLine) } : i;
    if (narrowed) return { ...page, items: page.items.map(withHint) };
    const { waits, groups, standIn } = payments(query.get('administrationId'), today);
    const items = page.items.filter((i) => !(i.bankLine && standIn.has(i.bankLine.id))).map(withHint);
    const firstOfChoice = !query.get('cursor') && (!query.get('group') || query.get('group') === 'choice');
    const since = shiftDay(today, -30);
    const recent = bookings.filter((b) => b.bookedAt.slice(0, 10) >= since && !b.undone);
    return {
      ...page,
      items,
      counts: { ...page.counts, choice: Math.max(0, page.counts.choice - standIn.size + groups.length) },
      ...(firstOfChoice
        ? {
            paymentGroups: groups.map(toGroup),
            invoiceWaits: {
              waiting: waits.length,
              lines: waits.map((l) => ({
                bankLine: { ...l, canAnswer: true, paidByOtherAnswer: false },
                name: senderOf(l) ?? '',
                asksOn: invoiceAsksOn(l.bookingDate),
              })),
            },
            ...(recent.length > 0
              ? {
                  ruleBooked: {
                    count: recent.length,
                    since: recent.map((b) => b.bookedAt.slice(0, 10)).sort()[0] as string,
                    paired: recent.filter((b) => b.paired).length,
                    sure: recent.filter((b) => b.sure).length,
                  },
                }
              : {}),
          }
        : {}),
    };
  }

  /** The Bank tab's hints for the waiting payments on its page. */
  function hints(lines: readonly FinanceBankLine[]): FinancePaymentHint[] {
    return seeded ? lines.filter((l) => l.status === 'new' && !l.proposalId).map(hintFor) : [];
  }

  function addRule(source: FinanceBankLine, answer: FinanceSameWayAnswer, largest: number): FinanceBankRule {
    for (const r of rules) {
      if (r.stoppedAt === null && r === ruleFor(source)) r.stoppedAt = new Date().toISOString();
    }
    const rule: FinanceBankRule = {
      id: `frl_fxnew${nextRule++}`,
      administrationId: source.administrationId,
      partyIban: source.counterpartyIban,
      name: source.counterpartyName,
      direction: paymentDirection(source.amount),
      currency: source.currency,
      answer,
      accountName: answerAccount(source.administrationId, answer),
      largest: Math.abs(largest),
      madeAt: new Date().toISOString(),
      uses: 0,
      lastUsedAt: null,
      stoppedAt: null,
    };
    rules.push(rule);
    return rule;
  }

  /** One answer for a group: the payment in the path first, then each other one still ticked, as alone. */
  function answerGroup(
    bankLineId: string,
    b: { body: FinanceBankAnswerBody; bankLineIds: string[]; remember?: boolean },
  ): { status: 200; data: FinanceBankAnswerGroupDone } | { status: 404 | 409; error?: string } {
    const source = lineOf(bankLineId);
    if (!source) return { status: 404 };
    const key = paymentGroupKey(source);
    const res = fixtureApplyBankAnswer(world, source.id, b.body);
    if (res.status !== 200) return { status: res.status === 404 ? 404 : 409 };
    let done = 1;
    let largest = Math.abs(source.amount);
    const refused: FinanceSameWayRefusal[] = [];
    for (const id of b.bankLineIds.filter((x) => x !== source.id)) {
      const l = lineOf(id);
      if (!l) {
        refused.push({ bankLineId: id, code: 'not_found', reason: null });
        continue;
      }
      if (l.status !== 'new' || l.proposalId || paymentGroupKey(l) !== key) {
        refused.push({ bankLineId: id, code: 'changed', reason: 'group_changed' });
        continue;
      }
      if (
        fixtureApplyBankAnswer(world, l.id, { ...b.body, expectedDraft: null } as FinanceBankAnswerBody)
          .status === 200
      ) {
        done++;
        largest = Math.max(largest, Math.abs(l.amount));
      } else refused.push({ bankLineId: id, code: 'not_ready', reason: 'cannot_answer' });
    }
    const answer = sameWayAnswerOf(b.body);
    if (key && answer)
      last.set(key, {
        answer,
        accountName: answerAccount(source.administrationId, answer),
        on: source.bookingDate,
      });
    const rule = b.remember && answer && ruleAnswerAllowed(answer) ? addRule(source, answer, largest) : null;
    return { status: 200, data: { done, refused, rule } };
  }

  /** “Also for new payments from {party}” after one answer. */
  function ruleAdd(b: { bankLineId: string; answer: FinanceSameWayAnswer }): FinanceBankRule | null {
    const source = lineOf(b.bankLineId);
    if (!source || !ruleAnswerAllowed(b.answer)) return null;
    return addRule(source, b.answer, source.amount);
  }

  function ruleStop(ruleId: string): FinanceBankRule | null {
    const rule = rules.find((r) => r.id === ruleId);
    if (!rule) return null;
    rule.stoppedAt ??= new Date().toISOString();
    return rule;
  }

  function listRules(adminId: string | undefined) {
    return { rules: rules.filter((r) => !adminId || r.administrationId === adminId) };
  }

  /** What the rules booked, as the box answers: since a day, or every booking without one. */
  function booked(adminId: string | undefined, since: string | undefined) {
    return {
      bookings: bookings.filter(
        (b) =>
          (!adminId || b.bankLine.administrationId === adminId) &&
          (!since || b.bookedAt.slice(0, 10) >= since),
      ),
      // The fixture's few bookings fit on one page.
      nextCursor: null,
    };
  }

  /** *Undo*: the booking taken back, the payment back in To do; the rule stays. */
  function undo(proposalId: string): FinanceBankLine | null {
    const b = bookings.find((x) => x.proposalId === proposalId);
    const l = b ? lineOf(b.bankLine.id) : undefined;
    const p = world.proposals.find((x) => x.id === proposalId);
    if (!b || !l || !b.canUndo) return null;
    b.undone = true;
    b.canUndo = false;
    if (p) p.status = 'superseded';
    world.entries = world.entries.filter((e) => e.id !== b.entryId);
    l.status = 'new';
    l.proposalId = null;
    return l;
  }

  /** Payments to suppliers that send invoices with none for them, past their two weeks. */
  function missing(adminId: string, from: string, to: string, today: string): FinanceMissingInvoice[] {
    return world.lines.flatMap((l) => {
      const sender = senderOf(l);
      if (!sender || l.administrationId !== adminId || l.bookingDate < from || l.bookingDate > to) return [];
      if (l.status !== 'new' || invoiceAsksOn(l.bookingDate) > today) return [];
      return [
        {
          bankLineId: l.id,
          administrationId: adminId,
          bookingDate: l.bookingDate,
          amount: l.amount,
          currency: l.currency,
          name: sender,
          state: 'waiting' as const,
        },
      ];
    });
  }

  return { todo, hints, answerGroup, ruleAdd, ruleStop, listRules, booked, undo, missing };
}

export type PaymentRulesFixture = ReturnType<typeof createPaymentRulesFixture>;
