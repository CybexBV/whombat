/**
 * The bank link reading the bank (docs/architecture/finance.md, “The bank link”), against Ponto's recorded answers
 * (`test/fake-ponto.ts`, no network): a settled day comes in as a statement through the import path, and only when an
 * opening the link didn't make and the bank's balance prove it; every page and every line is read; past a consent's end
 * nothing more is asked or written; a feed that stopped says so; a read the owner's new credentials overtook writes
 * nothing; the link starts only after a statement whose import finished, or where the bank's balance proves it.
 * Needs Postgres: the link's days go through the commit pipeline into statements and lines, and the import's guards
 * read the statements stored over each day under the box's lock.
 */
import { readFileSync } from 'node:fs';
import { ImportKind } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { Pipeline } from '../commit/pipeline';
import {
  financeBankLinkAccounts,
  financeBankLinks,
  financeBankStatements,
  financeDocuments,
  financeImports,
} from '../db/schema/index';
import { TEST_BURROW_ID } from '../seed/test-world';
import type { Services } from '../services';
import { AS_OWNER, bankLinkWorld, camt, entry, line } from '../test/bank-link';
import { useTestServer } from '../test/harness';
import { financeArchive } from './archive';
import { statementFingerprint } from './bank/camt';
import { readBankLinkFile } from './bank-link/envelope';
import { setBankLinkReach } from './bank-link/provider';
import { FinanceBankLinkReader } from './bank-link/reader';
import { bankLinkView } from './bank-link/views';
import { financeRunImport } from './commands/imports';
import { runImport } from './imports/runner';

const t = useTestServer({ seed: true, app: true });
const w = bankLinkWorld(t);

beforeAll(() => w.start());

const transactionCalls = (calls: readonly string[]) => calls.filter((c) => c.includes('transactions'));

/** Starts a statement file's import a line at a time and stops it after its first; the rest goes in when called. */
async function firstChunkOnly(adminId: string, bytes: Buffer): Promise<() => Promise<unknown>> {
  const imp = await w.previewCamt(adminId, bytes);
  expect(imp.preview.problems.filter((p) => p.blocking)).toEqual([]);
  await t.services.pipeline.commit(
    financeRunImport,
    { importId: imp.id, chunkRows: 1, start: false },
    AS_OWNER,
  );
  expect(await runImport(t.services, TEST_BURROW_ID, imp.id, { maxChunks: 1 })).toBe('stopped');
  return () => runImport(t.services, TEST_BURROW_ID, imp.id);
}

