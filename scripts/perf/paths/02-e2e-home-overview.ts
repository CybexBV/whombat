/**
 * Path 2 worker: `home.overview` end to end on a lived-in box, and the integrated phrasebook & wire cache.
 *
 *   --variant baseline  frozen pre-optimization baseline (`scripts/perf/baselines/02-home-overview-baseline.ts`):
 *                       linear `localizeTreeBaseline` / `localizePhraseBaseline`, and `ReadMemoCacheBaseline`
 *                       without single-flight or wire splicing (`encodeSessionMessage` + per-frame deflate)
 *   --variant 2a        integrated indexed phrasebook without memo (`localizeTreeUncached` / `localizePhraseUncached`)
 *   --variant 2b        integrated indexed phrasebook + byte-bounded GDPR-cleared phrase memo (`localizeTree` / `localizePhrase`)
 *   --variant 2c        integrated single-flight `ReadMemoCache` keeping validated `(outputJson, etag)` + `spliceResult`
 *   --only <groups>     `overview`, `localize`, `wire` (comma separated). Defaults: baseline all three, 2a and 2b
 *                       `localize`, 2c `wire`. An ABBA comparison passes the candidate's groups to both sides.
 *   --quick             a few samples each (smoke)
 *   --check             no timings: the facts `tests/02-home-overview.int.test.ts` asserts
 *
 * Needs `PERF_DATABASE_URL` (a disposable Postgres 17). Prints `__PERF_JSON__` and the payloads.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CATALOG } from '@whombat/core';
import { SESSION_MAX_DECOMPRESSED_CONTROL_BYTES, SESSION_PROTOCOL } from '@whombat/protocol';
import { decodeApplianceMessage, encodeSessionMessage } from '@whombat/protocol/session';
import { asc, eq, sql } from 'drizzle-orm';
import { sendMessage } from '../../../apps/server/src/commands/messages.ts';
import { loadBurrowRow } from '../../../apps/server/src/commit/pipeline.ts';
import { loadConfig } from '../../../apps/server/src/config.ts';
import { accounts, catalogConnections } from '../../../apps/server/src/db/schema/index.ts';
import {
  type HomeViewer,
  homeOverview,
  homeShowsConnection,
} from '../../../apps/server/src/home/overview.ts';
import { tServer } from '../../../apps/server/src/i18n/catalog.ts';
import { clearLocaleCache } from '../../../apps/server/src/i18n/locale.ts';
import {
  clearPhraseMemo,
  localizePhrase,
  localizePhraseUncached,
  localizeTree,
  localizeTreeUncached,
  phraseMemoStats,
} from '../../../apps/server/src/i18n/phrases.ts';
import { MemoryMailer } from '../../../apps/server/src/mail/mailer.ts';
import {
  computeContentEtagWithSize,
  ReadMemoCache,
  spliceResult,
} from '../../../apps/server/src/managed/read-cache.ts';
import type { SessionPrincipal } from '../../../apps/server/src/managed/trust.ts';
import { compressControlPayload } from '../../../apps/server/src/managed/wire-compression.ts';
import { loadPrincipalRow } from '../../../apps/server/src/read/principals.ts';
import { loadSeedWorld } from '../../../apps/server/src/seed/load.ts';
import { IDS, TEST_BURROW_ID, testWorld } from '../../../apps/server/src/seed/test-world.ts';
import { createServices, type Services, silentLogger } from '../../../apps/server/src/services.ts';
import {
  localizePhraseBaseline,
  localizeTreeBaseline,
  ReadMemoCacheBaseline,
} from '../baselines/02-home-overview-baseline.ts';
import { type BenchmarkOptions, measureSyncWorkload, measureWorkload } from '../lib/harness.ts';
import { createPerfDb, type PerfDbHandle } from '../lib/pg-lease.ts';
import { SeededRng } from '../lib/prng.ts';
import type { WorkerPayload } from '../lib/runner-process.ts';
import {
  fillTemplate,
  HOME_LIMITS_COPY,
  NAME_FILLS,
  phraseSample,
  phraseTemplates,
  rotatedPool,
} from '../prototypes/02-home-overview.ts';

/* The lived-in world ------------------------------------------------------------------------------------------- */

