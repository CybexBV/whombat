/**
 * The fixture world's “Which business?” in groups (Whombat finance.md, To do): household bills addressed to a made-up
 * person at a made-up address, and a webshop whose two invoices wait, one billed to one business's name with the other's
 * VAT id and paid from that other's account. To do's groups come from core's `whichBusinessGroups` over what waits, as
 * the box makes them; a group's answer answers each listed one that is still as shown and still in the group, as the
 * single answer does. Fixture dossiers carry no supplier id, so the supplier's name stands in for it.
 *
 * i18n-ignore-file: the fixture world's own made-up documents.
 */
import type {
  FinanceAdministration,
  FinanceAnswerGroupBody,
  FinanceAnswerGroupDone,
  FinanceBusinessGroup,
  FinanceDossier,
  FinanceRouting,
  FinanceSameSupplierAnswer,
} from '@whombat/core';
import { FINANCE_BUSINESS_GROUP_MAX, FINANCE_BUSINESS_GROUPS_MAX } from '@whombat/core';
import {
  addMonths,
  addresseeGroupKey,
  groupName,
  monthOf,
  supplierGroupKey,
  whichBusinessGroups,
} from '@whombat/core/finance';
import { fixtureWaitsForBusiness, supplierOf } from './financeFixtureSameSupplier';
import { addDossier, type DossierSeed, dayOf, HOLD, TRADE, type World } from './financeFixtureWorld';

const HOME = { street: 'Voorbeeldstraat 12', postcode: '1234 AB', city: 'Utrecht', country: 'NL' };

/** The webshop's invoice billed to Holding's name with Trading's VAT id: paid from Trading's account. */
export const WEBSHOP_PAID = { no: 'EW-501', gross: 15999, payDay: 6 };

/** The documents the groups are made of, `d` giving a day of last month. */
export function whichBusinessSeeds(d: (n: number) => string): DossierSeed[] {
  const waits = {
    admin: null,
    ask: 'choose_administration' as const,
    status: 'needs_review' as const,
    rate: '21',
  };
  const person = (name: string): Pick<DossierSeed, 'buyer' | 'routing'> => ({
    buyer: { name, vatId: null, address: HOME },
    routing: {
      decision: 'ask',
      rule: null,
      evidence: [{ field: 'buyer.name', value: name }],
      candidates: [HOLD, TRADE],
      reason: 'not_ours',
    },
  });
  const conflict: FinanceRouting = {
    decision: 'ask',
    rule: null,
    evidence: [
      { field: 'buyer.vatId', value: 'NL000099987B12' },
      { field: 'buyer.name', value: 'Voorbeeld Holding B.V.' },
    ],
    candidates: [TRADE, HOLD],
    reason: 'conflict',
  };
  return [
    {
      key: 'home1',
      sup: 'Voorbeeld Stroom B.V.',
      no: 'VS-24017',
      date: d(11),
      gross: 8420,
      ...waits,
      ...person('Sam de Vries'),
    },
    {
      key: 'home2',
      sup: 'Voorbeeld Stroom B.V.',
      no: 'VS-24018',
      date: d(13),
      gross: 9130,
      ...waits,
      ...person('Sam de Vries'),
    },
    {
      key: 'home3',
      sup: 'Voorbeeld Water B.V.',
      no: 'VW-3310',
      date: d(15),
      gross: 3260,
      ...waits,
      ...person('Dhr. Sam de Vries'),
    },
    {
      key: 'shop1',
      sup: 'Example Webshop B.V.',
      no: WEBSHOP_PAID.no,
      date: d(4),
      gross: WEBSHOP_PAID.gross,
      ...waits,
      buyer: { name: 'Voorbeeld Holding B.V.', vatId: 'NL000099987B12' },
      routing: conflict,
    },
    {
      key: 'shop2',
      sup: 'Example Webshop B.V.',
      no: 'EW-517',
      date: d(17),
      gross: 4999,
      ...waits,
      buyer: { name: null, vatId: null },
      routing: {
        decision: 'ask',
        rule: null,
        evidence: [],
        candidates: [HOLD, TRADE],
        reason: 'no_evidence',
      },
    },
  ];
}

/**
 * Adds the documents to a seeded world, last month's as the rest, and the webshop's payment to Trading's statement:
 * To do knows it as that invoice's one payment.
 */
