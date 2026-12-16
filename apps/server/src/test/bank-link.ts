/**
 * The bank link's test world (docs/architecture/finance.md, “The bank link”), shared by its integration tests: a
 * business with a bank account and a statement file up to 20 November, a link to Ponto's recorded answers
 * (`fake-ponto.ts`) on a box in the pilot, and ways to read it and look at what it did. Made-up names and IBANs only.
 */
import { writeFile } from 'node:fs/promises';
import { FinanceTodoQuery } from '@whombat/core';
import { and, eq, isNotNull } from 'drizzle-orm';
import { expect } from 'vitest';
import {
  burrowColumns,
  burrows,
  financeBankAccounts,
  financeBankLines,
  financeBankLinks,
  financeBankStatements,
  principals,
} from '../db/schema/index';
import { setBankLinkReach } from '../finance/bank-link/provider';
import { financeBankLinkReaderFor } from '../finance/bank-link/reader';
import { bankLinkView } from '../finance/bank-link/views';
import { financeRunImport } from '../finance/commands/imports';
import { runImport } from '../finance/imports/runner';
import { financeNeedsYou } from '../finance/inbox';
import { financeTodo } from '../finance/todo';
import { financeUploadTarget } from '../finance/uploads';
import { rootAnswer } from '../managed/root-socket';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { FakePonto, type FakePontoAccount, type FakePontoLine } from './fake-ponto';
import type { TestServer } from './harness';
import { sessionFor } from './tokens';

export const BANK_LINK_BASE = '/api/v1/burrows/burrow-hq/finance';
export const AS_OWNER = { burrowId: TEST_BURROW_ID, actorId: IDS.mara };

export interface LinkSetup {
  adminId: string;
  iban: string;
  bankAccountId: string;
  ponto: FakePonto;
  account: FakePontoAccount;
  linkId: string;
  clientId: string;
}

export const line = (
  id: string,
  booked: string,
  amount: string,
  more: Partial<FakePontoLine> = {},
): FakePontoLine => ({ id, booked, amount, ...more });

export const entry = (amount: string, side: 'CRDT' | 'DBIT', day: string, ref: string, info: string) => `
      <Ntry>
        <Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>${side}</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>${day}</Dt></BookgDt><ValDt><Dt>${day}</Dt></ValDt>
        <AcctSvcrRef>${ref}</AcctSvcrRef><AddtlNtryInf>${info}</AddtlNtryInf>
      </Ntry>`;