export interface LivedInHome {
  services: Services;
  viewer: HomeViewer;
  ownerAccountId: string;
  counts: { connections: number; needsReauth: number; approvals: number; asks: number };
  /** Sets the owner's (the oldest account's) language and forgets the cached one, as a restore does. */
  setOwnerLocale(locale: string | null): Promise<void>;
  close(): Promise<void>;
}

export interface LivedInOptions {
  connections?: number;
  approvals?: number;
  asks?: number;
}

/**
 * The test world plus a lived-in Home: `connections` services (about a third needing a new sign-in) whose glance lines
 * and facts are phrasebook English, `approvals` waiting approvals and `asks` open questions from the assistant in the
 * person's Chat (each in its own thread), all through the seed loader and the commit pipeline.
 */
export async function buildLivedInHome(
  handle: PerfDbHandle,
  rng: SeededRng,
  options: LivedInOptions = {},
): Promise<LivedInHome> {
  const nConnections = options.connections ?? 40;
  const nApprovals = options.approvals ?? 40;
  const nAsks = options.asks ?? 30;
  const dirs = ['files', 'backups', 'finance'].map((k) => mkdtempSync(join(tmpdir(), `wb-perf-${k}-`)));
  const config = loadConfig({
    WHOMBAT_FILES_DIR: dirs[0],
    WHOMBAT_BACKUP_FILES_DIR: dirs[1],
    WHOMBAT_FINANCE_DIR: dirs[2],
    DATABASE_URL: handle.url,
    NODE_ENV: 'production',
    WHOMBAT_MASTER_KEY: Buffer.alloc(32, 0x42).toString('base64'),
    RUNNER_TOKEN: 'perf-synthetic-runner-token-0123456789abcdef',
    WHOMBAT_CONTENT_KEY_FILE: join(dirs[0] as string, 'content.key'),
    WHOMBAT_MANAGER_SOCKET: join(dirs[0] as string, 'manager.sock'),
    WHOMBAT_ADMIN_SOCKET: join(dirs[0] as string, 'admin.sock'),
    LOG_LEVEL: 'silent',
  });
  const services = createServices({ config, sql: handle.sql, mailer: new MemoryMailer(), log: silentLogger });
  const world = testWorld();
  // Each extra approval is the seeded one again under its own number, with its own signed request event.
  const base = world.approvals?.[0];
  const asked = world.events?.find((e) => e.id === base?.eventId);
  if (base && asked) {
    for (let i = 0; i < nApprovals; i++) {
      const name = rng.pick(NAME_FILLS);
      const id = `apr_perf-${i}`;
      const number = 100 + i;
      world.approvals?.push({
        ...base,
        eventId: `evt_perf-apr-${i}`,
        id,
        number,
        title: `Restart ${name}`,
        question: `Restart ${name}?`,
        summary: `${rng.pick(['Running', 'Stopped', 'Update waiting'])} · ${fillTemplate('{n} containers', rng)}`,
      });
      world.events?.push({
        ...asked,
        id: `evt_perf-apr-${i}`,
        approvalId: id,
        text: `Asked to restart ${name}`,
        ref: { type: 'approval', number },
      });
    }
  }
  await loadSeedWorld(services, world);
  const templates = phraseTemplates().filter((t) => !t.template.includes('\n'));
  const entries = CATALOG.filter((e) => homeShowsConnection(e.id) && (e.use ?? 'agents') === 'agents');
  const now = services.clock();
  const rows = Array.from({ length: nConnections }, (_, i) => {
    const entry = entries[i % entries.length] as (typeof entries)[number];
    const reauth = i % 10 < 3;
    const status = rng.pick(['ok', 'ok', 'ok', 'warn', 'bad'] as const);
    return {
      id: `ccn_perf-${i}`,
      catalogId: entry.id,
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: `${entry.name} ${i}`,
      handle: `perf-${i}`,
      transport: entry.transport,
      signIn: 'token',
      baseUrl: `https://svc${i}.example.com`,
      status: reauth ? 'needs_reauth' : 'active',
      glance: {
        status,
        line: fillTemplate(rng.pick(templates).template, rng).slice(0, 160),
        ...(status !== 'ok'
          ? { reason: rng.pick(['Down', 'Failing', 'Update waiting', 'Disk is full']) }
          : {}),
        facts: Array.from({ length: 3 }, () => ({
          label: rng.pick(['Uptime', 'Clients', 'Updates', 'Running', 'Storage', 'Queued']),
          value: rng.pick(['40', 'on', '3 of 4', 'Running', 'Stopped']),
          note: fillTemplate(rng.pick(templates).template, rng).slice(0, 80),
        })),
      },
      glanceAt: now,
      checkedAt: now,
    };
  });
  await services.db.insert(catalogConnections).values(rows as never);
  for (let i = 0; i < nAsks; i++) {
    const thing = rng.pick(NAME_FILLS);
    await services.pipeline.commit(
      sendMessage,
      {
        conversationId: IDS.dmDusty,
        text: `${thing} has ${rng.int(2, 9)} updates waiting. Shall I install them tonight?`,
        suggestions: ['Yes, tonight', 'Not now'],
        asks: true,
      },
      { burrowId: TEST_BURROW_ID, actorId: IDS.dusty },
    );
  }
  await services.background.settle();
  const [owner] = await services.db
    .select({ id: accounts.id })
    .from(accounts)
    .orderBy(asc(accounts.createdAt))
    .limit(1);
  if (!owner) throw new Error('the test world has no account');
  const burrow = await loadBurrowRow(services.db, TEST_BURROW_ID);
  const principal = await loadPrincipalRow(services.db, IDS.mara);
  if (!burrow || !principal) throw new Error('the test world has no burrow or person');
  return {
    services,
    viewer: { burrow, principal },
    ownerAccountId: owner.id,
    counts: {
      connections: nConnections,
      needsReauth: rows.filter((r) => r.status === 'needs_reauth').length,
      approvals: nApprovals,
      asks: nAsks,
    },
    async setOwnerLocale(locale) {
      await services.db
        .update(accounts)
        .set({
          preferences:
            locale === null
              ? sql`coalesce(${accounts.preferences}, '{}'::jsonb) - 'locale'`
              : sql`coalesce(${accounts.preferences}, '{}'::jsonb) || jsonb_build_object('locale', ${locale}::text)`,
        })
        .where(eq(accounts.id, owner.id));
      clearLocaleCache(services);
    },
    async close() {
      await services.background.settle().catch(() => {});
      await services.github.idle().catch(() => {});
      services.github.close();
      services.typing.close();
      services.files.close();
      for (const d of dirs) rmSync(d, { recursive: true, force: true });
    },
  };
}