export function seedWhichBusiness(world: World, now: number): void {
  if (world.admins.length === 0) return;
  const last = addMonths(monthOf(new Date(now).toISOString().slice(0, 10)), -1);
  const d = (n: number) => dayOf(last, n);
  for (const seed of whichBusinessSeeds(d)) addDossier(world, seed);
  const statement = world.statements.find((s) => s.administrationId === TRADE);
  if (!statement) return;
  world.lines.push({
    id: 'fbn_fxwebshop',
    administrationId: TRADE,
    bankAccountId: statement.bankAccountId,
    statementId: statement.id,
    bookingDate: d(WEBSHOP_PAID.payDay),
    valueDate: d(WEBSHOP_PAID.payDay),
    amount: -WEBSHOP_PAID.gross,
    currency: 'EUR',
    counterpartyName: 'Example Webshop B.V.',
    counterpartyIban: null,
    description: WEBSHOP_PAID.no,
    endToEndId: null,
    status: 'new',
    proposalId: null,
  });
  statement.lineCount += 1;
  statement.linesInFile = (statement.linesInFile ?? statement.lineCount - 1) + 1;
  statement.closingBalance -= WEBSHOP_PAID.gross;
}

/** What waits as nobody answered it yet, in core's shape, oldest first. */
function waiting(world: World) {
  return world.dossiers
    .filter(fixtureWaitsForBusiness)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map((d) => ({
      dossier: d,
      dossierId: d.id,
      counterpartyId: supplierOf(d),
      buyer: {
        name: d.fields.buyer.name,
        vatId: d.fields.buyer.vatId,
        registrationId: d.fields.buyer.registrationId,
        address: d.fields.buyer.address,
      },
    }));
}

/** To do's `businessGroups`, each invoice with the business whose account paid it when To do knows. */
export function fixtureBusinessGroups(
  world: World,
  paidFrom: (d: FinanceDossier) => string | null,
): FinanceBusinessGroup[] {
  return whichBusinessGroups(waiting(world), world.admins)
    .slice(0, FINANCE_BUSINESS_GROUPS_MAX)
    .map((g) => {
      const name = groupName(
        g.members.map(({ dossier: d }) =>
          g.by === 'addressee' ? d.fields.buyer.name : d.fields.supplier.name,
        ),
      );
      return {
        by: g.by,
        key: g.key,
        name: name ?? null,
        dossiers: g.members.slice(0, FINANCE_BUSINESS_GROUP_MAX).map(({ dossier: d }) => ({
          id: d.id,
          version: d.version,
          counterpartyId: supplierOf(d),
          supplierName: d.fields.supplier.name,
          invoiceNumber: d.fields.invoiceNumber,
          issueDate: d.fields.issueDate,
          totalGross: d.fields.totalGross,
          currency: d.fields.currency,
          paidFromAdministrationId: paidFrom(d),
        })),
        waiting: g.members.length,
      };
    });
}

/**
 * A group's answer: each listed one that is still as shown and still in the group answered as `answerOne` answers one,
 * oldest first; the supplier marked private only when none of its own wait any more. Null for a business that isn't one.
 */
export function fixtureAnswerGroup(
  world: World,
  body: FinanceAnswerGroupBody,
  answerOne: (d: FinanceDossier, answer: FinanceSameSupplierAnswer) => void,
  admins: readonly FinanceAdministration[] = world.admins,
): FinanceAnswerGroupDone | null {
  const { answer } = body;
  if (answer.to === 'business' && !admins.some((a) => a.id === answer.administrationId)) return null;
  const shown = new Map(body.dossiers.map((d) => [d.id, d.version]));
  const supplier = body.by === 'supplier' && body.key.startsWith('supplier:') ? body.key.slice(9) : null;
  const inGroup = (d: FinanceDossier) =>
    body.by === 'addressee'
      ? addresseeGroupKey(d.fields.buyer, admins) === body.key
      : !!supplier && supplierOf(d) === supplier && supplierGroupKey(supplier) === body.key;
  let done = 0;
  for (const { dossier: d } of waiting(world)) {
    if (shown.get(d.id) !== d.version || !inGroup(d)) continue;
    answerOne(d, answer);
    done++;
  }
  const supplierPrivate =
    answer.to === 'private' &&
    !!supplier &&
    done > 0 &&
    !world.dossiers.some(
      (d) =>
        supplierOf(d) === supplier &&
        d.questions.some((q) => q.reason === 'choose_administration' && q.status === 'open'),
    );
  return { done, changed: body.dossiers.length - done, supplierPrivate };
}