export function camt(
  iban: string,
  id: string,
  days: [string, string],
  balances: [string, string],
  entries: string,
  /**
   * The statement's end time on its last day, as its file writes it (default the day's last second); null for days
   * only (`FrDt`, `ToDt`).
   */
  endsAt: string | null = '23:59:59',
): Buffer {
  const range =
    endsAt === null
      ? `<FrDt>${days[0]}</FrDt><ToDt>${days[1]}</ToDt>`
      : `<FrDtTm>${days[0]}T00:00:00</FrDtTm><ToDtTm>${days[1]}T${endsAt}</ToDtTm>`;
  const balance = (code: string, amount: string) =>
    `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>`;
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt>
  <GrpHdr><MsgId>${id}-MSG</MsgId><CreDtTm>${days[1]}T06:00:00</CreDtTm></GrpHdr>
  <Stmt>
    <Id>${id}</Id>
    <FrToDt>${range}</FrToDt>
    <Acct><Id><IBAN>${iban}</IBAN></Id><Ccy>EUR</Ccy></Acct>
    ${balance('OPBD', balances[0])}
    ${balance('CLBD', balances[1])}
    ${entries}
  </Stmt>
</BkToCstmrStmt></Document>`);
}

/** The world for one test file's server. */
export function bankLinkWorld(t: TestServer) {
  let owner = '';
  let ibans = 0;

  const call = (method: string, path: string, payload?: unknown, cookie = owner) =>
    t.api.inject({
      method,
      url: `${BANK_LINK_BASE}${path}`,
      headers: { cookie },
      ...(payload === undefined ? {} : { payload }),
    });

  /** Signs the owner in, turns Finance on and puts the box in the bank link's pilot. */
  async function start(): Promise<void> {
    owner = (await sessionFor(t.services, IDS.mara)).cookie;
    expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
    await pilot(true);
  }

  async function pilot(on: boolean): Promise<void> {
    const answer = await rootAnswer(
      t.services,
      'POST',
      `/finance/bank-links/pilot?burrowId=${TEST_BURROW_ID}`,
      {
        on,
      },
    );
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  }

  /** A made-up Dutch IBAN with a valid check, new for each call. */
  function nextIban(): string {
    const bban = `VOOR${String(1_000 + ++ibans).padStart(10, '0')}`;
    const digits = [...`${bban}NL00`].map((c) => Number.parseInt(c, 36)).join('');
    return `NL${String(98 - Number(BigInt(digits) % 97n)).padStart(2, '0')}${bban}`;
  }

  async function administration(name: string): Promise<string> {
    const made = await call('POST', '/administrations', {
      name,
      legalName: `${name} Voorbeeld B.V.`,
      legalForm: 'B.V.',
      country: 'NL',
      registrationId: null,
      vatId: null,
      vatTaxNumber: null,
      tradeNames: [],
      addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
      formerNames: [],
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2026-01-01',
      vatPeriod: 'quarter',
      officialFiler: 'accountant',
      officialFilerNote: null,
    });
    expect(made.statusCode, made.body).toBe(201);
    return made.json().administration.id;
  }

  /** A bank account of the business, added at `createdAt` (by default before the tests' days, whenever they run). */
  async function bankAccount(
    adminId: string,
    iban: string,
    createdAt = '2026-11-01T00:00:00.000Z',
  ): Promise<string> {
    const res = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
      iban,
      name: `Rekening ${iban.slice(-4)}`,
      accountCode: '1100',
    });
    expect(res.statusCode, res.body).toBe(200);
    const id: string = res.json().bankAccount.id;
    await t.services.db
      .update(financeBankAccounts)
      .set({ createdAt: new Date(createdAt) })
      .where(eq(financeBankAccounts.id, id));
    return id;
  }

  async function upload(name: string, bytes: Buffer): Promise<string> {
    const reserved = await call('POST', '/document-uploads', { name, size: bytes.length, purpose: 'import' });
    expect(reserved.statusCode, reserved.body).toBe(201);
    const [burrow] = await t.services.db
      .select(burrowColumns)
      .from(burrows)
      .where(eq(burrows.id, TEST_BURROW_ID));
    const [person] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
    if (!burrow || !person) throw new Error('seed');
    const target = await financeUploadTarget(
      t.services,
      { burrow, principal: person },
      reserved.json().upload.id,
      { size: bytes.length },
    );
    await writeFile(target.path, bytes);
    return (await target.complete(undefined)).document.id;
  }

  /** A statement file's preview: its import, with what keeps it from running. */
  async function previewCamt(adminId: string, bytes: Buffer) {
    const res = await call('POST', '/imports', {
      administrationId: adminId,
      kind: 'camt053',
      documentId: await upload('statement.xml', bytes),
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().import as { id: string; preview: { problems: { code: string; blocking: boolean }[] } };
  }

  async function importCamt(adminId: string, bytes: Buffer): Promise<string> {
    const imp = await previewCamt(adminId, bytes);
    expect(imp.preview.problems.filter((p) => p.blocking)).toEqual([]);
    await t.services.pipeline.commit(financeRunImport, { importId: imp.id, start: false }, AS_OWNER);
    expect(await runImport(t.services, TEST_BURROW_ID, imp.id)).toBe('done');
    return imp.id;
  }

  const statementsOf = async (bankAccountId: string) =>
    (
      await t.services.db
        .select({
          ref: financeBankStatements.statementRef,
          opening: financeBankStatements.openingBalance,
          closing: financeBankStatements.closingBalance,
        })
        .from(financeBankStatements)
        .where(eq(financeBankStatements.bankAccountId, bankAccountId))
        .orderBy(financeBankStatements.fromDate)
    ).map((s) => [s.ref, s.opening, s.closing]);

  const linkLines = async (bankAccountId: string) =>
    (
      await t.services.db
        .select({ id: financeBankLines.providerTxId })
        .from(financeBankLines)
        .where(
          and(eq(financeBankLines.bankAccountId, bankAccountId), isNotNull(financeBankLines.providerTxId)),
        )
    )
      .map((l) => l.id)
      .sort();

  /** Makes a link for a business's account with credentials of its own; the box's earlier test links go first. */
  async function link(ponto: FakePonto): Promise<{ linkId: string; clientId: string }> {
    await t.services.db.delete(financeBankLinks).where(eq(financeBankLinks.burrowId, TEST_BURROW_ID));
    const n = String(++ibans).padStart(4, '0');
    const clientId = `client-${n}`;
    ponto.clients.set(clientId, `secret-${n}`);
    setBankLinkReach(t.services, { fetch: ponto.fetch, base: ponto.base });
    const res = await call('PUT', '/bank-links', {
      provider: 'ponto',
      clientId,
      clientSecret: `secret-${n}`,
    });
    expect(res.statusCode, res.body).toBe(200);
    return { linkId: res.json().id, clientId };
  }

  /**
   * A business whose books hold a statement up to 20 November (closing at €1,000.00, unless `statement` is false), and
   * a link to its bank whose account Ponto last fetched on the morning of 30 November.
   */
  async function setup(
    name: string,
    account: Partial<FakePontoAccount> = {},
    { statement = true }: { statement?: boolean } = {},
  ): Promise<LinkSetup> {
    const adminId = await administration(name);
    const iban = nextIban();
    const bankAccountId = await bankAccount(adminId, iban);
    if (statement)
      await importCamt(
        adminId,
        camt(
          iban,
          `${name}-NOV`,
          ['2026-11-20', '2026-11-20'],
          ['900.00', '1000.00'],
          entry('100.00', 'CRDT', '2026-11-20', `${name}-1`, 'Start'),
        ),
      );
    const ponto = new FakePonto();
    const made = ponto.account({
      id: `acc-${ibans}`,
      iban,
      balance: '1000.00',
      synchronizedAt: '2026-11-30T07:31:00.000Z',
      ...account,
    });
    const { linkId, clientId } = await link(ponto);
    return { adminId, iban, bankAccountId, ponto, account: made, linkId, clientId };
  }

  const read = (s: LinkSetup, at: string) =>
    financeBankLinkReaderFor(t.services).readLink(s.linkId, new Date(at));

  const accountOf = async (s: LinkSetup, at: string, bankAccountId = s.bankAccountId) =>
    (await bankLinkView(t.services.db, TEST_BURROW_ID, s.linkId, new Date(at)))?.accounts.find(
      (a) => a.bankAccountId === bankAccountId,
    );

  const todoLinks = async (adminId: string, at: string, minor?: number) =>
    (
      await financeTodo(
        t.services.db,
        TEST_BURROW_ID,
        FinanceTodoQuery.parse({ administrationId: adminId }),
        minor,
        true,
        undefined,
        new Date(at),
      )
    ).bankLinks;

  /** Why a read last waited for an account, as support's report shows it. */
  const waitOf = async (s: LinkSetup, bankAccountId = s.bankAccountId) => {
    const answer = await rootAnswer(t.services, 'GET', `/finance/bank-links?burrowId=${TEST_BURROW_ID}`, {});
    const body = answer.body as {
      links: { id: string; accounts: { bankAccountId: string | null; wait: unknown }[] }[];
    };
    return body.links.find((l) => l.id === s.linkId)?.accounts.find((a) => a.bankAccountId === bankAccountId)
      ?.wait;
  };

  const inboxItem = async (adminId: string, at: string) =>
    (
      await financeNeedsYou({
        db: t.services.db,
        burrowId: TEST_BURROW_ID,
        personId: IDS.mara,
        now: new Date(at),
      })
    ).find((i) => i.ref.id === `${adminId}:bank_link`);

  return {
    call,
    start,
    pilot,
    nextIban,
    administration,
    bankAccount,
    previewCamt,
    importCamt,
    statementsOf,
    linkLines,
    link,
    setup,
    read,
    accountOf,
    todoLinks,
    inboxItem,
    waitOf,
  };
}