/* The session answer, as the dispatcher and the connection make it ------------------------------------------------ */

/** A session principal for the owner, as the dispatcher keys its read memo by. */
export function ownerPrincipal(home: LivedInHome, locale: string | null): SessionPrincipal {
  return {
    peerId: '12D3KooWPerfOwnerPeer',
    publicKey: '00'.repeat(32),
    endpoint: null,
    account: { id: home.ownerAccountId, preferences: locale ? { locale } : {} },
    authzGeneration: 1,
    protocolMinor: SESSION_PROTOCOL.minor,
  } as unknown as SessionPrincipal;
}

export interface WireAnswer {
  payload: Uint8Array;
  compressed: Uint8Array | null;
  etag: string | undefined;
}

/** Frozen pre-optimization answer to one `home.overview` request: memo without single-flight or wire splice. */
export async function baselineAnswer(
  services: Services,
  memo: ReadMemoCacheBaseline,
  memoKey: string,
  id: string,
  clientEtag: string | undefined,
  compute: () => Promise<unknown>,
): Promise<WireAnswer> {
  const nowMs = Date.now();
  let output: unknown;
  let etag: string;
  let bytes: number;
  const hit = memo.get(memoKey, nowMs);
  if (hit) {
    output = hit.output;
    etag = hit.etag;
    bytes = hit.bytes;
  } else {
    const busRev = services.bus.globalRevision();
    output = await compute();
    ({ etag, bytes } = memo.set(memoKey, output, busRev, nowMs));
  }
  const emitEtag = bytes >= 160;
  if (emitEtag && clientEtag === etag) {
    const payload = encodeSessionMessage(
      { t: 'result', id, kind: 'ok', output: null, etag, notModified: true },
      SESSION_MAX_DECOMPRESSED_CONTROL_BYTES,
    );
    return { payload, compressed: null, etag };
  }
  const payload = encodeSessionMessage(
    { t: 'result', id, kind: 'ok', output: (output ?? null) as never, ...(emitEtag ? { etag } : {}) },
    SESSION_MAX_DECOMPRESSED_CONTROL_BYTES,
  );
  return { payload, compressed: compressControlPayload(payload), etag: emitEtag ? etag : undefined };
}

