/**
 * Switching Finance off cuts off what is underway (docs/architecture/finance.md, The switch): a read that was switched
 * off while it read answers `finance_off`, and a document download that is still sending stops with `forbidden`.
 * Needs Postgres: the switch is a row written through the commit pipeline, and the test lands the switch-off between
 * a route's reads through the real database client and over a real session.
 */
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { drizzleFor } from '../db/client';
import { burrows, principals } from '../db/schema/index';
import { STREAM_RESET } from '../managed/ports';
import { TEST_WAYS, type TestSessionClient } from '../managed/testing';
import type { HandlerContext } from '../routes/define';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { afterFirst } from '../test/after-first';
import { useManagedRuntime } from '../test/managed';
import { financeRoutes } from './routes/index';

const m = useManagedRuntime({ seed: true });
const B = { burrow: 'burrow-hq' };
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
type Ok = { t: 'result'; output: Record<string, unknown> };

let owner: TestSessionClient;
let adminId = '';

async function switchTo(enabled: boolean): Promise<void> {
  expect(await owner.request('finance.setEnabled', { params: B, body: { enabled } })).toMatchObject({
    t: 'result',
    output: { enabled },
  });
}

/** Sends `bytes` as one finance document; the stored document's id. */
async function upload(name: string, bytes: Uint8Array): Promise<string> {
  const reserved = (await owner.request('finance.documentsUpload', {
    params: B,
    body: { name, size: bytes.length },
  })) as unknown as Ok;
  expect(reserved, JSON.stringify(reserved)).toMatchObject({ t: 'result' });
  const uploadId = (reserved.output.upload as { id: string }).id;
  const opened = await owner.open({
    kind: 'upload',
    target: { type: 'finance-document', ...B, uploadId },
    size: bytes.length,
    chunkSize: 1_048_576,
  });
  expect(opened.answer).toMatchObject({ t: 'opened' });
  owner.send({
    t: 'chunk',
    stream: opened.stream,
    index: 0,
    offset: 0,
    size: bytes.length,
    sha256: sha(bytes),
  });
  await owner.writeWithCredit(opened.stream, bytes);
  await owner.waitFor((x) => x.t === 'chunk_ack' && x.stream === opened.stream);
  owner.frame({ type: 'end', streamId: opened.stream });
  const done = await owner.waitFor(
    (x) => (x.t === 'stream_done' || x.t === 'error') && x.stream === opened.stream,
  );
  expect(done, JSON.stringify(done)).toMatchObject({ t: 'stream_done' });
  return (done as unknown as { output: { document: { id: string } } }).output.document.id;
}

beforeAll(async () => {
  m.runtime.trust.ways = () => TEST_WAYS;
  owner = await m.client(await m.enroll(IDS.mara));
  await switchTo(true);
  const made = (await owner.request('finance.administrationsCreate', {
    params: B,
    body: {
      name: 'Switch',
      legalName: 'Voorbeeld Holding B.V.',
      legalForm: 'B.V.',
      country: 'NL',
      registrationId: null,
      vatId: null,
      vatTaxNumber: null,
      tradeNames: [],
      addresses: [],
      formerNames: [],
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2027-01-01',
      vatPeriod: 'quarter',
      officialFiler: 'accountant',
      officialFilerNote: null,
    },
  })) as unknown as Ok;
  expect(made, JSON.stringify(made)).toMatchObject({ t: 'result' });
  adminId = (made.output.administration as { id: string }).id;
});

describe('switching Finance off', () => {
  it('sends nothing a read found once Finance was switched off while it read', async () => {
    await switchTo(true);
    const route = financeRoutes.find((r) => r.endpoint.id === 'finance.accountsList');
    if (!route) throw new Error('no route');
    const services = m.t.services;
    const [burrow] = await services.db.select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
    const [principal] = await services.db.select().from(principals).where(eq(principals.id, IDS.mara));
    const list = (db: typeof services.db) =>
      route.handler({
        params: { ...B, administrationId: adminId },
        query: { limit: 200 },
        body: {},
        auth: { account: null },
        access: { burrow, principal },
        services: { ...services, db },
      } as unknown as HandlerContext<typeof route.endpoint>);
    expect(await list(services.db)).toMatchObject({ accounts: expect.any(Array) });
    // The owner switches Finance off on another device right after the chart was read.
    const paused = drizzleFor(
      afterFirst(
        services.sql,
        (q) => q.includes('from "finance_accounts"'),
        () => switchTo(false),
      ),
    );
    await expect(list(paused)).rejects.toMatchObject({ extra: { details: { code: 'finance_off' } } });
  });

  it('stops a document download that is still sending', async () => {
    await switchTo(true);
    // Larger than the first window, so the box waits for the app's credit halfway through.
    const body = new TextEncoder().encode(`%PDF-1.4\n${'% Acme Supplies B.V.\n'.repeat(30_000)}%%EOF\n`);
    const documentId = await upload('large.pdf', body);
    owner.autoCredit = false;
    try {
      const down = await owner.open({
        kind: 'download',
        resource: { type: 'finance-document', ...B, documentId },
      });
      expect(down.answer).toMatchObject({ t: 'opened', meta: { size: body.length } });
      await switchTo(false);
      // The app reads on as if nothing happened.
      owner.autoCredit = true;
      const received = (owner.streamData.get(down.stream) ?? []).reduce((n, c) => n + c.length, 0);
      if (received > 0) owner.frame({ type: 'credit', streamId: down.stream, credit: received });
      const got = await owner.readStream(down.stream);
      expect(got.reset).toBe(STREAM_RESET.forbidden);
      expect(got.bytes.length).toBeLessThan(body.length);
    } finally {
      owner.autoCredit = true;
    }
  });
});
