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
  it('is off by default: nothing is answered', async () => {
    const fx = createFinanceFixtures({ kind: 'off' });
    expect(
      await fx.handle(new Request(`http://fixtures.local/api/v1/burrows/${burrow.slug}/finance`)),
    ).toBeNull();
  });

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

  it('has the mock’s world: two businesses, three documents waiting for one, a draft to approve', async () => {
    const fx = createFinanceFixtures({ kind: 'seeded' });
    const status = f.status.response.parse((await call(fx, f.status)).body);
    expect(status.administrations.map((a) => a.legalName)).toEqual([
      'Voorbeeld Holding B.V.',
      'Example Trading B.V.',
    ]);
    expect(status.staging.openQuestions).toBe(3);
    expect(status.administrations[0]?.counts.draftProposals).toBeGreaterThan(0);
    expect(status.diskEncrypted).toBe(false);
  });

  it('names the bank line of a payment another business made, and filters questions by reason', async () => {
    const fx = createFinanceFixtures({ kind: 'seeded' });
    const list = f.questionsList.response.parse(
      (await call(fx, f.questionsList, {}, { status: 'open', reason: 'paid_by_other', limit: '200' })).body,
    );
    expect(list.questions.map((q) => q.reason)).toEqual(['paid_by_other']);
    const lineId = list.questions[0]?.bankLineId;
    expect(list.bankLines?.map((l) => l.id)).toEqual([lineId]);
  });

  it('gives an entry its trail back to its draft and document', async () => {
    const fx = createFinanceFixtures({ kind: 'seeded' });
    const entries = f.entriesList.response.parse(
      (await call(fx, f.entriesList, {}, { administrationId: HOLD })).body,
    ).entries;
    const sale = entries.find((e) => e.kind === 'sales');
    if (!sale) throw new Error('no sale');
    const answer = f.entriesGet.response.parse((await call(fx, f.entriesGet, { entryId: sale.id })).body);
    expect(answer.trail?.proposal?.entryId).toBe(sale.id);
    expect(answer.trail?.dossierId).toBeTruthy();
    expect(answer.trail?.approval?.version).toBe(1);
    expect(entries.find((e) => e.reversesEntryId)?.reason).toBeTruthy();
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

  it('routes a waiting document to a business, which answers its question', async () => {
    const fx = createFinanceFixtures({ kind: 'seeded' });
    await call(
      fx,
      f.dossiersRoute,
      { dossierId: 'fds_fxcloud' },
      {},
      { expectedVersion: 1, administrationId: HOLD },
    );
    const status = f.status.response.parse((await call(fx, f.status)).body);
    expect(status.staging.openQuestions).toBe(2);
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

  it('serves an original as a PDF', async () => {
    const fx = createFinanceFixtures({ kind: 'seeded' });
    const d = f.dossiersGet.response.parse(
      (await call(fx, f.dossiersGet, { dossierId: 'fds_fxacme' })).body,
    ).dossier;
    const res = await fx.handle(
      new Request(
        `http://fixtures.local/api/v1/burrows/${burrow.slug}/finance/documents/${d.documents[0]?.document.id}/original`,
      ),
    );
    expect(res?.headers.get('content-type')).toBe('application/pdf');
    const text = new TextDecoder().decode(await res?.arrayBuffer());
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('Acme Supplies B.V.');
  });

  it('previews a bank statement with its balances, and other files without', async () => {
    const fx = createFinanceFixtures({ kind: 'seeded' });
    const preview = async (kind: string) =>
      f.importsPreview.response.parse(
        (
          await call(
            fx,
            f.importsPreview,
            {},
            {},
            {
              administrationId: HOLD,
              kind,
              documentId: 'fdc_fxany',
              target: 'books',
            },
          )
        ).body,
      ).import.preview;
    const bank = (await preview('camt053'))?.bank;
    expect(bank).toMatchObject({ iban: 'NL91ABNA0417164300', followsOn: true, addsUp: true });
    expect((bank?.opening ?? 0) + 121000 - 209480).toBe(bank?.closing);
    expect((await preview('xaf'))?.bank).toBeNull();
  });
});
