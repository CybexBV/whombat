/**
 * Whombat Finance over the session (session minor 28, docs/decisions/finance.md): a member's and an admin's session
 * have no Finance op (each resolves `unknown_op`) and can't open a finance document's upload or download stream; the
 * owner's session turns Finance on, reserves an upload, sends a document as an upload stream whose `stream_done` holds
 * the stored document, sends the same bytes again to the same document, and downloads the original. Needs Postgres:
 * sessions, people, invitations, uploads and documents are rows, and changes go through the commit pipeline.
 */
import { createHash } from 'node:crypto';
import { api } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { principals } from '../db/schema/index';
import { TEST_WAYS, type TestSessionClient, testIdentity } from '../managed/testing';
import { IDS } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';

const m = useManagedRuntime({ seed: true });
const B = { burrow: 'burrow-hq' };
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
type Ok = { t: 'result'; output: Record<string, unknown> };

let owner: TestSessionClient;

/** Someone the owner invited, joined on a new device. */
async function joined(name: string, role: 'member' | 'admin'): Promise<TestSessionClient> {
  const made = (await owner.request('members.invite', { name, access: 'talk', role })) as unknown as Ok;
  expect(made, JSON.stringify(made)).toMatchObject({ t: 'result' });
  const c = await m.client(testIdentity());
  const answer = (await c.request('enroll.invite.accept', {
    secret: (made.output as { secret: string }).secret,
    name,
    endpoint: { label: `${name}’s phone`, platform: 'web' },
  })) as unknown as Ok;
  const [p] = await m.t.services.db
    .select()
    .from(principals)
    .where(eq(principals.accountId, answer.output.accountId as string));
  expect(p?.memberAccess).not.toBeNull();
  return c;
}

/** Sends `bytes` as one finance document upload; the `stream_done` it ends with. */
async function upload(c: TestSessionClient, name: string, bytes: Uint8Array) {
  const reserved = (await c.request('finance.documentsUpload', {
    params: B,
    body: { name, size: bytes.length },
  })) as unknown as Ok;
  expect(reserved, JSON.stringify(reserved)).toMatchObject({ t: 'result' });
  const uploadId = (reserved.output.upload as { id: string }).id;
  const opened = await c.open({
    kind: 'upload',
    target: { type: 'finance-document', ...B, uploadId },
    size: bytes.length,
    chunkSize: 65_536,
  });
  expect(opened.answer).toMatchObject({ t: 'opened', meta: { kind: 'upload', received: 0 } });
  c.send({ t: 'chunk', stream: opened.stream, index: 0, offset: 0, size: bytes.length, sha256: sha(bytes) });
  await c.writeWithCredit(opened.stream, bytes);
  await c.waitFor((x) => x.t === 'chunk_ack' && x.stream === opened.stream);
  c.frame({ type: 'end', streamId: opened.stream });
  return c.waitFor((x) => (x.t === 'stream_done' || x.t === 'error') && x.stream === opened.stream);
}

beforeAll(async () => {
  m.runtime.trust.ways = () => TEST_WAYS;
  owner = await m.client(await m.enroll(IDS.mara));
});

describe('Finance on a session', () => {
  it('has no Finance op for a member or an admin', async () => {
    for (const role of ['member', 'admin'] as const) {
      const c = await joined(role === 'admin' ? 'Ada' : 'Noor', role);
      for (const endpoint of Object.values(api.finance))
        expect(await c.request(endpoint.id, { params: B }), `${endpoint.id} as ${role}`).toMatchObject({
          t: 'error',
          code: 'unknown_op',
        });
      const down = await c.open({
        kind: 'download',
        resource: { type: 'finance-document', ...B, documentId: 'fdc_aaaaaaaaaaaa' },
      });
      expect(down.answer, role).not.toMatchObject({ t: 'opened' });
      const up = await c.open({
        kind: 'upload',
        target: { type: 'finance-document', ...B, uploadId: 'fup_aaaaaaaaaaaa' },
        size: 10,
        chunkSize: 65_536,
      });
      expect(up.answer, role).not.toMatchObject({ t: 'opened' });
    }
  });

  it('lets the owner send a document, keeps the same bytes once, and gives the original back', async () => {
    expect(await owner.request('finance.setEnabled', { params: B, body: { enabled: true } })).toMatchObject({
      t: 'result',
      output: { enabled: true },
    });
    const bytes = new TextEncoder().encode('%PDF-1.4\nAcme Supplies B.V. 2027-002\n%%EOF\n');
    const first = await upload(owner, 'invoice.pdf', bytes);
    expect(first, JSON.stringify(first)).toMatchObject({
      t: 'stream_done',
      size: bytes.length,
      sha256: sha(bytes),
      output: { duplicate: false, document: { sha256: sha(bytes), mediaType: 'application/pdf' } },
    });
    const documentId = (first as unknown as { output: { document: { id: string } } }).output.document.id;
    const second = await upload(owner, 'invoice-again.pdf', bytes);
    expect(second).toMatchObject({
      t: 'stream_done',
      output: { duplicate: true, document: { id: documentId } },
    });

    const down = await owner.open({
      kind: 'download',
      resource: { type: 'finance-document', ...B, documentId },
    });
    expect(down.answer).toMatchObject({
      t: 'opened',
      meta: { kind: 'download', size: bytes.length, sha256: sha(bytes), contentType: 'application/pdf' },
    });
    const got = await owner.readStream(down.stream);
    expect(got.reset).toBeNull();
    expect(Buffer.from(got.bytes)).toEqual(Buffer.from(bytes));
  });
});
