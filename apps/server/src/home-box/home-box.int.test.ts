/**
 * Whombat Home pairing, key pinning, unpair, and realtime topic routing over real encrypted sessions
 * (docs/decisions/home.md). Needs Postgres: tests real ManagedRuntime sessions, owner/member authorization,
 * `burrow:` / `me:` / `homebox:` subscriptions, and confirms Whombat stores pairing only in its own file.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { topics } from '@whombat/core';
import { HOME_API } from '@whombat/home-api';
import { CALL_EXAMPLES } from '@whombat/home-api/examples';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { principals } from '../db/schema/index';
import { TEST_WAYS, type TestSessionClient, testIdentity } from '../managed/testing';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import { homeBoxPairingPath } from './store';
import { type FakeHomeBoxHandle, startFakeHomeBox } from './testing';

const pairingDir = mkdtempSync(join(tmpdir(), 'wb-home-int-'));
const pairingFile = homeBoxPairingPath(pairingDir);
let fakeBox: FakeHomeBoxHandle;

const m = useManagedRuntime({
  seed: true,
  homeBox: {
    pairingFilePath: pairingFile,
    discover: async (opts) => {
      if (!fakeBox) return [];
      const item = fakeBox.discovered();
      const want = opts?.state ?? 'waiting';
      return want === 'any' || item.state === want ? [item] : [];
    },
    link: {
      connectTimeoutMs: 1_000,
      handshakeTimeoutMs: 2_000,
      pingIntervalMs: 5_000,
      pongTimeoutMs: 2_000,
      reconnectBaseMs: 80,
      reconnectMaxMs: 200,
      postPairWaitMs: 2_000,
    },
  },
});

type Ok = { t: 'result'; output: Record<string, unknown> };

function homeBoxMsg(event: {
  type: string;
  [k: string]: unknown;
}): { kind?: string; paired?: boolean } | null {
  if (event.type !== 'homeBox.message') return null;
  const msg = event.message;
  return msg && typeof msg === 'object' ? (msg as { kind?: string; paired?: boolean }) : null;
}

describe('Whombat Home over the encrypted session', () => {
  let owner: TestSessionClient;
  let member: TestSessionClient;
  let memberPrincipalId: string;

  beforeAll(async () => {
    fakeBox = await startFakeHomeBox({
      initialLetters: 'KXQMTR',
      onAsk: async (frame) => {
        switch (frame.call) {
          case 'overview':
            return { ok: true, output: CALL_EXAMPLES.overview.output };
          case 'room':
            return { ok: true, output: CALL_EXAMPLES.room.output };
          case 'devices':
            return { ok: true, output: CALL_EXAMPLES.devices.output };
          case 'device':
            return { ok: true, output: CALL_EXAMPLES.device.output };
          case 'history':
            return { ok: true, output: CALL_EXAMPLES.history.output };
          case 'energy':
            return { ok: true, output: CALL_EXAMPLES.energy.output };
          case 'compare':
            return { ok: true, output: CALL_EXAMPLES.compare.output };
          case 'compare.homeIsRight':
            return { ok: true, output: CALL_EXAMPLES['compare.homeIsRight'].output };
          case 'settings':
            return { ok: true, output: CALL_EXAMPLES.settings.output };
          default:
            return { ok: false, error: { code: 'unknown_call', call: frame.call } };
        }
      },
    });
    m.runtime.trust.ways = () => TEST_WAYS;
    const ownerId = await m.enroll(IDS.mara);
    owner = await m.client(ownerId);

    const invite = (await owner.request('members.invite', { name: 'Bram', access: 'talk' })) as unknown as Ok;
    expect(invite).toMatchObject({ t: 'result' });
    member = await m.client(testIdentity());
    const joined = (await member.request('enroll.invite.accept', {
      secret: (invite.output as { secret: string }).secret,
      name: 'Bram',
      endpoint: { label: 'Bram phone', platform: 'web' },
    })) as unknown as Ok;
    const [row] = await m.t.services.db
      .select()
      .from(principals)
      .where(eq(principals.accountId, joined.output.accountId as string));
    memberPrincipalId = row?.id as string;
    expect(memberPrincipalId).toBeTruthy();
  });

  afterAll(async () => {
    await m.runtime.homeBox.close();
    await fakeBox?.close();
    rmSync(pairingDir, { recursive: true, force: true });
  });

  it('pairs via homeBox.call, streams live events to owner and member, enforces owners_only, unpairs, and re-pairs', async () => {
    // Subscribe owner (`burrow:` + `homebox:`) and member (`me:` + `homebox:`).
    owner.send({
      t: 'subscribe',
      sub: 's-owner',
      topics: [topics.burrow(TEST_BURROW_ID), topics.homebox(TEST_BURROW_ID)],
    });
    const ownerSub = await owner.waitFor((x) => x.t === 'subscribed' && x.sub === 's-owner');
    expect(ownerSub).toMatchObject({ denied: [] });

    member.send({
      t: 'subscribe',
      sub: 's-member',
      topics: [topics.me(memberPrincipalId), topics.homebox(TEST_BURROW_ID)],
    });
    const memberSub = await member.waitFor((x) => x.t === 'subscribed' && x.sub === 's-member');
    expect(memberSub).toMatchObject({ denied: [] });

    // Unpaired at start (off by default).
    expect(existsSync(pairingFile)).toBe(false);
    const status0 = (await owner.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'box.status',
      input: {},
    })) as unknown as Ok;
    expect(status0.output).toEqual({ ok: true, api: HOME_API, output: { paired: false } });

    // Member is refused `pair.begin`.
    const memberBegin = (await member.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'pair.begin',
      input: {},
    })) as unknown as Ok;
    expect(memberBegin.output).toEqual({ ok: false, api: HOME_API, error: { code: 'owners_only' } });

    // Owner discovers waiting Home box and pairs with its 6 letters.
    const begin = (await owner.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'pair.begin',
      input: {},
    })) as unknown as Ok;
    expect(begin.output).toMatchObject({
      ok: true,
      output: { waiting: [{ box: fakeBox.boxHandle, address: '127.0.0.1' }] },
    });

    const paired = (await owner.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'pair.prove',
      input: { box: fakeBox.boxHandle, letters: 'KXQMTR' },
    })) as unknown as Ok;
    expect(paired.output).toMatchObject({
      ok: true,
      output: {
        paired: true,
        homeBox: { key: fakeBox.peerId, fingerprint: fakeBox.fingerprint },
        link: { state: 'connected' },
      },
    });
    expect(existsSync(pairingFile)).toBe(true);

    // Owner gets `pairing: true` on `burrow:` and member gets it on `me:`.
    await owner.waitFor(
      (x) =>
        x.t === 'event' &&
        x.topic === topics.burrow(TEST_BURROW_ID) &&
        homeBoxMsg(x.event)?.kind === 'pairing' &&
        homeBoxMsg(x.event)?.paired === true,
    );
    await member.waitFor(
      (x) =>
        x.t === 'event' &&
        x.topic === topics.me(memberPrincipalId) &&
        homeBoxMsg(x.event)?.kind === 'pairing' &&
        homeBoxMsg(x.event)?.paired === true,
    );

    // Member can call every read-only Home section call, refused on owner-only calls (`compare.homeIsRight`, `settings`, `unpair`).
    for (const [call, input] of [
      ['overview', {}],
      ['room', CALL_EXAMPLES.room.input],
      ['devices', CALL_EXAMPLES.devices.input],
      ['device', CALL_EXAMPLES.device.input],
      ['history', CALL_EXAMPLES.history.input],
      ['energy', {}],
      ['compare', {}],
    ] as const) {
      const ownerRes = (await owner.request('homeBox.call', {
        api: HOME_API,
        lang: 'en',
        call,
        input,
      })) as unknown as Ok;
      expect(ownerRes.output, `owner ${call}`).toMatchObject({ ok: true });
      const memberRes = (await member.request('homeBox.call', {
        api: HOME_API,
        lang: 'en',
        call,
        input,
      })) as unknown as Ok;
      expect(memberRes.output, `member ${call}`).toMatchObject({ ok: true });
    }

    for (const [call, input] of [
      ['compare.homeIsRight', CALL_EXAMPLES['compare.homeIsRight'].input],
      ['settings', {}],
    ] as const) {
      const ownerRes = (await owner.request('homeBox.call', {
        api: HOME_API,
        lang: 'en',
        call,
        input,
      })) as unknown as Ok;
      expect(ownerRes.output, `owner ${call}`).toMatchObject({ ok: true });
      const memberRes = (await member.request('homeBox.call', {
        api: HOME_API,
        lang: 'en',
        call,
        input,
      })) as unknown as Ok;
      expect(memberRes.output, `member ${call}`).toEqual({
        ok: false,
        api: HOME_API,
        error: { code: 'owners_only' },
      });
    }

    const memberUnpair = (await member.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'unpair',
      input: {},
    })) as unknown as Ok;
    expect(memberUnpair.output).toEqual({ ok: false, api: HOME_API, error: { code: 'owners_only' } });

    // Live Home box messages (`values`, `changed`) flow to BOTH owner and member on `homebox:<burrowId>`
    // without bumping Postgres read-cache revision (`bus.globalRevision`).
    const revBefore = m.t.services.bus.globalRevision();
    const cursorBeforeLive = (ownerSub as { cursor?: string }).cursor;
    await fakeBox.sendLive({
      kind: 'values',
      at: '2026-12-12T14:35:00+01:00',
      changes: [
        {
          value: 'kitchen-thermostat.temperature',
          device: 'kitchen-thermostat',
          reading: { kind: 'number', value: 22.3, unit: '°C' },
          compare: 'matches',
        },
      ],
    });
    await owner.waitFor(
      (x) =>
        x.t === 'event' &&
        x.topic === topics.homebox(TEST_BURROW_ID) &&
        homeBoxMsg(x.event)?.kind === 'values',
    );
    await member.waitFor(
      (x) =>
        x.t === 'event' &&
        x.topic === topics.homebox(TEST_BURROW_ID) &&
        homeBoxMsg(x.event)?.kind === 'values',
    );
    expect(m.t.services.bus.globalRevision()).toBe(revBefore);

    await fakeBox.sendLive({ kind: 'changed', what: ['devices'] });
    await owner.waitFor(
      (x) =>
        x.t === 'event' &&
        x.topic === topics.homebox(TEST_BURROW_ID) &&
        homeBoxMsg(x.event)?.kind === 'changed',
    );
    await member.waitFor(
      (x) =>
        x.t === 'event' &&
        x.topic === topics.homebox(TEST_BURROW_ID) &&
        homeBoxMsg(x.event)?.kind === 'changed',
    );

    // Unpair from Whombat side: deletes pairing file, purges buffered `homebox:` frames, and notifies owner + member.
    const unpaired = (await owner.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'unpair',
      input: {},
    })) as unknown as Ok;
    expect(unpaired.output).toEqual({ ok: true, api: HOME_API, output: { unpaired: true } });
    expect(existsSync(pairingFile)).toBe(false);

    // After unpair, Home section calls answer `not_paired`, and resuming `homebox:` from before the live
    // values replays zero erased Home frames.
    const afterUnpairOverview = (await owner.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'overview',
      input: {},
    })) as unknown as Ok;
    expect(afterUnpairOverview.output).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'not_paired' },
    });

    const replayedHomeEvents: unknown[] = [];
    owner.send({
      t: 'subscribe',
      sub: 's-owner-after-unpair',
      topics: [topics.homebox(TEST_BURROW_ID)],
      after: cursorBeforeLive,
    });
    const afterSub = await owner.waitFor((x) => x.t === 'subscribed' && x.sub === 's-owner-after-unpair');
    expect(afterSub).toMatchObject({ denied: [] });
    await m.runtime.events.flushed();
    for (const f of owner.received) {
      if (f.t === 'event' && f.sub === 's-owner-after-unpair') replayedHomeEvents.push(f);
    }
    expect(replayedHomeEvents).toEqual([]);

    await owner.waitFor(
      (x) =>
        x.t === 'event' &&
        x.topic === topics.burrow(TEST_BURROW_ID) &&
        homeBoxMsg(x.event)?.kind === 'pairing' &&
        homeBoxMsg(x.event)?.paired === false,
    );
    await member.waitFor(
      (x) =>
        x.t === 'event' &&
        x.topic === topics.me(memberPrincipalId) &&
        homeBoxMsg(x.event)?.kind === 'pairing' &&
        homeBoxMsg(x.event)?.paired === false,
    );

    // The Home box heard the unpairing and shows new letters (set here so the test knows them); owner pairs again.
    fakeBox.unpairLocally('PRTVWX');
    const begin2 = (await owner.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'pair.begin',
      input: {},
    })) as unknown as Ok;
    expect(begin2.output).toMatchObject({ ok: true });

    const paired2 = (await owner.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'pair.prove',
      input: { box: fakeBox.boxHandle, letters: 'PRTVWX' },
    })) as unknown as Ok;
    expect(paired2.output).toMatchObject({
      ok: true,
      output: { paired: true, link: { state: 'connected' } },
    });
  });

  it('enforces drain, cancellation, deadline, and rate limiting on homeBox.call', async () => {
    // Drain check: refused while the box is draining for an update.
    const settle = m.t.services.maintenance.settleMs;
    m.t.services.maintenance.settleMs = 20;
    m.t.services.maintenance.drain('update', m.t.services.clock(), {
      requestId: 'home-drain-test',
      scope: 'all',
      leaseMs: 60_000,
    });
    try {
      const drained = await owner.request('homeBox.call', {
        api: HOME_API,
        lang: 'en',
        call: 'box.status',
        input: {},
      });
      expect(drained).toMatchObject({ t: 'error', code: 'unavailable' });
    } finally {
      m.t.services.maintenance.resume('home-drain-test');
      m.t.services.maintenance.settleMs = settle;
    }

    // Cancellation and deadline checks: refused before execution.
    const ownerPeer = await m.enroll(IDS.mara);
    const principal = await m.runtime.trust.identify(ownerPeer.peerId, ownerPeer.publicKey);
    const { RequestControl } = await import('../managed/dispatcher');

    const cancelledControl = new RequestControl(null);
    cancelledControl.cancelled = true;
    const cancelledAnswers: unknown[] = [];
    await m.runtime.dispatcher.handle(
      principal,
      {
        id: 'req_cancelled_home',
        op: 'homeBox.call',
        input: { api: HOME_API, lang: 'en', call: 'box.status', input: {} },
      },
      { accepted: () => {}, result: (a) => cancelledAnswers.push(a) },
      cancelledControl,
    );
    expect(cancelledAnswers[0]).toMatchObject({ type: 'error', code: 'cancelled' });

    const expiredAnswers: unknown[] = [];
    await m.runtime.dispatcher.handle(
      principal,
      {
        id: 'req_expired_home',
        op: 'homeBox.call',
        input: { api: HOME_API, lang: 'en', call: 'box.status', input: {} },
      },
      { accepted: () => {}, result: (a) => expiredAnswers.push(a) },
      new RequestControl(new Date(m.t.services.clock().getTime() - 1_000)),
    );
    expect(expiredAnswers[0]).toMatchObject({ type: 'error', code: 'deadline_exceeded' });

    // Pairing rate limit: flooding `pair.begin` from one device hits `rate_limited`.
    const flooder = await m.client(ownerPeer);
    let sawRateLimited = false;
    for (let i = 0; i < 25; i++) {
      const res = await flooder.request('homeBox.call', {
        api: HOME_API,
        lang: 'en',
        call: 'pair.begin',
        input: {},
      });
      if (res.t === 'error' && res.code === 'rate_limited') {
        sawRateLimited = true;
        break;
      }
    }
    expect(sawRateLimited).toBe(true);
  });
});