/* The worker ------------------------------------------------------------------------------------------------- */

const VARIANTS = ['baseline', '2a', '2b', '2c'] as const;
type Variant = (typeof VARIANTS)[number];
const DEFAULT_GROUPS: Record<Variant, string[]> = {
  baseline: ['overview', 'localize', 'wire'],
  '2a': ['localize'],
  '2b': ['localize'],
  '2c': ['wire'],
};

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** Strings that differ between two trees of the same shape (how much a Dutch read really says in Dutch). */
function changedStrings(a: unknown, b: unknown): number {
  if (typeof a === 'string') return typeof b === 'string' && a !== b ? 1 : 0;
  if (Array.isArray(a) && Array.isArray(b))
    return a.reduce((n: number, v, i) => n + changedStrings(v, b[i]), 0);
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    let n = 0;
    for (const [k, v] of Object.entries(a)) n += changedStrings(v, (b as Record<string, unknown>)[k]);
    return n;
  }
  return 0;
}

async function main(): Promise<void> {
  const variant = argValue('--variant') as Variant | undefined;
  if (!variant || !VARIANTS.includes(variant))
    throw new Error(`--variant must be one of ${VARIANTS.join(', ')}`);
  const quick = process.argv.includes('--quick');
  const groups = new Set(argValue('--only')?.split(',') ?? DEFAULT_GROUPS[variant]);
  if (variant !== 'baseline' && groups.has('overview'))
    throw new Error('the overview group measures the server only: run it with --variant baseline');
  const asyncOpts: BenchmarkOptions = quick
    ? { warmupRuns: 1, minSamples: 3, maxSamples: 5, minWallMs: 5 }
    : {};
  const syncOpts: BenchmarkOptions = quick
    ? { warmupRuns: 2, minSamples: 4, maxSamples: 16, minWallMs: 10 }
    : {};
  const payloads: WorkerPayload[] = [];
  const push = (workload: string, stats: WorkerPayload['stats'], extra?: Record<string, unknown>) =>
    payloads.push({ variant, workload, stats, ...(extra ? { extra } : {}) });

  const handle = await createPerfDb('whombat_perf_home', 10);
  const rng = new SeededRng(0x02020202);
  let home: LivedInHome | null = null;
  try {
    home = await buildLivedInHome(handle, rng);
    const h = home;
    const minor = { protocolMinor: SESSION_PROTOCOL.minor };
    const overview = () => homeOverview(h.services, h.viewer, minor);
    await h.setOwnerLocale(null);
    const en = await overview();
    await h.setOwnerLocale('nl-NL');
    const nl = await overview();
    const dutch = changedStrings({ ...en, generatedAt: '' }, { ...nl, generatedAt: '' });
    if (dutch === 0)
      throw new Error('the Dutch overview says nothing in Dutch: the owner locale did not apply');
    const world = {
      ...h.counts,
      things: en.things.length,
      needsYouList: en.needsYouList?.length ?? 0,
      chats: en.chats.length,
      dutchStrings: dutch,
      overviewJsonBytes: JSON.stringify(nl).length,
      durability: handle.durability,
    };

    if (groups.has('overview')) {
      await h.setOwnerLocale(null);
      push('overview.en.miss', await measureWorkload(overview, asyncOpts), world);
      await h.setOwnerLocale('nl-NL');
      push('overview.nl.miss', await measureWorkload(overview, asyncOpts), world);
      const enMed = payloads.at(-2)?.stats.medianMs ?? 0;
      const nlMed = payloads.at(-1)?.stats.medianMs ?? 0;
      (payloads.at(-1) as WorkerPayload).extra = { ...world, dutchCostMsEstimate: nlMed - enMed };
    }

    if (groups.has('localize')) {
      const tree = { things: en.things, needsYouList: en.needsYouList, chats: en.chats };
      const opts = { max: HOME_LIMITS_COPY };
      const said =
        variant === '2a'
          ? (t: unknown) => localizeTreeUncached(t, 'nl-NL', opts)
          : variant === '2b'
            ? (t: unknown) => localizeTree(t, 'nl-NL', opts)
            : (t: unknown) => localizeTreeBaseline(t, 'nl-NL', opts);
      const phrase =
        variant === '2a'
          ? (s: string) => localizePhraseUncached(s, 'nl-NL')
          : variant === '2b'
            ? (s: string) => localizePhrase(s, 'nl-NL')
            : (s: string) => localizePhraseBaseline(s, 'nl-NL');
      // Exact before fast: the integrated path matches the frozen pre-optimization baseline string for string.
      const exact = JSON.stringify(said(tree)) === JSON.stringify(localizeTreeBaseline(tree, 'nl-NL', opts));
      if (!exact) throw new Error(`${variant} localized the lived-in tree differently from the baseline`);
      const memoStats = () => (variant === '2b' ? phraseMemoStats() : null);

      clearPhraseMemo();
      push('localize.overviewTree.nl', await measureSyncWorkload(() => said(tree), syncOpts), {
        exact,
        memo: memoStats(),
      });
      push(
        'localize.overviewTree.nl.coldMemo',
        await measureSyncWorkload(() => said(tree), {
          ...syncOpts,
          beforeSample: () => clearPhraseMemo(),
        }),
        { memo: memoStats() },
      );

      const pool = rotatedPool(new SeededRng(0x20000), 24_000);
      const batch = 64;
      let at = 0;
      clearPhraseMemo();
      const before = phraseMemoStats();
      push(
        'localize.rotated24k.nl',
        await measureSyncWorkload(
          () => {
            let n = 0;
            for (let i = 0; i < batch; i++) {
              n += phrase(pool[at] as string).length;
              at = (at + 1) % pool.length;
            }
            return n;
          },
          { ...syncOpts, unitsPerCall: batch, unitName: 'phrases' },
        ),
        {
          uniqueStrings: pool.length,
          memo: memoStats(),
          memoHitRate:
            variant === '2b'
              ? (phraseMemoStats().hits - before.hits) /
                Math.max(1, phraseMemoStats().hits - before.hits + phraseMemoStats().misses - before.misses)
              : null,
        },
      );

      // A lived-in repeat mix: a few hundred strings, the common ones asked far more often.
      const templates = phraseTemplates();
      const lived = Array.from({ length: 400 }, () => phraseSample(rng, templates));
      const draws = Array.from(
        { length: 4096 },
        () => lived[Math.floor(lived.length * rng.next() ** 3)] as string,
      );
      let d = 0;
      push(
        'localize.livedRepeat.nl',
        await measureSyncWorkload(
          () => {
            let n = 0;
            for (let i = 0; i < batch; i++) {
              n += phrase(draws[d] as string).length;
              d = (d + 1) % draws.length;
            }
            return n;
          },
          { ...syncOpts, unitsPerCall: batch, unitName: 'phrases' },
        ),
        { memo: memoStats() },
      );
    }

    if (groups.has('wire')) {
      const principal = ownerPrincipal(h, 'nl-NL');
      const services = h.services;
      const readMemoBase = new ReadMemoCacheBaseline(services.bus);
      const baseKey = readMemoBase.key(principal, 'home.overview', {}, 'nl-NL');
      const shared = new ReadMemoCache(services.bus);
      const sharedKey = shared.key(principal, 'home.overview', {}, 'nl-NL');
      let req = 0;
      const nextId = () => `request-${(req++).toString(36).padStart(10, '0')}`;
      const answer = async (clientEtag?: string): Promise<WireAnswer> => {
        if (variant === '2c') {
          const outcome = await shared.read(sharedKey, overview);
          const read = outcome.kind === 'cached' ? outcome.entry : outcome.entry;
          if (!read) throw new Error('ReadMemoCache did not validate home.overview output');
          const out = spliceResult(nextId(), read, clientEtag);
          return { payload: out.payload, compressed: out.compressed, etag: read.etag };
        }
        return baselineAnswer(services, readMemoBase, baseKey, nextId(), clientEtag, overview);
      };
      const bump = () => services.bus.bumpRevision();
      const sizes = await answer();
      const extra = () => ({
        payloadBytes: sizes.payload.length,
        compressedBytes: sizes.compressed?.length ?? null,
        ...(variant === '2c'
          ? { computes: shared.computes, joins: shared.joins, hits: shared.hits }
          : { etagBytesFn: computeContentEtagWithSize.name }),
      });
      push('wire.miss', await measureWorkload(() => answer(), { ...asyncOpts, beforeSample: bump }), extra());
      await answer();
      push('wire.hit', await measureWorkload(() => answer(), asyncOpts), extra());
      const etag = (await answer()).etag;
      push('wire.notModified', await measureWorkload(() => answer(etag), asyncOpts), extra());
      push(
        'wire.concurrent8.miss',
        await measureWorkload(() => Promise.all(Array.from({ length: 8 }, () => answer())), {
          ...asyncOpts,
          beforeSample: bump,
          unitsPerCall: 8,
          unitName: 'requests',
        }),
        extra(),
      );
      readMemoBase.close();
      shared.close();
    }
  } finally {
    await home?.close();
    await handle.drop();
  }
  console.log(`__PERF_JSON__${JSON.stringify(payloads)}`);
}