describe('the bank link', () => {
  it('stores a settled day as a statement through the import path, its original kept apart', async () => {
    const s = await w.setup('Link settles');
    s.ponto.book(
      s.account.id,
      line('tx-a', '2026-11-21', '-10.00'),
      line('tx-b', '2026-11-21', '50.00', { counterpartName: 'Voorbeeldklant B.V.' }),
      line('tx-c', '2026-11-23', '-25.00'),
      line('tx-d', '2026-11-27', '50.00'),
    );
    s.account.balance = '1065.00';
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({
      problem: null,
      statements: 2,
      lines: 3,
    });
    expect(await w.statementsOf(s.bankAccountId)).toEqual([
      ['Link settles-NOV', 90_000, 100_000],
      ['ponto:2026-11-21', 100_000, 104_000],
      ['ponto:2026-11-23', 104_000, 101_500],
    ]);
    // The provider's own id rides in its own field; the line on the 27th waits until its day is settled.
    expect(await w.linkLines(s.bankAccountId)).toEqual(['tx-a', 'tx-b', 'tx-c']);
    expect(await w.accountOf(s, '2026-11-30T09:00:00.000Z')).toMatchObject({
      status: 'current',
      through: '2026-11-25',
      consent: 'ok',
      fetchedAt: '2026-11-30T07:31:00.000Z',
      from: null,
    });

    // The original is Ponto's answer as it came, read again by the link's own reader into the very same statements.
    const [stored] = await t.services.db
      .select({ path: financeDocuments.path, fingerprint: financeBankStatements.fingerprint })
      .from(financeBankStatements)
      .innerJoin(financeDocuments, eq(financeDocuments.id, financeBankStatements.documentId))
      .where(
        and(
          eq(financeBankStatements.bankAccountId, s.bankAccountId),
          eq(financeBankStatements.statementRef, 'ponto:2026-11-21'),
        ),
      );
    const original = readFileSync(`${financeArchive(t.services).root}/${stored?.path}`);
    const envelope = JSON.parse(original.toString('utf8'));
    expect(JSON.parse(envelope.answers.transactions[0]).data.map((d: { id: string }) => d.id)).toContain(
      'tx-a',
    );
    // Whether Ponto's reference counted as the bank's travels with the file.
    expect(envelope.statements.referenceIsBanks).toBe(false);
    expect(readBankLinkFile(original)?.statements.map(statementFingerprint)).toContain(stored?.fingerprint);

    // It writes no import: the Imports list holds only files the owner imported, each one a kind the runtime before
    // this one reads too.
    const rows = await t.services.db
      .select({ kind: financeImports.kind })
      .from(financeImports)
      .where(eq(financeImports.burrowId, TEST_BURROW_ID));
    for (const r of rows) expect(ImportKind.options).toContain(r.kind);
    const imports = await w.call('GET', `/imports?administrationId=${s.adminId}`);
    expect(imports.json().imports.map((i: { kind: string }) => i.kind)).toEqual(['camt053']);
    const [row] = await t.services.db
      .select()
      .from(financeBankLinks)
      .where(eq(financeBankLinks.id, s.linkId));
    expect(JSON.stringify(row)).not.toContain(`secret-${s.clientId.slice(-4)}`);
    expect(
      (await w.call('GET', '/bank-links')).json().links.find((l: { id: string }) => l.id === s.linkId),
    ).toMatchObject({ clientIdEnd: s.clientId.slice(-4), lastStored: { statements: 2, lines: 3 } });

    // Read again, it stores nothing twice; the bank is never asked to fetch.
    expect(await w.read(s, '2026-11-30T15:00:00.000Z')).toMatchObject({ statements: 0, lines: 0 });
    expect(await w.accountOf(s, '2026-11-30T15:00:00.000Z')).toMatchObject({
      status: 'current',
      through: '2026-11-25',
    });
    expect(s.ponto.calls.every((c) => c.startsWith('GET ') || c.includes('/oauth2/token'))).toBe(true);
    expect(s.ponto.calls.some((c) => c.includes('synchronizations'))).toBe(false);
  });

  it('puts a line the bank books late into its own day while that day is open', async () => {
    const s = await w.setup('Link late line');
    s.ponto.book(s.account.id, line('tx-a', '2026-11-21', '20.00'));
    s.account.balance = '1020.00';
    await w.read(s, '2026-11-30T09:00:00.000Z');
    // Two days on, the bank booked a line on the 26th late: that day wasn't settled yet, so it goes in with its day.
    s.ponto.book(s.account.id, line('tx-late', '2026-11-26', '-5.00'));
    s.account.balance = '1015.00';
    s.account.synchronizedAt = '2026-12-02T07:31:00.000Z';
    expect(await w.read(s, '2026-12-02T09:00:00.000Z')).toMatchObject({ statements: 1, lines: 1 });
    expect(await w.statementsOf(s.bankAccountId)).toEqual([
      ['Link late line-NOV', 90_000, 100_000],
      ['ponto:2026-11-21', 100_000, 102_000],
      ['ponto:2026-11-26', 102_000, 101_500],
    ]);
  });

  it('stores nothing when the balance doesn’t add up, and says so after a day', async () => {
    const s = await w.setup('Link mismatch');
    s.ponto.book(s.account.id, line('tx-a', '2026-11-21', '40.00'));
    s.account.balance = '1040.01';
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ statements: 0, lines: 0 });
    expect(await w.statementsOf(s.bankAccountId)).toHaveLength(1);
    expect(await w.accountOf(s, '2026-11-30T09:00:00.000Z')).toMatchObject({
      status: 'behind',
      behind: 'balance',
    });
    // A read or two may well catch up: nothing is said within the day.
    expect(await w.todoLinks(s.adminId, '2026-11-30T12:00:00.000Z')).toEqual([]);
    expect(await w.inboxItem(s.adminId, '2026-11-30T12:00:00.000Z')).toBeUndefined();
    const [need] = (await w.todoLinks(s.adminId, '2026-12-01T12:00:00.000Z')) ?? [];
    expect(need?.behind).toEqual([
      {
        bankAccountId: s.bankAccountId,
        administrationId: s.adminId,
        iban: s.iban,
        name: expect.any(String),
        behind: 'balance',
        through: null,
      },
    ]);
    const item = await w.inboxItem(s.adminId, '2026-12-01T12:00:00.000Z');
    expect(item?.href).toBe(`/finance/todo?admin=${s.adminId}&only=bank`);
    expect(`${item?.title} ${item?.body}`).not.toContain(s.iban);
    // The bank's balance agrees again (the missing line came in): the day goes in and the account is current.
    s.account.balance = '1040.00';
    expect(await w.read(s, '2026-11-30T15:00:00.000Z')).toMatchObject({ statements: 1, lines: 1 });
    expect(await w.accountOf(s, '2026-12-01T12:00:00.000Z')).toMatchObject({ status: 'current' });
    expect(await w.inboxItem(s.adminId, '2026-12-01T12:00:00.000Z')).toBeUndefined();
  });

  it('reads the days a box that was off for a week missed', async () => {
    const s = await w.setup('Link week off');
    s.ponto.book(s.account.id, line('tx-21', '2026-11-21', '10.00'));
    s.account.balance = '1010.00';
    await w.read(s, '2026-11-30T09:00:00.000Z');
    const days = ['2026-11-26', '2026-11-28', '2026-11-30', '2026-12-02', '2026-12-04', '2026-12-06'];
    s.ponto.book(s.account.id, ...days.map((d, i) => line(`tx-w${i}`, d, '1.00')));
    s.account.balance = '1016.00';
    s.account.synchronizedAt = '2026-12-08T07:31:00.000Z';
    expect(await w.read(s, '2026-12-08T09:00:00.000Z')).toMatchObject({ statements: 4, lines: 4 });
    expect((await w.statementsOf(s.bankAccountId)).map(([ref]) => ref)).toEqual([
      'Link week off-NOV',
      'ponto:2026-11-21',
      'ponto:2026-11-26',
      'ponto:2026-11-28',
      'ponto:2026-11-30',
      'ponto:2026-12-02',
    ]);
    expect(await w.accountOf(s, '2026-12-08T09:00:00.000Z')).toMatchObject({ through: '2026-12-03' });
  });

  it('reads every page in whatever order Ponto lists them, and counts a line it can’t name as unread', async () => {
    const s = await w.setup('Link pages');
    const days = ['2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25'];
    // A €5 debit and its refund on a later page change neither the balance nor anything else but the lines.
    s.ponto.book(
      s.account.id,
      ...days.map((d, i) => line(`tx-p${i}`, d, '2.00')),
      line('tx-debit', '2026-11-22', '-5.00'),
      line('tx-refund', '2026-11-24', '5.00'),
    );
    s.account.balance = '1010.00';
    s.ponto.pageSize = 2;
    s.ponto.order = 'mixed';
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ lines: 7 });
    expect(await w.linkLines(s.bankAccountId)).toEqual([
      'tx-debit',
      'tx-p0',
      'tx-p1',
      'tx-p2',
      'tx-p3',
      'tx-p4',
      'tx-refund',
    ]);

    const t2 = await w.setup('Link unnamed', { nameless: 1 });
    t2.ponto.book(t2.account.id, line('tx-1', '2026-11-22', '5.00'));
    t2.account.balance = '1005.00';
    t2.ponto.order = 'oldest';
    expect(await w.read(t2, '2026-11-30T09:00:00.000Z')).toMatchObject({ statements: 0, lines: 0 });
    expect(await w.accountOf(t2, '2026-11-30T09:00:00.000Z')).toMatchObject({
      status: 'behind',
      behind: 'unreadable',
    });
  });

  it('never joins after a statement that ends at noon, whose afternoon it would leave out', async () => {
    const s = await w.setup('Link noon', {}, { statement: false });
    await w.importCamt(
      s.adminId,
      camt(
        s.iban,
        'Link noon-NOV',
        ['2026-11-21', '2026-11-24'],
        ['990.00', '1000.00'],
        entry('10.00', 'CRDT', '2026-11-24', 'NOON-1', 'Ochtend'),
        '12:00:00+01:00',
      ),
    );
    // That afternoon a €5 debit and its refund: the balance stays €1,000, and the 25th on would add up without them.
    s.ponto.book(
      s.account.id,
      line('tx-debit', '2026-11-24T13:00:00.000Z', '-5.00'),
      line('tx-refund', '2026-11-24T15:00:00.000Z', '5.00'),
    );
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ statements: 0, lines: 0 });
    expect(await w.accountOf(s, '2026-11-30T09:00:00.000Z')).toMatchObject({
      status: 'behind',
      behind: 'partial',
      through: null,
    });

    // A file that ends at 23:59:00 leaves the last minute out, where a €5 debit and its refund fell.
    const m = await w.setup('Link last minute', {}, { statement: false });
    await w.importCamt(
      m.adminId,
      camt(
        m.iban,
        'Link last minute-NOV',
        ['2026-11-21', '2026-11-24'],
        ['990.00', '1000.00'],
        entry('10.00', 'CRDT', '2026-11-24', 'MIN-1', 'Avond'),
        '23:59:00+01:00',
      ),
    );
    m.ponto.book(
      m.account.id,
      line('tx-debit', '2026-11-24T22:59:15.000Z', '-5.00'),
      line('tx-refund', '2026-11-24T22:59:45.000Z', '5.00'),
    );
    expect(await w.read(m, '2026-11-30T09:00:00.000Z')).toMatchObject({ statements: 0, lines: 0 });
    expect(await w.accountOf(m, '2026-11-30T09:00:00.000Z')).toMatchObject({
      status: 'behind',
      behind: 'partial',
    });

    // An end written without a zone is the clock in Brussels: 23:30 leaves the last half hour out. One written with
    // the zone at the day's last second covers it.
    const ends = async (name: string, endsAt: string) => {
      const e = await w.setup(name, {}, { statement: false });
      await w.importCamt(
        e.adminId,
        camt(
          e.iban,
          `${name}-NOV`,
          ['2026-11-21', '2026-11-24'],
          ['990.00', '1000.00'],
          entry('10.00', 'CRDT', '2026-11-24', `${name}-1`, 'Avond'),
          endsAt,
        ),
      );
      e.ponto.book(
        e.account.id,
        line('tx-debit', '2026-11-24T22:40:00.000Z', '-5.00'),
        line('tx-refund', '2026-11-24T22:50:00.000Z', '5.00'),
      );
      await w.read(e, '2026-11-30T09:00:00.000Z');
      return w.accountOf(e, '2026-11-30T09:00:00.000Z');
    };
    expect(await ends('Link local end', '23:30:00')).toMatchObject({ status: 'behind', behind: 'partial' });
    expect(await ends('Link zoned end', '23:59:59+01:00')).toMatchObject({
      status: 'current',
      through: '2026-11-25',
    });
  });

  it('reads an end stored before how it was written was kept as whole at the day’s last second, and a repeat says how', async () => {
    const older = async (name: string, endsAt: string) => {
      const e = await w.setup(name, {}, { statement: false });
      const bytes = camt(
        e.iban,
        `${name}-NOV`,
        ['2026-11-21', '2026-11-24'],
        ['990.00', '1000.00'],
        entry('10.00', 'CRDT', '2026-11-24', `${name}-1`, 'Avond'),
        endsAt,
      );
      await w.importCamt(e.adminId, bytes);
      // As a statement imported before the release that keeps how its end was written.
      await t.services.db
        .update(financeBankStatements)
        .set({ toAtLocal: null })
        .where(eq(financeBankStatements.bankAccountId, e.bankAccountId));
      await w.read(e, '2026-11-30T09:00:00.000Z');
      return { e, bytes, view: await w.accountOf(e, '2026-11-30T09:00:00.000Z') };
    };
    const local = async (bankAccountId: string) =>
      (
        await t.services.db
          .select({ local: financeBankStatements.toAtLocal })
          .from(financeBankStatements)
          .where(eq(financeBankStatements.bankAccountId, bankAccountId))
      ).map((r) => r.local);
    // 23:59:59+01:00 is the day's last second in Brussels; noon stops partway, read either way.
    const zoned = await older('Link older zoned', '23:59:59+01:00');
    expect(zoned.view).toMatchObject({ status: 'current', through: '2026-11-25' });
    const noon = await older('Link older noon', '12:00:00+01:00');
    expect(noon.view).toMatchObject({ status: 'behind', behind: 'partial' });
    // The same statement exported again an hour later says its end was written with a zone.
    await w.importCamt(
      noon.e.adminId,
      Buffer.from(noon.bytes.toString().replace('T06:00:00</CreDtTm>', 'T07:00:00</CreDtTm>')),
    );
    expect(await local(noon.e.bankAccountId)).toEqual([false]);
  });

  it('takes the day after a file that ends at the midnight starting the last day it names', async () => {
    const s = await w.setup(
      'Link midnight',
      { synchronizedAt: '2026-12-06T07:31:00.000Z' },
      { statement: false },
    );
    // `ToDtTm` 2026-12-01T00:00:00+01:00: the file ends with 30 November, so 1 December is the link's.
    await w.importCamt(
      s.adminId,
      camt(
        s.iban,
        'Link midnight-NOV',
        ['2026-11-21', '2026-12-01'],
        ['990.00', '1000.00'],
        entry('10.00', 'CRDT', '2026-11-30', 'MN-1', 'November'),
        '00:00:00+01:00',
      ),
    );
    s.ponto.book(s.account.id, line('tx-dec', '2026-12-01', '-20.00'));
    s.account.balance = '980.00';
    expect(await w.read(s, '2026-12-06T09:00:00.000Z')).toMatchObject({ problem: null, lines: 1 });
    expect(await w.linkLines(s.bankAccountId)).toEqual(['tx-dec']);
    expect(await w.accountOf(s, '2026-12-06T09:00:00.000Z')).toMatchObject({
      status: 'current',
      through: '2026-12-01',
    });
  });

  it('stores no link day after a file whose end a repeat import gave between the read and the store', async () => {
    const s = await w.setup('Link end came in', {}, { statement: false });
    const file = (endsAt: string | null) =>
      camt(
        s.iban,
        'Link end came in-NOV',
        ['2026-11-21', '2026-11-24'],
        ['990.00', '1000.00'],
        entry('10.00', 'CRDT', '2026-11-24', 'EC-1', 'Ochtend'),
        endsAt,
      );
    await w.importCamt(s.adminId, file(null));
    // A €5 debit and its refund that afternoon, which a file ending at noon leaves to nobody; €20 on the 25th.
    s.ponto.book(
      s.account.id,
      line('tx-debit', '2026-11-24T13:00:00.000Z', '-5.00'),
      line('tx-refund', '2026-11-24T15:00:00.000Z', '5.00'),
      line('tx-25', '2026-11-25', '20.00'),
    );
    s.account.balance = '1020.00';
    // While the link stores the 25th, the same statement comes in again, now saying it ends at noon.
    const pipeline = Object.create(t.services.pipeline) as typeof t.services.pipeline;
    pipeline.commit = (async (cmd: { name: string }, ...rest: unknown[]) => {
      if (cmd.name === 'finance_bank_link_store') await w.importCamt(s.adminId, file('12:00:00+01:00'));
      return (t.services.pipeline.commit as (...a: unknown[]) => unknown).call(
        t.services.pipeline,
        cmd,
        ...rest,
      );
    }) as typeof pipeline.commit;
    const services = { ...t.services, pipeline } as Services;
    setBankLinkReach(services, { fetch: s.ponto.fetch, base: s.ponto.base });
    expect(
      await new FinanceBankLinkReader(services).readLink(s.linkId, new Date('2026-11-30T09:00:00.000Z')),
    ).toMatchObject({ statements: 0, lines: 0 });
    expect(await w.linkLines(s.bankAccountId)).toEqual([]);
    expect(await w.waitOf(s)).toMatchObject({ reason: 'moved' });
    // The next read sees where the file ends.
    await w.read(s, '2026-11-30T10:00:00.000Z');
    expect(await w.accountOf(s, '2026-11-30T10:00:00.000Z')).toMatchObject({
      status: 'behind',
      behind: 'partial',
    });
  });

  it('weighs the balance only at its own time, and never lines whose pages Ponto fetched again while read', async () => {
    // Both of Ponto's fetches say 07:31, but the balance is from 06:45, before a €10 booked at 07:00.
    const s = await w.setup(
      'Link lagging balance',
      { balanceAt: '2026-11-30T06:45:00.000Z' },
      { statement: false },
    );
    s.ponto.book(s.account.id, line('tx-a', '2026-11-30T07:00:00.000Z', '10.00'));
    await w.read(s, '2026-11-30T09:00:00.000Z');
    expect(await w.accountOf(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ through: null, from: null });
    // The balance's time caught up with the line: the 25th's €1,000 is proved, and the link starts after it.
    s.account.balanceAt = '2026-11-30T07:31:00.000Z';
    s.account.balance = '1010.00';
    await w.read(s, '2026-11-30T15:00:00.000Z');
    expect(await w.accountOf(s, '2026-11-30T15:00:00.000Z')).toMatchObject({ from: '2026-11-26' });

    // The other way round: the balance of 07:30 counts a €10 credit of 07:15 that the lines fetched at 07:00 lack.
    const a = await w.setup(
      'Link lines before balance',
      { linesSynchronizedAt: '2026-11-30T07:00:00.000Z', balanceAt: '2026-11-30T07:30:00.000Z' },
      { statement: false },
    );
    a.account.balance = '1010.00';
    await w.read(a, '2026-11-30T09:00:00.000Z');
    expect(await w.accountOf(a, '2026-11-30T09:00:00.000Z')).toMatchObject({ through: null, from: null });

    // Ponto fetches again between two pages of the lines: nothing is weighed until a read sees one fetch.
    const p = await w.setup('Link pages moved');
    p.ponto.book(p.account.id, line('tx-1', '2026-11-21', '5.00'), line('tx-2', '2026-11-22', '5.00'));
    p.account.balance = '1010.00';
    p.ponto.pageSize = 1;
    p.ponto.onCall = (url) => {
      if (url.includes('page%5Bafter%5D')) p.account.linesSynchronizedAt = '2026-11-30T07:45:00.000Z';
    };
    expect(await w.read(p, '2026-11-30T09:00:00.000Z')).toMatchObject({ lines: 0 });
    expect(await w.waitOf(p)).toMatchObject({ reason: 'page_time' });
    p.ponto.onCall = null;
    expect(await w.read(p, '2026-11-30T15:00:00.000Z')).toMatchObject({ lines: 2 });
  });

  it('proves nothing while a bank not known to count its pending lines holds one', async () => {
    // €1,000 in the books and €1,030 booked at the bank, whose balance says €1,020 because it counts a pending €10
    // debit; Ponto gives €20 of the €30.
    const s = await w.setup('Link signed pending');
    s.ponto.book(s.account.id, line('tx-a', '2026-11-21', '20.00'));
    s.ponto.pending.set(s.account.id, [line('tx-p', '2026-11-29', '-10.00')]);
    s.account.balance = '1020.00';
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ statements: 0, lines: 0 });
    expect(await w.accountOf(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ through: null });
    // Support sees why it waits, and since when.
    expect(await w.waitOf(s)).toEqual({ reason: 'pending', at: '2026-11-30T09:00:00.000Z' });
  });

  it('weighs no balance against lines Ponto fetched at another time', async () => {
    const s = await w.setup('Link apart', { linesSynchronizedAt: '2026-11-30T01:31:00.000Z' });
    s.ponto.book(s.account.id, line('tx-1', '2026-11-22', '5.00'));
    // The balance is from 07:31, with a line the lines' fetch at 01:31 didn't have yet: nothing is weighed.
    s.account.balance = '1005.00';
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ statements: 0, lines: 0 });
    expect(await w.accountOf(s, '2026-11-30T09:00:00.000Z')).toMatchObject({
      status: 'current',
      through: null,
    });
    // Support sees how far apart they were: the lines six hours before the balance.
    expect(await w.waitOf(s)).toEqual({
      reason: 'cutoff',
      gapMinutes: -360,
      at: '2026-11-30T09:00:00.000Z',
    });
    // One run again: the day goes in, and the last wait stays for support with its time.
    s.account.linesSynchronizedAt = '2026-11-30T07:32:00.000Z';
    expect(await w.read(s, '2026-11-30T15:00:00.000Z')).toMatchObject({ statements: 1, lines: 1 });
    expect(await w.waitOf(s)).toMatchObject({ reason: 'cutoff', at: '2026-11-30T09:00:00.000Z' });
  });

  it('stops at the consent’s end: no more lines asked for, nothing written, and the owner asked to renew', async () => {
    const s = await w.setup('Link consent', { consentEndsAt: '2026-12-10T09:00:00.000Z' });
    // From 15 days before its end, To do and the Inbox say it ends soon.
    await w.read(s, '2026-11-30T09:00:00.000Z');
    expect((await w.todoLinks(s.adminId, '2026-11-30T09:00:00.000Z'))?.[0]).toMatchObject({
      consent: 'ending',
      consentEndsAt: '2026-12-10T09:00:00.000Z',
    });
    // It ended: Ponto's fetches fail, its last good one stays the morning of 3 December.
    s.ponto.book(s.account.id, line('tx-a', '2026-11-27', '7.00'), line('tx-b', '2026-12-01', '3.00'));
    s.account.balance = '1010.00';
    s.account.synchronizedAt = '2026-12-03T07:31:00.000Z';
    s.account.syncErrors = ['authorizationExpired'];
    s.account.consentEndsAt = '2026-12-03T09:00:00.000Z';
    s.ponto.calls.length = 0;
    expect(await w.read(s, '2026-12-12T09:00:00.000Z')).toMatchObject({ statements: 0, lines: 0 });
    expect(transactionCalls(s.ponto.calls)).toEqual([]);
    expect(await w.linkLines(s.bankAccountId)).toEqual([]);
    expect(await w.statementsOf(s.bankAccountId)).toHaveLength(1);
    expect(await w.accountOf(s, '2026-12-12T09:00:00.000Z')).toMatchObject({
      status: 'behind',
      behind: 'consent',
      consent: 'ended',
      through: '2026-11-25',
    });
    expect((await w.todoLinks(s.adminId, '2026-12-12T09:00:00.000Z'))?.[0]).toMatchObject({
      consent: 'ended',
      consentEndsAt: '2026-12-03T09:00:00.000Z',
      behind: [],
    });
    const item = await w.inboxItem(s.adminId, '2026-12-12T09:00:00.000Z');
    expect(item?.severity).toBe('warn');
    expect(Date.parse(item?.at ?? '')).toBeLessThanOrEqual(Date.parse('2026-12-12T09:00:00.000Z'));
  });

  it('says a consent the bank ended early ended without a date, and takes Ponto’s word on the lines too', async () => {
    const s = await w.setup('Link ended early');
    // The account's details still name May as the end, but Ponto's fetch of the lines failed on the authorisation.
    s.account.linesSyncErrors = ['authorizationRevoked'];
    s.ponto.book(s.account.id, line('tx-1', '2026-11-22', '5.00'));
    s.account.balance = '1005.00';
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ statements: 0, lines: 0 });
    expect(await w.accountOf(s, '2026-11-30T09:00:00.000Z')).toMatchObject({
      status: 'behind',
      behind: 'consent',
      consent: 'ended',
      consentEndsAt: '2027-05-01T09:00:00.000Z',
    });
    // A later read asks for no lines: the consent ended.
    s.ponto.calls.length = 0;
    await w.read(s, '2026-11-30T15:00:00.000Z');
    expect(transactionCalls(s.ponto.calls)).toEqual([]);
    expect((await w.todoLinks(s.adminId, '2026-11-30T15:00:00.000Z'))?.[0]).toMatchObject({
      consent: 'ended',
      consentEndsAt: null,
    });
    const item = await w.inboxItem(s.adminId, '2026-11-30T15:00:00.000Z');
    expect(Date.parse(item?.at ?? '')).toBeLessThanOrEqual(Date.parse('2026-11-30T15:00:00.000Z'));
  });

  it('reads a consent renewed without a date again, and one passing authorisation error locks nothing', async () => {
    const s = await w.setup('Link renewed', {
      consentEndsAt: null,
      linesSyncErrors: ['authorizationInvalid'],
    });
    s.ponto.book(s.account.id, line('tx-1', '2026-11-22', '5.00'));
    s.account.balance = '1005.00';
    await w.read(s, '2026-11-30T09:00:00.000Z');
    expect(await w.accountOf(s, '2026-11-30T09:00:00.000Z')).toMatchObject({
      behind: 'consent',
      consent: 'ended',
    });
    // The owner renews it in Ponto, which still gives no end; Ponto's next run fetches the account and its lines.
    s.account.linesSyncErrors = undefined;
    s.account.synchronizedAt = '2026-11-30T13:31:00.000Z';
    expect(await w.read(s, '2026-11-30T15:00:00.000Z')).toMatchObject({ lines: 1 });
    expect(await w.accountOf(s, '2026-11-30T15:00:00.000Z')).toMatchObject({
      status: 'current',
      consent: 'unknown',
      through: '2026-11-25',
    });
  });

  it('keeps a consent found ended though the rest of the read fails, and leaves the accounts it didn’t reach', async () => {
    const s = await w.setup('Link revoked outage');
    const second = w.nextIban();
    const secondAccount = await w.bankAccount(s.adminId, second);
    await w.importCamt(
      s.adminId,
      camt(
        second,
        'Link revoked outage-2',
        ['2026-11-20', '2026-11-20'],
        ['0.00', '10.00'],
        entry('10.00', 'CRDT', '2026-11-20', 'RO-1', 'Start'),
      ),
    );
    s.ponto.account({
      id: 'acc-revoked-2',
      iban: second,
      balance: '15.00',
      synchronizedAt: s.account.synchronizedAt,
    });
    s.ponto.book('acc-revoked-2', line('tx-2', '2026-11-22', '5.00'));
    await w.read(s, '2026-11-30T09:00:00.000Z');
    expect(await w.accountOf(s, '2026-11-30T09:00:00.000Z', secondAccount)).toMatchObject({
      status: 'current',
      through: '2026-11-25',
    });
    // The bank ends the first account's consent, and Ponto stops answering for the second's lines.
    s.account.linesSyncErrors = ['authorizationRevoked'];
    s.ponto.failOn = '/accounts/acc-revoked-2/transactions';
    expect(await w.read(s, '2026-11-30T15:00:00.000Z')).toMatchObject({ problem: 'unavailable' });
    expect(await w.accountOf(s, '2026-11-30T15:00:00.000Z')).toMatchObject({
      behind: 'consent',
      consent: 'ended',
    });
    expect(await w.accountOf(s, '2026-11-30T15:00:00.000Z', secondAccount)).toMatchObject({
      status: 'current',
      through: '2026-11-25',
    });
    // Tried again half an hour on, the first account's lines aren't asked for.
    s.ponto.calls.length = 0;
    await w.read(s, '2026-11-30T15:30:00.000Z');
    expect(transactionCalls(s.ponto.calls).some((c) => c.includes(`/accounts/${s.account.id}/`))).toBe(false);
  });

  it('stops at a consent that ends while the read runs, by the time as it is then', async () => {
    const s = await w.setup('Link ends mid-read', { consentEndsAt: '2026-11-30T09:01:00.000Z' });
    s.ponto.book(s.account.id, line('tx-1', '2026-11-22', '5.00'));
    s.account.balance = '1005.00';
    // A clock of the test's own: Ponto takes five minutes over the lines, and the consent ends meanwhile.
    let clock = Date.parse('2026-12-04T10:00:00.000Z');
    const services = { ...t.services, clock: () => new Date(clock) };
    setBankLinkReach(services, { fetch: s.ponto.fetch, base: s.ponto.base });
    s.ponto.onCall = (url) => {
      if (url.includes('/transactions')) clock += 5 * 60_000;
    };
    const result = await new FinanceBankLinkReader(services).readLink(
      s.linkId,
      new Date('2026-11-30T09:00:00.000Z'),
    );
    expect(result).toMatchObject({ statements: 0, lines: 0 });
    expect(s.ponto.calls.some((c) => c.includes('pending-transactions'))).toBe(false);
    expect(await w.linkLines(s.bankAccountId)).toEqual([]);
    expect(await w.accountOf(s, '2026-11-30T09:10:00.000Z')).toMatchObject({
      behind: 'consent',
      consent: 'ended',
    });
  });

  it('weighs the consent before every page and again under the store’s lock, and keeps an end a page gives', async () => {
    // Ponto takes five minutes over each page of the lines, and the consent ends after the first.
    const e = await w.setup('Link ends between pages', { consentEndsAt: '2026-11-30T09:01:00.000Z' });
    e.ponto.book(e.account.id, line('tx-1', '2026-11-22', '5.00'), line('tx-2', '2026-11-23', '5.00'));
    e.account.balance = '1010.00';
    e.ponto.pageSize = 1;
    let clock = Date.parse('2026-12-04T10:00:00.000Z');
    const paged = { ...t.services, clock: () => new Date(clock) };
    setBankLinkReach(paged, { fetch: e.ponto.fetch, base: e.ponto.base });
    e.ponto.onCall = (url) => {
      if (url.includes('/transactions')) clock += 5 * 60_000;
    };
    await new FinanceBankLinkReader(paged).readLink(e.linkId, new Date('2026-11-30T09:00:00.000Z'));
    expect(transactionCalls(e.ponto.calls)).toHaveLength(1);
    expect(await w.linkLines(e.bankAccountId)).toEqual([]);
    expect(await w.accountOf(e, '2026-11-30T09:10:00.000Z')).toMatchObject({ behind: 'consent' });

    // The consent ends while the store waits for the lock: under it, nothing goes in.
    const l = await w.setup('Link ends at the lock', { consentEndsAt: '2026-11-30T09:05:00.000Z' });
    l.ponto.book(l.account.id, line('tx-1', '2026-11-22', '5.00'));
    l.account.balance = '1005.00';
    let lockClock = Date.parse('2026-12-04T10:00:00.000Z');
    const locked = { ...t.services, clock: () => new Date(lockClock) } as Services;
    const inner = new Pipeline(locked);
    const pipeline = Object.create(inner) as Pipeline;
    pipeline.commit = (async (cmd: { name: string }, ...rest: unknown[]) => {
      if (cmd.name === 'finance_bank_link_store') lockClock += 10 * 60_000;
      return (inner.commit as (...a: unknown[]) => unknown).call(inner, cmd, ...rest);
    }) as Pipeline['commit'];
    locked.pipeline = pipeline;
    setBankLinkReach(locked, { fetch: l.ponto.fetch, base: l.ponto.base });
    expect(
      await new FinanceBankLinkReader(locked).readLink(l.linkId, new Date('2026-11-30T09:00:00.000Z')),
    ).toMatchObject({ statements: 0, lines: 0 });
    expect(await w.linkLines(l.bankAccountId)).toEqual([]);
    expect(await w.accountOf(l, '2026-11-30T09:10:00.000Z')).toMatchObject({ behind: 'consent' });

    // A page that says the bank ended the consent is the last one asked: a next page that fails loses nothing.
    const r = await w.setup('Link revoked on a page');
    r.ponto.book(r.account.id, line('tx-1', '2026-11-22', '5.00'), line('tx-2', '2026-11-23', '5.00'));
    r.account.balance = '1010.00';
    r.ponto.pageSize = 1;
    r.account.linesSyncErrors = ['authorizationRevoked'];
    r.ponto.failOn = 'page%5Bafter%5D';
    expect(await w.read(r, '2026-11-30T09:00:00.000Z')).toMatchObject({ problem: null, lines: 0 });
    expect(r.ponto.calls.some((c) => c.includes('page%5Bafter%5D'))).toBe(false);
    expect(await w.accountOf(r, '2026-11-30T09:00:00.000Z')).toMatchObject({
      behind: 'consent',
      consent: 'ended',
    });
  });

  it('refuses credentials Ponto refuses, and a token not proven to only read', async () => {
    const s = await w.setup('Link pays later');
    const before = await t.services.db.select().from(financeBankLinks);
    const tryWith = (clientId: string, clientSecret: string) =>
      w.call('PUT', '/bank-links', { provider: 'ponto', clientId, clientSecret });
    s.ponto.clients.set('client-9001', 'secret-9001');
    const wrong = await tryWith('client-9001', 'nope');
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json().error.details.code).toBe('bank_link_refused');
    for (const scope of ['ai pi', 'ai pis', null, 'name']) {
      s.ponto.scope = scope;
      const paying = await tryWith('client-9001', 'secret-9001');
      expect(paying.statusCode, String(scope)).toBe(409);
      expect(paying.json().error.details.code).toBe('bank_link_can_pay');
    }
    expect(await t.services.db.select().from(financeBankLinks)).toHaveLength(before.length);

    // A link whose integration may pay later stops reading and says so.
    s.ponto.scope = 'ai pi';
    s.ponto.calls.length = 0;
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ problem: 'can_pay' });
    expect(s.ponto.calls.some((c) => c.includes('/accounts'))).toBe(false);
  });

  it('starts after the last statement a file brought, never reading those days twice', async () => {
    const s = await w.setup('Link after file');
    await w.importCamt(
      s.adminId,
      camt(
        s.iban,
        'Link after file-DEC',
        ['2026-11-21', '2026-11-23'],
        ['1000.00', '1030.00'],
        entry('10.00', 'CRDT', '2026-11-21', 'AF-1', 'Een') +
          entry('20.00', 'CRDT', '2026-11-23', 'AF-2', 'Twee'),
      ),
    );
    s.ponto.book(
      s.account.id,
      line('tx-1', '2026-11-21', '10.00'),
      line('tx-2', '2026-11-23', '20.00'),
      line('tx-3', '2026-11-24', '5.00'),
    );
    s.account.balance = '1035.00';
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ statements: 1, lines: 1 });
    expect(await w.linkLines(s.bankAccountId)).toEqual(['tx-3']);
  });

  it('never starts after a statement whose import didn’t finish', async () => {
    const s = await w.setup('Link partial');
    const importId = await w.importCamt(
      s.adminId,
      camt(
        s.iban,
        'Link partial-DEC',
        ['2026-11-21', '2026-11-23'],
        ['1000.00', '1030.00'],
        entry('10.00', 'CRDT', '2026-11-21', 'PA-1', 'Een') +
          entry('20.00', 'CRDT', '2026-11-23', 'PA-2', 'Twee'),
      ),
    );
    // Its later chunk failed: the statement's figures are in, not all its lines.
    await t.services.db
      .update(financeImports)
      .set({ status: 'failed' })
      .where(eq(financeImports.id, importId));
    s.ponto.book(s.account.id, line('tx-3', '2026-11-24', '5.00'));
    s.account.balance = '1035.00';
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ statements: 0, lines: 0 });
    expect(await w.accountOf(s, '2026-11-30T09:00:00.000Z')).toMatchObject({
      status: 'behind',
      behind: 'unfinished',
    });
  });

  it('starts an account without a statement where the bank’s balance proves it, and says where', async () => {
    const s = await w.setup('Link no file', {}, { statement: false });
    s.ponto.book(s.account.id, line('tx-old', '2026-11-10', '40.00'), line('tx-new', '2026-11-27', '50.00'));
    s.account.balance = '1050.00';
    // No opening is made up: the balance proves the 25th's closing, and the link's days begin the day after.
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ statements: 0, lines: 0 });
    expect(await w.accountOf(s, '2026-11-30T09:00:00.000Z')).toMatchObject({
      status: 'current',
      through: null,
      from: '2026-11-26',
    });
    s.account.synchronizedAt = '2026-12-02T07:31:00.000Z';
    expect(await w.read(s, '2026-12-02T09:00:00.000Z')).toMatchObject({ statements: 1, lines: 1 });
    expect(await w.statementsOf(s.bankAccountId)).toEqual([['ponto:2026-11-27', 100_000, 105_000]]);
    expect(await w.linkLines(s.bankAccountId)).toEqual(['tx-new']);

    // While the bank holds lines not booked yet that its balance may count, it waits to start.
    const p = await w.setup('Link no file pending', {}, { statement: false });
    p.ponto.pending.set(p.account.id, [line('tx-p', '2026-11-29', '-3.00', { noDate: true })]);
    await w.read(p, '2026-11-30T09:00:00.000Z');
    expect(await w.accountOf(p, '2026-11-30T09:00:00.000Z')).toMatchObject({ through: null, from: null });
  });

  it('says so when Ponto stopped fetching from the bank, while storing what is settled', async () => {
    const s = await w.setup('Link stale', { synchronizedAt: '2026-11-27T07:31:00.000Z' });
    s.ponto.book(s.account.id, line('tx-1', '2026-11-21', '5.00'));
    s.account.balance = '1005.00';
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ statements: 1, lines: 1 });
    expect(await w.accountOf(s, '2026-11-30T09:00:00.000Z')).toMatchObject({
      status: 'behind',
      behind: 'stale',
      through: '2026-11-22',
      fetchedAt: '2026-11-27T07:31:00.000Z',
    });
    // A fetch that failed for another reason than the consent is a stopped feed too.
    const e = await w.setup('Link fetch failed', { syncErrors: ['financialInstitutionUnavailable'] });
    await w.read(e, '2026-11-30T09:00:00.000Z');
    expect(await w.accountOf(e, '2026-11-30T09:00:00.000Z')).toMatchObject({
      behind: 'stale',
      consent: 'ok',
    });
  });

  it('says an account that stands still is behind, whatever keeps it, and tells the owner a day on', async () => {
    // Ponto's balance and its lines always come from runs hours apart: every read waits, and the 25th never goes in.
    const s = await w.setup('Link always apart', { linesSynchronizedAt: '2026-11-30T01:31:00.000Z' });
    await w.read(s, '2026-11-30T09:00:00.000Z');
    expect(await w.accountOf(s, '2026-12-01T09:00:00.000Z')).toMatchObject({ status: 'current' });
    s.account.synchronizedAt = '2026-12-02T07:31:00.000Z';
    s.account.linesSynchronizedAt = '2026-12-02T01:31:00.000Z';
    await w.read(s, '2026-12-02T09:00:00.000Z');
    // Two days after the link first read it, its days still end on the 20th: it stands still.
    expect(await w.accountOf(s, '2026-12-02T10:00:00.000Z')).toMatchObject({
      status: 'behind',
      behind: 'stalled',
      behindSince: '2026-12-02T09:00:00.000Z',
    });
    expect(await w.todoLinks(s.adminId, '2026-12-02T10:00:00.000Z')).toEqual([]);
    expect((await w.todoLinks(s.adminId, '2026-12-03T10:00:00.000Z'))?.[0]?.behind).toMatchObject([
      { behind: 'stalled' },
    ]);
  });

  it('keeps an account behind, and its timer, when a read stores a day for it', async () => {
    // Ponto's last fetch is three days old: what is settled goes in, and the account is behind.
    const s = await w.setup('Link stale timer', { synchronizedAt: '2026-11-27T07:31:00.000Z' });
    s.ponto.book(s.account.id, line('tx-1', '2026-11-21', '5.00'));
    s.account.balance = '1005.00';
    await w.read(s, '2026-11-30T09:00:00.000Z');
    // A day on, a line the bank booked late on the 22nd goes in; the account stays behind since the first read.
    s.ponto.book(s.account.id, line('tx-2', '2026-11-22', '5.00'));
    s.account.balance = '1010.00';
    expect(await w.read(s, '2026-12-01T15:00:00.000Z')).toMatchObject({ lines: 1 });
    expect(await w.accountOf(s, '2026-12-01T15:00:00.000Z')).toMatchObject({
      status: 'behind',
      behind: 'stale',
      behindSince: '2026-11-30T09:00:00.000Z',
    });
    expect((await w.todoLinks(s.adminId, '2026-12-01T15:00:00.000Z'))?.[0]?.behind).toMatchObject([
      { behind: 'stale' },
    ]);
  });

  it('records a read that stops on an error of its own, and reads again only at the next read time', async () => {
    const s = await w.setup('Link own error');
    await w.read(s, '2026-11-30T09:00:00.000Z');
    s.ponto.book(s.account.id, line('tx-1', '2026-11-26', '5.00'));
    s.account.balance = '1005.00';
    s.account.synchronizedAt = '2026-12-01T07:31:00.000Z';
    // The store breaks, as a bug or the database would.
    const pipeline = Object.create(t.services.pipeline) as typeof t.services.pipeline;
    pipeline.commit = ((cmd: { name: string }, ...rest: unknown[]) => {
      if (cmd.name === 'finance_bank_link_store') throw new Error('broken store');
      return (t.services.pipeline.commit as (...a: unknown[]) => unknown).call(
        t.services.pipeline,
        cmd,
        ...rest,
      );
    }) as typeof pipeline.commit;
    const services = { ...t.services, pipeline };
    setBankLinkReach(services, { fetch: s.ponto.fetch, base: s.ponto.base });
    const reader = new FinanceBankLinkReader(services);
    await expect(reader.readLink(s.linkId, new Date('2026-12-01T09:00:00.000Z'))).rejects.toThrow(
      'broken store',
    );
    const [link] = await t.services.db
      .select()
      .from(financeBankLinks)
      .where(eq(financeBankLinks.id, s.linkId));
    expect(link).toMatchObject({ problem: 'failed' });
    expect(link?.lastReadAt?.toISOString()).toBe('2026-12-01T09:00:00.000Z');
    // Ten minutes on, the link isn't due: the full history isn't read again at every look.
    s.ponto.calls.length = 0;
    await reader.pollOnce(new Date('2026-12-01T09:10:00.000Z'));
    expect(s.ponto.calls).toEqual([]);
    // Within the day nobody is asked; after it, To do says so.
    expect(await w.todoLinks(s.adminId, '2026-12-01T15:00:00.000Z')).toEqual([]);
    expect((await w.todoLinks(s.adminId, '2026-12-02T10:00:00.000Z'))?.[0]).toMatchObject({
      problem: 'failed',
    });
  });

  it('waits for a provider that doesn’t answer, at the link, and asks the owner after a day', async () => {
    const s = await w.setup('Link outage');
    s.ponto.book(s.account.id, line('tx-1', '2026-11-21', '5.00'));
    s.account.balance = '1005.00';
    await w.read(s, '2026-11-30T09:00:00.000Z');
    // Ponto stops answering in the middle of the account's lines: the link waits, the account keeps where it stood.
    s.ponto.failOn = '/transactions';
    expect(await w.read(s, '2026-11-30T15:00:00.000Z')).toMatchObject({ problem: 'unavailable' });
    expect(await w.accountOf(s, '2026-11-30T15:00:00.000Z')).toMatchObject({
      status: 'current',
      through: '2026-11-25',
    });
    const [link] = await t.services.db
      .select()
      .from(financeBankLinks)
      .where(eq(financeBankLinks.id, s.linkId));
    expect(link?.problemSince?.toISOString()).toBe('2026-11-30T15:00:00.000Z');
    // Tried again 30 minutes on; within the day nobody is asked.
    expect(link?.nextReadAt?.toISOString()).toBe('2026-11-30T15:30:00.000Z');
    expect(await w.read(s, '2026-11-30T15:30:00.000Z')).toMatchObject({ problem: 'unavailable' });
    expect(await w.todoLinks(s.adminId, '2026-12-01T12:00:00.000Z')).toEqual([]);
    expect((await w.todoLinks(s.adminId, '2026-12-01T16:00:00.000Z'))?.[0]).toMatchObject({
      problem: 'unavailable',
      problemSince: '2026-11-30T15:00:00.000Z',
    });
    expect(await w.inboxItem(s.adminId, '2026-12-01T16:00:00.000Z')).toBeDefined();
    // It answers again: the problem goes.
    s.ponto.failOn = null;
    expect(await w.read(s, '2026-12-01T17:00:00.000Z')).toMatchObject({ problem: null });
    expect(await w.todoLinks(s.adminId, '2026-12-01T17:00:00.000Z')).toEqual([]);
  });

  it('says an account whose lines run past what Whombat reads has too many, not an odd line', async () => {
    const s = await w.setup('Link many');
    // A page per line: 201 lines run past the 200 pages the box reads.
    s.ponto.pageSize = 1;
    for (let i = 0; i < 201; i++) s.ponto.book(s.account.id, line(`tx-${i}`, '2026-11-21', '1.00'));
    s.account.balance = '1201.00';
    await w.read(s, '2026-11-30T09:00:00.000Z');
    expect(await w.accountOf(s, '2026-11-30T09:00:00.000Z')).toMatchObject({
      status: 'behind',
      behind: 'too_many',
    });
    expect(await w.linkLines(s.bankAccountId)).toEqual([]);
  });

  it('speaks of an account the link can’t read whole only while the statement files don’t keep up either', async () => {
    const s = await w.setup('Link many files');
    s.ponto.pageSize = 1;
    for (let i = 0; i < 201; i++) s.ponto.book(s.account.id, line(`tx-${i}`, '2026-11-21', '1.00'));
    s.account.balance = '1201.00';
    await w.read(s, '2026-11-30T09:00:00.000Z');
    // Settings says so at once; To do and the Inbox wait until the files stand still too.
    expect(await w.accountOf(s, '2026-12-01T10:00:00.000Z')).toMatchObject({
      status: 'behind',
      behind: 'too_many',
      behindSince: null,
    });
    expect(await w.todoLinks(s.adminId, '2026-12-01T10:00:00.000Z')).toEqual([]);
    expect((await w.todoLinks(s.adminId, '2026-12-03T10:00:00.000Z'))?.[0]?.behind).toMatchObject([
      { behind: 'too_many' },
    ]);
    expect(await w.inboxItem(s.adminId, '2026-12-03T10:00:00.000Z')).toBeDefined();
    // The owner imports the days since, as the row asks: To do and the Inbox clear once the whole file is in, and
    // Settings still says why. A file whose import stopped after its first line says nothing yet.
    const rest = await firstChunkOnly(
      s.adminId,
      camt(
        s.iban,
        'Link many files-DEC',
        ['2026-11-21', '2026-12-01'],
        ['1000.00', '1201.00'],
        entry('200.00', 'CRDT', '2026-11-21', 'MF-1', 'Veel') +
          entry('1.00', 'CRDT', '2026-11-21', 'MF-2', 'Een'),
      ),
    );
    expect((await w.todoLinks(s.adminId, '2026-12-03T10:00:00.000Z'))?.[0]?.behind).toMatchObject([
      { behind: 'too_many' },
    ]);
    expect(await w.inboxItem(s.adminId, '2026-12-03T10:00:00.000Z')).toBeDefined();
    expect(await rest()).toBe('done');
    expect(await w.todoLinks(s.adminId, '2026-12-03T10:00:00.000Z')).toEqual([]);
    expect(await w.inboxItem(s.adminId, '2026-12-03T10:00:00.000Z')).toBeUndefined();
    expect(await w.accountOf(s, '2026-12-03T10:00:00.000Z')).toMatchObject({ behind: 'too_many' });

    // A list with a line Whombat can't name is the same.
    const u = await w.setup('Link unnamed files', { nameless: 1 });
    await w.read(u, '2026-11-30T09:00:00.000Z');
    expect(await w.todoLinks(u.adminId, '2026-12-01T10:00:00.000Z')).toEqual([]);
    expect((await w.todoLinks(u.adminId, '2026-12-03T10:00:00.000Z'))?.[0]?.behind).toMatchObject([
      { behind: 'unreadable' },
    ]);
    const unnamedRest = await firstChunkOnly(
      u.adminId,
      camt(
        u.iban,
        'Link unnamed files-DEC',
        ['2026-11-21', '2026-12-01'],
        ['1000.00', '1003.00'],
        entry('2.00', 'CRDT', '2026-11-21', 'UF-1', 'Twee') +
          entry('1.00', 'CRDT', '2026-11-22', 'UF-2', 'Een'),
      ),
    );
    expect((await w.todoLinks(u.adminId, '2026-12-03T10:00:00.000Z'))?.[0]?.behind).toMatchObject([
      { behind: 'unreadable' },
    ]);
    expect(await w.inboxItem(u.adminId, '2026-12-03T10:00:00.000Z')).toBeDefined();
    expect(await unnamedRest()).toBe('done');
    expect(await w.todoLinks(u.adminId, '2026-12-03T10:00:00.000Z')).toEqual([]);
    expect(await w.inboxItem(u.adminId, '2026-12-03T10:00:00.000Z')).toBeUndefined();
  });

  it('watches an account the books took in after the link first read it, from when it came in', async () => {
    // Ponto gives a second account the books don't have yet; the owner adds it a day on, and from then every read
    // stops at the first account, whose lines Ponto doesn't answer for.
    const s = await w.setup('Link added later');
    const second = w.nextIban();
    s.ponto.account({
      id: 'acc-added-later',
      iban: second,
      balance: '0.00',
      synchronizedAt: s.account.synchronizedAt,
    });
    await w.read(s, '2026-11-30T09:00:00.000Z');
    const added = await w.bankAccount(s.adminId, second, '2026-12-01T09:00:00.000Z');
    s.ponto.failOn = `/accounts/${s.account.id}/transactions`;
    for (const at of ['2026-12-01T15:00:00.000Z', '2026-12-02T15:00:00.000Z', '2026-12-03T15:00:00.000Z'])
      await w.read(s, at);
    expect(await w.accountOf(s, '2026-12-03T08:00:00.000Z', added)).toMatchObject({ status: 'waiting' });
    expect(await w.accountOf(s, '2026-12-03T10:00:00.000Z', added)).toMatchObject({
      status: 'behind',
      behind: 'stalled',
      behindSince: '2026-12-03T09:00:00.000Z',
    });
    expect((await w.todoLinks(s.adminId, '2026-12-04T10:00:00.000Z'))?.[0]?.behind).toContainEqual(
      expect.objectContaining({ bankAccountId: added, behind: 'stalled' }),
    );

    // A savings account added three weeks after the link, without a statement, is new to it then: no alarm at once.
    const v = await w.setup('Link savings later');
    const savings = w.nextIban();
    v.ponto.account({
      id: 'acc-savings-later',
      iban: savings,
      balance: '500.00',
      synchronizedAt: v.account.synchronizedAt,
      subtype: 'savings',
    });
    await w.read(v, '2026-11-30T09:00:00.000Z');
    const kept = await w.bankAccount(v.adminId, savings, '2026-12-21T09:00:00.000Z');
    // Its first read waits on a line the bank hasn't booked yet.
    v.ponto.pending.set('acc-savings-later', [line('tx-p', '2026-12-20', '-1.00')]);
    for (const a of v.ponto.accounts) a.synchronizedAt = '2026-12-21T07:31:00.000Z';
    await w.read(v, '2026-12-21T09:30:00.000Z');
    expect(await w.accountOf(v, '2026-12-21T10:00:00.000Z', kept)).toMatchObject({
      status: 'current',
      through: null,
    });
    expect(await w.todoLinks(v.adminId, '2026-12-21T10:00:00.000Z')).toEqual([]);
    expect(await w.accountOf(v, '2026-12-23T10:00:00.000Z', kept)).toMatchObject({ behind: 'stalled' });
  });

  it('keeps an account the link brought days for when Ponto stops giving it, behind', async () => {
    const s = await w.setup('Link gone');
    s.ponto.book(s.account.id, line('tx-1', '2026-11-21', '5.00'));
    s.account.balance = '1005.00';
    await w.read(s, '2026-11-30T09:00:00.000Z');
    s.ponto.accounts.length = 0;
    await w.read(s, '2026-11-30T15:00:00.000Z');
    expect(await w.accountOf(s, '2026-11-30T15:00:00.000Z')).toMatchObject({
      status: 'behind',
      behind: 'gone',
      through: '2026-11-25',
    });
    expect((await w.todoLinks(s.adminId, '2026-12-01T16:00:00.000Z'))?.[0]?.behind).toMatchObject([
      { behind: 'gone' },
    ]);
  });

  it('takes an account of the same IBAN in another currency for one not in the books', async () => {
    const s = await w.setup('Link currencies');
    s.ponto.account({
      id: `${s.account.id}-usd`,
      iban: s.iban,
      currency: 'USD',
      balance: '75.00',
      synchronizedAt: '2026-11-30T07:31:00.000Z',
    });
    s.ponto.book(`${s.account.id}-usd`, line('tx-usd', '2026-11-22', '75.00'));
    s.ponto.book(s.account.id, line('tx-eur', '2026-11-22', '5.00'));
    s.account.balance = '1005.00';
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ lines: 1 });
    expect(await w.linkLines(s.bankAccountId)).toEqual(['tx-eur']);
    const view = await bankLinkView(
      t.services.db,
      TEST_BURROW_ID,
      s.linkId,
      new Date('2026-11-30T09:00:00.000Z'),
    );
    expect(view?.accounts.map((a: { status: string }) => a.status).sort()).toEqual([
      'current',
      'not_in_books',
    ]);
  });

  it('writes nothing for a read the owner’s new credentials overtook', async () => {
    const s = await w.setup('Link superseded');
    s.ponto.book(s.account.id, line('tx-1', '2026-11-21', '5.00'));
    s.account.balance = '1005.00';
    // While the read waits for the lines, the owner gives the link a new secret.
    let replaced = false;
    s.ponto.onCall = async (url) => {
      if (replaced || !url.includes('/transactions')) return;
      replaced = true;
      s.ponto.clients.set(s.clientId, 'secret-new');
      const res = await w.call('PUT', '/bank-links', {
        provider: 'ponto',
        clientId: s.clientId,
        clientSecret: 'secret-new',
        linkId: s.linkId,
      });
      expect(res.statusCode, res.body).toBe(200);
    };
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ superseded: true, lines: 0 });
    expect(await w.linkLines(s.bankAccountId)).toEqual([]);
    const [link] = await t.services.db
      .select()
      .from(financeBankLinks)
      .where(eq(financeBankLinks.id, s.linkId));
    expect(link?.lastReadAt).toBeNull();
    expect(
      await t.services.db
        .select()
        .from(financeBankLinkAccounts)
        .where(eq(financeBankLinkAccounts.linkId, s.linkId)),
    ).toEqual([]);
    // The next read, with the new secret, stores the day.
    s.ponto.onCall = null;
    expect(await w.read(s, '2026-11-30T15:00:00.000Z')).toMatchObject({ lines: 1 });
  });
});
