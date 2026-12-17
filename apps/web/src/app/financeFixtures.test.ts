/**
 * Finance's fixture world answers as the contracts say (Whombat finance.md): every read the screens make parses against
 * its endpoint's answer, a change with an old version is refused as stale with the current object, and booking a
 * proposal posts an entry.
 */
import { api, endpointUrl } from '@whombat/core/contracts';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { createFinanceFixtures } from './financeFixtures';

const f = api.finance;
const B = { burrow: burrow.slug };
const HOLD = 'fad_fxholding';

async function call(
  fx: ReturnType<typeof createFinanceFixtures>,
  ep: (typeof f)[keyof typeof f],
  params: Record<string, string> = {},
  query: Record<string, string> = {},
  body?: unknown,
) {
  const url = `http://fixtures.local${endpointUrl(ep as never, { ...B, ...params } as never, query as never)}`;
  const res = await fx.handle(
    new Request(url, {
      method: ep.method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    }),
  );
  if (!res) throw new Error(`not answered: ${ep.id}`);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('Finance fixture world', () => {
  it('answers every read the screens make as the contracts say', async () => {
    const fx = createFinanceFixtures({ kind: 'seeded' });
    const today = new Date().toISOString().slice(0, 10);
    const status = await call(fx, f.status);
    expect(f.status.response.parse(status.body).enabled).toBe(true);
    const reads: [(typeof f)[keyof typeof f], Record<string, string>, Record<string, string>][] = [
      [f.administrationsList, {}, {}],
      [f.administrationsGet, { administrationId: HOLD }, {}],
      [f.accountsList, { administrationId: HOLD }, { limit: '200' }],
      [f.bankAccountsList, {}, {}],
      [f.periodsList, { administrationId: HOLD }, { year: today.slice(0, 4) }],
      [f.dossiersList, {}, { limit: '200' }],
      [f.questionsList, {}, { status: 'open', limit: '200' }],
      [f.proposalsList, {}, { status: 'draft' }],
      [f.entriesList, {}, { administrationId: HOLD }],
      [f.bankStatements, {}, {}],
      [f.bankLines, {}, {}],
      [f.importsList, {}, { limit: '10' }],
      [f.payrollRuns, {}, {}],
      [f.reportsTrialBalance, {}, { administrationId: HOLD, from: `${today.slice(0, 4)}-01-01`, to: today }],
      [
        f.reportsLedger,
        {},
        { administrationId: HOLD, accountCode: '1100', from: `${today.slice(0, 4)}-01-01`, to: today },
      ],
      [f.reportsOpenItems, {}, { administrationId: HOLD }],
      [f.reportsVat, {}, { administrationId: HOLD, period: `${today.slice(0, 4)}-Q1` }],
      [f.reportsIcp, {}, { administrationId: HOLD, period: `${today.slice(0, 4)}-Q1` }],
      [
        f.reportsThresholds,
        {},
        { administrationId: HOLD, year: today.slice(0, 4), quarter: `${today.slice(0, 4)}-Q1` },
      ],
      [f.reportsComparison, {}, { administrationId: HOLD, period: `${today.slice(0, 4)}-Q1` }],
      [f.mailSourcesList, {}, {}],
      [f.mailSourcesFolders, {}, { connectionId: 'con_mara' }],
      [f.yearEnd, {}, { administrationId: HOLD, from: `${today.slice(0, 4)}-01-01`, to: today }],
      [f.todo, {}, { limit: '50' }],
      [f.deadlinesList, {}, {}],
      [f.deadlinesList, {}, { administrationId: HOLD }],
    ];
    for (const [ep, params, query] of reads) {
      const res = await call(fx, ep, params, query);
      expect(res.status, ep.id).toBe(200);
      expect(() => ep.response.parse(res.body), ep.id).not.toThrow();
    }
    const dossiers = f.dossiersList.response.parse(
      (await call(fx, f.dossiersList, {}, { limit: '200' })).body,
    ).dossiers;
    for (const d of dossiers.slice(0, 3)) {
      const one = await call(fx, f.dossiersGet, { dossierId: d.id });
      const dossier = f.dossiersGet.response.parse(one.body).dossier;
      const doc = dossier.documents[0]?.document.id as string;
      const document = await call(fx, f.documentsGet, { documentId: doc });
      expect(f.documentsGet.response.parse(document.body).document.id).toBe(doc);
      const content = await call(fx, f.documentsContent, { documentId: doc });
      expect(f.documentsContent.response.parse(content.body).status).toBe('read');
    }
  });

  it('refuses a change made on an old version as stale, with the object as it is now', async () => {
    const fx = createFinanceFixtures({ kind: 'seeded' });
    const res = await call(
      fx,
      f.dossiersRoute,
      { dossierId: 'fds_fxcloud' },
      {},
      { expectedVersion: 9, administrationId: HOLD },
    );
    expect(res.status).toBe(409);
    const details = (res.body.error as { details: { code: string; current: { id: string } } }).details;
    expect(details.code).toBe('stale');
    expect(details.current.id).toBe('fds_fxcloud');
  });

  it('books an approved proposal as a new journal entry', async () => {
    const fx = createFinanceFixtures({ kind: 'seeded' });
    const drafts = f.proposalsList.response.parse(
      (await call(fx, f.proposalsList, {}, { administrationId: HOLD, status: 'draft' })).body,
    ).proposals;
    const draft = drafts.find((p) => p.problems.length === 0 && p.kind === 'bank') ?? drafts[0];
    if (!draft) throw new Error('no draft');
    const posted = await call(
      fx,
      f.proposalsApprove,
      { proposalId: draft.id },
      {},
      {
        expectedVersion: draft.version,
        idempotencyKey: 'fixture-key-0000000001',
      },
    );
    expect(posted.status).toBe(200);
    const { entry, proposal } = f.proposalsApprove.response.parse(posted.body);
    expect(proposal.status).toBe('posted');
    expect(entry.proposalId).toBe(draft.id);
  });

  it('starts switched off with nothing yet when new, and turns on', async () => {
    const fx = createFinanceFixtures({ kind: 'new' });
    expect(f.status.response.parse((await call(fx, f.status)).body).enabled).toBe(false);
    const refused = await call(fx, f.administrationsList);
    expect((refused.body.error as { details: { code: string } }).details.code).toBe('finance_off');
    await call(fx, f.setEnabled, {}, {}, { enabled: true });
    expect(
      f.administrationsList.response.parse((await call(fx, f.administrationsList)).body).administrations,
    ).toEqual([]);
  });
});

describe('a purchase invoice that waits for the day it arrived', () => {
  it('holds its draft in To do as its page does, until the owner says the day', async () => {
    const fx = createFinanceFixtures({ kind: 'seeded' });
    const acme = async () => {
      const page = f.todo.response.parse((await call(fx, f.todo, {}, { limit: '200' })).body);
      return page.items.find((i) => i.kind === 'draft' && i.dossier?.id === 'fds_fxacme');
    };
    const asked = await acme();
    expect(asked?.group).toBe('look');
    expect(asked?.waitsOn).toBe('arrival');
    const proposalId = asked?.proposal?.id as string;
    const draft = await call(fx, f.proposalsGet, { proposalId });
    expect((draft.body.proposal as { refuses?: boolean }).refuses).toBe(true);
    expect((await call(fx, f.proposalsApprove, { proposalId }, {}, { expectedVersion: 1 })).status).toBe(409);

    // Once the owner says the day, it is ready to book again.
    const arrival = await call(fx, f.dossierArrival, {}, { dossierId: 'fds_fxacme' });
    const day = (arrival.body as { suggested: string }).suggested;
    await call(fx, f.dossierArrivalSet, {}, {}, { dossierId: 'fds_fxacme', arrivedOn: day });
    const said = await acme();
    expect(said?.group).toBe('ready');
    expect(said?.waitsOn).toBeUndefined();
    expect((await call(fx, f.proposalsGet, { proposalId })).body.proposal).not.toHaveProperty(
      'refuses',
      true,
    );
  });
});

describe('the accountant’s documents in the fixture world', () => {
  it('answer as their contracts say, and a stale press is refused', async () => {
    const fx = createFinanceFixtures({ kind: 'seeded', accountant: true });
    const list = f.accountant.response.parse(
      (await call(fx, f.accountant, {}, { administrationId: HOLD })).body,
    );
    expect(list.groups.length).toBeGreaterThan(0);
    expect(list.findings.length).toBeGreaterThan(0);
    expect(f.accountantHeld.response.parse((await call(fx, f.accountantHeld)).body).files.length).toBe(
      list.heldElsewhere,
    );
    const file = f.accountantFile.response.parse(
      (await call(fx, f.accountantFile, { fileId: 'faf_fxvatq1' })).body,
    );
    expect(file.file.id).toBe('faf_fxvatq1');
    const batch = f.accountantBatch.response.parse(
      (await call(fx, f.accountantBatch, { batchId: 'fab_fxportal' })).body,
    ).batch;
    expect(batch.status).toBe('review');

    const old = await call(
      fx,
      f.accountantFileAct,
      { fileId: 'faf_fxvatq1' },
      {},
      { expectedVersion: file.file.version + 5, action: 'private' },
    );
    expect(old.status).toBe(409);

    const open = list.findings.find((x) => x.state === 'open' && x.suggestion);
    if (!open) throw new Error('no open finding with a suggestion');
    const applied = await call(
      fx,
      f.accountantFindingAct,
      {},
      {},
      {
        administrationId: open.administrationId,
        key: open.key,
        action: 'apply',
        expected: { ours: open.ours, theirs: open.theirs, digest: open.digest },
      },
    );
    expect(applied.status).toBe(200);
    expect(() => f.accountantFindingAct.response.parse(applied.body)).not.toThrow();

    const decided = await call(
      fx,
      f.accountantBatchDecide,
      { batchId: batch.id },
      {},
      { expectedVersion: batch.version, decision: 'drop' },
    );
    expect(f.accountantBatchDecide.response.parse(decided.body).batch.status).not.toBe('review');
  });

  it('counts held files as the box does: a person’s own papers too, and a removed one no more', async () => {
    const fx = createFinanceFixtures({ kind: 'seeded', accountant: true });
    const counts = async () => ({
      list: f.accountant.response.parse((await call(fx, f.accountant, {}, { administrationId: HOLD })).body)
        .heldElsewhere,
      held: f.accountantHeld.response.parse((await call(fx, f.accountantHeld)).body).files.map((x) => x.id),
    });
    const before = await counts();
    expect(before.held).toContain('faf_fxheld3');
    expect(before.list).toBe(before.held.length);

    const act = async (fileId: string, action: Record<string, unknown>) => {
      const { file } = f.accountantFile.response.parse((await call(fx, f.accountantFile, { fileId })).body);
      const res = await call(
        fx,
        f.accountantFileAct,
        { fileId },
        {},
        { expectedVersion: file.version, action },
      );
      expect(res.status).toBe(200);
    };
    await act('faf_fxloose', { type: 'private' });
    const made = await counts();
    expect(made.held).toContain('faf_fxloose');
    expect(made.list).toBe(before.list + 1);

    await act('faf_fxheld3', { type: 'remove' });
    const removed = await counts();
    expect(removed.held).not.toContain('faf_fxheld3');
    expect(removed.list).toBe(made.list - 1);
    expect(removed.list).toBe(removed.held.length);
  });
});