/**
 * `--check`: what the integration test asserts, gathered in this bundled process (the server's own package exports
 * resolve here as they do in production): Home in the owner's language, and the 2c answers against the server's.
 */
async function check(): Promise<Record<string, unknown>> {
  const handle = await createPerfDb('whombat_perf_home_check', 10);
  let home: LivedInHome | null = null;
  try {
    home = await buildLivedInHome(handle, new SeededRng(0x2002));
    const h = home;
    const services = h.services;
    const overview = () => homeOverview(h.services, h.viewer, { protocolMinor: SESSION_PROTOCOL.minor });
    await h.setOwnerLocale(null);
    const enOut = await overview();
    const en = JSON.stringify(enOut);
    await h.setOwnerLocale('nl-NL');
    const nlOut = await overview();
    const nl = JSON.stringify(nlOut);
    const words = (['home.action.signInAgain', 'home.connection.signInLine'] as const).map((key) => {
      const dutch = tServer('nl-NL', key);
      return {
        key,
        differsFromEnglish: dutch !== tServer('en-GB', key),
        inDutch: nl.includes(dutch),
        inEnglish: en.includes(dutch),
      };
    });
    const changedLines = nlOut.things.filter((t, i) => t.line && t.line !== enOut.things[i]?.line).length;

    // Integrated 2c ReadMemoCache + spliceResult against frozen baseline answer, for several request ids.
    const principal = ownerPrincipal(h, 'nl-NL');
    const memo = new ReadMemoCacheBaseline(services.bus);
    const baseKey = memo.key(principal, 'home.overview', {}, 'nl-NL');
    const shared = new ReadMemoCache(services.bus);
    const sharedKey = shared.key(principal, 'home.overview', {}, 'nl-NL');
    services.bus.bumpRevision();
    const readOutcome = await shared.read(sharedKey, overview);
    const read = readOutcome.kind === 'cached' ? readOutcome.entry : readOutcome.entry;
    if (!read) throw new Error('ReadMemoCache did not validate home.overview output');
    const output = JSON.parse(read.outputJson) as unknown;
    const answers = [];
    for (const id of ['request-00000001', 'request-00000002', 'another_request-3xyz']) {
      const mine = spliceResult(id, read, undefined);
      const theirs = await baselineAnswer(services, memo, baseKey, id, undefined, async () => output);
      const decoded = decodeApplianceMessage(mine.payload);
      answers.push({
        id,
        sameBytes: Buffer.from(mine.payload).equals(Buffer.from(theirs.payload)),
        sameCompressedBytes:
          !!mine.compressed &&
          !!theirs.compressed &&
          Buffer.from(mine.compressed).equals(Buffer.from(theirs.compressed)),
        decodedId: decoded.ok && decoded.message.t === 'result' ? decoded.message.id : null,
        decodedEtag: decoded.ok && decoded.message.t === 'result' ? (decoded.message.etag ?? null) : null,
      });
    }
    const not = spliceResult('request-00000004', read, read.etag);
    const notWant = encodeSessionMessage(
      { t: 'result', id: 'request-00000004', kind: 'ok', output: null, etag: read.etag, notModified: true },
      SESSION_MAX_DECOMPRESSED_CONTROL_BYTES,
    );
    let badIdRefused = false;
    try {
      spliceResult('bad id with spaces', read, undefined);
    } catch {
      badIdRefused = true;
    }
    memo.close();
    shared.close();

    // Single flight: callers that ask together share one run; one that gives up stops nobody else's.
    const flight = new ReadMemoCache(services.bus);
    const flightKey = 'owner|nl-NL|home.overview|{}';
    services.bus.bumpRevision();
    let runs = 0;
    const compute = async () => {
      runs += 1;
      return overview();
    };
    const gaveUp = new AbortController();
    const reads = Array.from({ length: 6 }, (_, i) =>
      flight.read(flightKey, compute, { nowMs: Date.now(), signal: i === 0 ? gaveUp.signal : undefined }),
    );
    gaveUp.abort(new Error('caller left'));
    const settled = await Promise.allSettled(reads);
    const others = settled.slice(1).map((r) => (r.status === 'fulfilled' ? r.value.entry : null));
    const runsTogether = runs;
    await flight.read(flightKey, compute);
    const runsAfterKeptRead = runs;
    await services.pipeline.commit(
      sendMessage,
      {
        conversationId: IDS.dmDusty,
        text: 'Should I restart the fresh-marker-box tonight?',
        suggestions: ['Yes', 'No'],
        asks: true,
      },
      { burrowId: TEST_BURROW_ID, actorId: IDS.dusty },
    );
    await services.background.settle();
    const freshOutcome = await flight.read(flightKey, compute);
    const fresh = freshOutcome.kind === 'cached' ? freshOutcome.entry : freshOutcome.entry;
    if (!fresh) throw new Error('ReadMemoCache did not validate fresh home.overview output');
    // What the read says now, straight from the server, without the time it was made.
    const stable = (json: string) => JSON.stringify({ ...(JSON.parse(json) as object), generatedAt: '' });
    const now = stable(JSON.stringify(await overview()));
    flight.close();
    return {
      counts: h.counts,
      needsYouList: enOut.needsYouList?.length ?? 0,
      enHasThing: en.includes('ccn_perf-0'),
      words,
      changedLines,
      etagMatchesServer: read.etag === computeContentEtagWithSize(output).etag,
      answers,
      notModifiedSameBytes: not.notModified && Buffer.from(not.payload).equals(Buffer.from(notWant)),
      badIdRefused,
      abortedRejected: settled[0]?.status === 'rejected',
      othersShareOne: others.every((r) => r !== null && r === others[0]),
      runsTogether,
      runsAfterKeptRead,
      computes: flight.computes,
      joins: flight.joins,
      hits: flight.hits,
      runsAfterBusMoved: runs,
      freshIsCurrent: stable(fresh.outputJson) === now,
      oldIsCurrent: others[0] ? stable(others[0].outputJson) === now : null,
    };
  } finally {
    await home?.close();
    await handle.drop();
  }
}

// Runs only as a worker (`--variant`) or a check (`--check`).
if (process.argv.includes('--check')) {
  check().then(
    (facts) => {
      console.log(`__PERF_JSON__${JSON.stringify(facts)}`);
      process.exit(0);
    },
    (err: unknown) => {
      console.error(err);
      process.exit(1);
    },
  );
} else if (process.argv.includes('--variant')) {
  main().then(
    () => process.exit(0),
    (err: unknown) => {
      console.error(err);
      process.exit(1);
    },
  );
}
