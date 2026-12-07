/**
 * Bring in's zip upload (`home-import`, session minor 106; docs/decisions/home.md) through a real session: an owner's
 * zip is written to a file of its own and answered with its id, which `import.preview` reads once. Members, a zip too
 * big and one that doesn't match its sha256 are refused, and nothing of it lands in the database.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { principals } from '../db/schema/index';
import { TEST_WAYS, testIdentity } from '../managed/testing';
import { IDS } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import { HOME_IMPORT_MAX_BYTES, homeImportUploads } from './import-uploads';

const m = useManagedRuntime({ seed: true });
let mara: Awaited<ReturnType<typeof m.enroll>>;

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const CHUNK = 65_536;

beforeAll(async () => {
  // An invite's link needs an address to name.
  m.runtime.trust.ways = () => TEST_WAYS;
  mara = await m.enroll(IDS.mara);
});

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(check()).toBe(true);
}

type Client = Awaited<ReturnType<typeof m.client>>;

/** A zip up the session's upload stream: its `opened` (or refusal) and its last word. */
async function send(c: Client, bytes: Buffer, options: { size?: number; sha256?: string } = {}) {
  const { stream, answer } = await c.open({
    kind: 'upload',
    target: { type: 'home-import', burrow: 'burrow-hq' },
    size: options.size ?? bytes.length,
    sha256: options.sha256 ?? sha(bytes),
    chunkSize: CHUNK,
  });
  if (answer.t !== 'opened') return { answer, done: null };
  for (let index = 0; index * CHUNK < bytes.length; index++) {
    const piece = bytes.subarray(index * CHUNK, (index + 1) * CHUNK);
    c.send({ t: 'chunk', stream, index, offset: index * CHUNK, size: piece.length, sha256: sha(piece) });
    await c.writeWithCredit(stream, piece);
  }
  c.frame({ type: 'end', streamId: stream });
  const done = await c.waitFor(
    (x) => (x.t === 'stream_done' || x.t === 'error') && (x as { stream?: number }).stream === stream,
  );
  return { answer, done };
}

describe('Bring in’s zip upload', () => {
  it('keeps an owner’s zip under an id of its own, read once', async () => {
    const c = await m.client(mara);
    const zip = randomBytes(CHUNK * 2 + 500);
    const { answer, done } = await send(c, zip);
    expect(answer).toMatchObject({ t: 'opened', meta: { kind: 'upload', received: 0 } });
    expect(done).toMatchObject({ t: 'stream_done', size: zip.length, sha256: sha(zip) });
    const id = (done as unknown as { output: { upload: string } }).output.upload;
    expect(id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);

    const store = homeImportUploads(m.t.services);
    expect(store.ids()).toContain(id);
    const path = store.take(id);
    expect(path && readFileSync(path).equals(zip)).toBe(true);
    expect(store.take(id)).toBeNull();
    // Whoever takes it deletes it.
    expect(path && existsSync(path)).toBe(true);
    if (path) rmSync(path);
    expect(store.files()).toEqual([]);
  });

  it('refuses a zip that is too big or doesn’t match its sha256, and keeps nothing of it', async () => {
    const c = await m.client(mara);
    const store = homeImportUploads(m.t.services);
    const before = store.files().length;
    const big = await send(c, Buffer.alloc(1), { size: HOME_IMPORT_MAX_BYTES + 1 });
    expect(big.answer).toMatchObject({ t: 'error', code: 'stream_refused', details: { code: 'too_big' } });

    const zip = randomBytes(1000);
    const wrong = await send(c, zip, { sha256: sha(Buffer.from('another zip')) });
    expect(wrong.done).toMatchObject({ t: 'error', details: { code: 'upload_integrity' } });
    await until(() => store.files().length === before);
  });

  it('refuses members', async () => {
    const owner = await m.client(mara);
    const made = (await owner.request('members.invite', { name: 'Bram', access: 'talk' })) as unknown as {
      t: string;
      output: { secret: string };
    };
    expect(made, JSON.stringify(made)).toMatchObject({ t: 'result' });
    const c = await m.client(testIdentity());
    const joined = (await c.request('enroll.invite.accept', {
      secret: made.output.secret,
      name: 'Bram',
      endpoint: { label: 'Bram’s phone', platform: 'web' },
    })) as unknown as { output: { accountId: string } };
    const [p] = await m.t.services.db
      .select()
      .from(principals)
      .where(eq(principals.accountId, joined.output.accountId));
    expect(p?.memberAccess).not.toBeNull();

    const { answer } = await send(c, randomBytes(100));
    expect(answer, JSON.stringify(answer)).toMatchObject({
      t: 'error',
      code: 'stream_refused',
      details: { code: 'not_allowed' },
    });
  });
});
