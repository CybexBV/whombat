/**
 * Path 2 on a real Postgres 17 (40 services, about 60 Inbox items): Home really speaks Dutch when the owner's (oldest) account says `nl-NL`, and the 2c
 * shared read answers each request with the same bytes and ETag the server sends, fresh after the bus moves.
 * It needs Postgres because the overview is read from a lived-in database through the server's own reads. The server
 * runs bundled in a child process (`paths/02-e2e-home-overview.ts --check`), where its package exports resolve as in
 * production; this file asserts the facts it reports.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type BundledWorker, bundleWorker, runWorkerProcess } from '../lib/runner-process.ts';

let worker: BundledWorker | undefined;
let facts: Record<string, unknown>;

beforeAll(async () => {
  worker = await bundleWorker(`${import.meta.dirname}/../paths/02-e2e-home-overview.ts`);
  facts = (await runWorkerProcess(worker.bundlePath, ['--check'], {}, 300_000)) as unknown as Record<
    string,
    unknown
  >;
}, 320_000);

afterAll(() => worker?.cleanup());

describe('home.overview in the owner’s language', () => {
  it('is English by default and Dutch once the oldest account says nl-NL', () => {
    expect(facts.counts).toMatchObject({ connections: 40, approvals: 40, asks: 30 });
    expect(facts.needsYouList as number).toBeGreaterThanOrEqual(55);
    expect(facts.enHasThing).toBe(true);
    const words = facts.words as {
      key: string;
      differsFromEnglish: boolean;
      inDutch: boolean;
      inEnglish: boolean;
    }[];
    expect(words.length).toBe(2);
    for (const w of words)
      expect(w, w.key).toMatchObject({ differsFromEnglish: true, inDutch: true, inEnglish: false });
    // Phrasebook English stored on things (glance lines) comes out Dutch too.
    expect(facts.changedLines as number).toBeGreaterThan(5);
  });
});

describe('2c shared read', () => {
  it('answers each request id with the server’s bytes, deflate and ETag', () => {
    expect(facts.etagMatchesServer).toBe(true);
    const answers = facts.answers as Record<string, unknown>[];
    expect(answers.length).toBe(3);
    for (const a of answers) {
      expect(a).toMatchObject({ sameBytes: true, sameCompressedBytes: true, decodedId: a.id });
      expect(typeof a.decodedEtag).toBe('string');
    }
    expect(facts.notModifiedSameBytes).toBe(true);
    expect(facts.badIdRefused).toBe(true);
  });

  it('computes once for callers that ask together, survives an abort and is fresh after the bus moves', () => {
    expect(facts).toMatchObject({
      abortedRejected: true,
      othersShareOne: true,
      runsTogether: 1,
      joins: 5,
      runsAfterKeptRead: 1,
      hits: 1,
      runsAfterBusMoved: 2,
      computes: 2,
      freshIsCurrent: true,
      oldIsCurrent: false,
    });
  });
});
