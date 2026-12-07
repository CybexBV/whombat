/**
 * Home API 2 end-to-end integration tests over real encrypted Whombat sessions (`ManagedRuntime`, Postgres,
 * `SessionEventLog`, `SessionConnection`; docs/decisions/home.md).
 *
 * Needs Postgres: verifies real owner/member session authorization, `me:<ownerPrincipal>` link updates,
 * session-owned `homebox:<tunnel>` subscriptions (denying any other session with `not_found`), automatic tunnel
 * teardown on session close, 1.x version cutover, and proves Whombat cannot read a tunnelled request.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { notificationPreferencesOf, type PushPayload, topics } from '@whombat/core';
import { HOME_API as HOME_API_V1 } from '@whombat/home-api';
import {
  HOME_API,
  homeTunnelTopic,
  type PeerIdString,
  type TunnelClosedWhy,
  type TunnelId,
} from '@whombat/home-api/v2';
import { CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { generateIdentity } from '@whombat/secure-channel';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accounts, burrows, principals } from '../db/schema/index';
import { TEST_WAYS, type TestSessionClient, testIdentity } from '../managed/testing';
import type { ControlPushOptions } from '../push/sender';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import { homeLinkFilePath } from './store';
import {
  type FakeHomeBoxV2Handle,
  joinTestHomeBoxOverPipe,
  openTestAppSessionOverPipe,
  startFakeHomeBoxV2,
  type TestSealedPipe,
} from './testing';

const linksDir = mkdtempSync(join(tmpdir(), 'wb-home-v2-int-'));
let fakeBox: FakeHomeBoxV2Handle;

const m = useManagedRuntime({
  seed: true,
  homeBox: {
    linksDir,
    discover: async () => (fakeBox ? [fakeBox.discovered()] : []),
    link: {
      connectTimeoutMs: 1_000,
      handshakeTimeoutMs: 2_000,
      pingIntervalMs: 5_000,
      pongTimeoutMs: 2_000,
      reconnectBaseMs: 60,
      reconnectMaxMs: 150,
      addWaitMs: 3_000,
    },
  },
});

type Ok = { t: 'result'; output: Record<string, unknown> };

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

/** Opens a real `TestSealedPipe` over a `TestSessionClient` (real Noise XX Whombat session). */
async function openTestClientTunnelPipe(
  client: TestSessionClient,
  to: { to: 'letters'; box: string } | { to: 'home_box'; box: PeerIdString },
): Promise<{ pipe: TestSealedPipe; tunnel: TunnelId }> {
  const res = (await client.request('homeBox.call', {
    api: HOME_API,
    lang: 'en',
    call: 'tunnel.open',
    input: to,
  })) as unknown as Ok;
  expect(res).toMatchObject({ t: 'result', output: { ok: true } });
  const tunnel = (res.output.output as { tunnel: TunnelId }).tunnel;
  const topic = homeTunnelTopic(tunnel);
  const subId = `tun_${tunnel.slice(3, 11)}`;

  let closed = false;
  let nextSendSeq = 0;
  const dataListeners = new Set<(b: Uint8Array) => void>();
  const closeListeners = new Set<(why: TunnelClosedWhy) => void>();
  const early: Uint8Array[] = [];

  // Subscribe to `homebox:<tunnel>` and wait for `subscribed` ack with no denial.
  client.send({ t: 'subscribe', sub: subId, topics: [topic] });
  const ack = (await client.waitFor((x) => x.t === 'subscribed' && x.sub === subId)) as {
    t: 'subscribed';
    denied: Array<{ topic: string; reason: string }>;
  };
  expect(ack.denied).toEqual([]);

  // Pump incoming `homebox:<tunnel>` events from `client.received` as they arrive.
  let cursor = 0;
  const pump = setInterval(() => {
    while (cursor < client.received.length) {
      const msg = client.received[cursor++] as {
        t?: string;
        topic?: string;
        event?: { type?: string; message?: { kind?: string; data?: string; why?: TunnelClosedWhy } };
      };
      if (msg.t !== 'event' || msg.topic !== topic || msg.event?.type !== 'homeBox.message') continue;
      const body = msg.event.message;
      if (body?.kind === 'sealed' && typeof body.data === 'string') {
        const bytes = new Uint8Array(Buffer.from(body.data, 'base64'));
        if (dataListeners.size === 0) early.push(bytes);
        else for (const l of dataListeners) l(bytes);
      } else if (body?.kind === 'sealed_closed') {
        if (!closed) {
          closed = true;
          clearInterval(pump);
          for (const l of closeListeners) l(body.why ?? 'closed');
        }
      }
    }
  }, 5);
  pump.unref?.();

  const pipe: TestSealedPipe = {
    async send(bytes) {
      if (closed) throw new Error('Pipe closed');
      const seq = nextSendSeq++;
      const data = Buffer.from(bytes).toString('base64');
      const sent = (await client.request('homeBox.call', {
        api: HOME_API,
        lang: 'en',
        call: 'tunnel.send',
        input: { tunnel, seq, data },
      })) as unknown as Ok;
      expect(sent).toMatchObject({ t: 'result', output: { ok: true, output: { sent: true } } });
    },
    onData(listener) {
      dataListeners.add(listener);
      for (const chunk of early.splice(0)) listener(chunk);
      return () => dataListeners.delete(listener);
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(pump);
      client.send({ t: 'unsubscribe', sub: subId });
      await client
        .request('homeBox.call', {
          api: HOME_API,
          lang: 'en',
          call: 'tunnel.close',
          input: { tunnel },
        })
        .catch(() => {});
    },
  };
  return { pipe, tunnel };
}

describe('Home API 2 over real encrypted Whombat sessions', () => {
  let owner: TestSessionClient;
  let ownerSecondDevice: TestSessionClient;
  let member: TestSessionClient;
  let memberPrincipalId: string;

  beforeAll(async () => {
    fakeBox = await startFakeHomeBoxV2({
      initialLetters: 'KXQMTR',
      onAppCall: async (frame, sess) => {
        if (frame.call === 'overview') return { ok: true, output: CALL_EXAMPLES.overview.output };
        if (frame.call === 'me.rename') {
          const nextName = (frame.input as { name: string }).name;
          return {
            ok: true,
            output: {
              person: sess.person,
              name: nextName,
              role: sess.role,
              since: '2026-12-12T10:00:00.000Z',
              ways: [
                {
                  way: sess.way,
                  kind: 'browser',
                  name: 'Mara browser',
                  key: sess.appKey,
                  since: '2026-12-12T10:00:00.000Z',
                  lastSeen: null,
                  jobs: [],
                  thisOne: true,
                },
              ],
            },
          };
        }
        return { ok: false, error: { code: 'unknown_call', call: frame.call } };
      },
    });
    m.runtime.trust.ways = () => TEST_WAYS;

    const ownerId1 = await m.enroll(IDS.mara);
    const ownerId2 = await m.enroll(IDS.mara);
    owner = await m.client(ownerId1);
    ownerSecondDevice = await m.client(ownerId2);

    const invite = (await owner.request('members.invite', { name: 'Teo', access: 'talk' })) as unknown as Ok;
    expect(invite).toMatchObject({ t: 'result' });
    member = await m.client(testIdentity());
    const joined = (await member.request('enroll.invite.accept', {
      secret: (invite.output as { secret: string }).secret,
      name: 'Teo',
      endpoint: { label: 'Teo browser', platform: 'web' },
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
    rmSync(linksDir, { recursive: true, force: true });
  });

  it('claims via letters tunnel, links via boxes.add, isolates tunnels per session, proves unreadability, and cleans up on session close', async () => {
    const busFrames: Array<{ topic: string; event: unknown }> = [];
    const offBus = m.t.services.bus.onFrame((f) => busFrames.push({ topic: f.topic, event: f.event }));

    // Subscribe owner (`me:`) and member (`me:`). Note old 1.x `homebox:<burrowId>` is denied `not_found`.
    owner.send({
      t: 'subscribe',
      sub: 's-owner-me',
      topics: [topics.me(IDS.mara), topics.homebox(TEST_BURROW_ID)],
    });
    const ownerSub = await owner.waitFor((x) => x.t === 'subscribed' && x.sub === 's-owner-me');
    expect(ownerSub).toMatchObject({
      denied: [{ topic: topics.homebox(TEST_BURROW_ID), reason: 'not_found' }],
    });

    member.send({ t: 'subscribe', sub: 's-member-me', topics: [topics.me(memberPrincipalId)] });
    const memberSub = await member.waitFor((x) => x.t === 'subscribed' && x.sub === 's-member-me');
    expect(memberSub).toMatchObject({ denied: [] });

    // 1.x call hears `unsupported_version` with `whoMustUpdate: 'whombat'`.
    const v1Res = (await owner.request('homeBox.call', {
      api: HOME_API_V1,
      lang: 'en',
      call: 'box.status',
      input: {},
    })) as unknown as Ok;
    expect(v1Res.output).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'unsupported_version', homeBox: HOME_API, whoMustUpdate: 'whombat' },
    });

    // Member is refused `boxes` (`not_allowed`), but MAY run `join.find`.
    const memberBoxes = (await member.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'boxes',
      input: {},
    })) as unknown as Ok;
    expect(memberBoxes.output).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'not_allowed', need: 'owner' },
    });

    const memberFind = (await member.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'join.find',
      input: {},
    })) as unknown as Ok;
    expect(memberFind.output).toMatchObject({
      ok: true,
      output: { waiting: [{ box: fakeBox.boxHandle, claimed: false }] },
    });

    // Owner's app claims the Home box through a real `letters` tunnel, naming this Whombat's content PeerId as link.
    const appIdentity = await generateIdentity();
    const { pipe: lettersPipe } = await openTestClientTunnelPipe(owner, {
      to: 'letters',
      box: fakeBox.boxHandle,
    });
    const joined = await joinTestHomeBoxOverPipe({
      pipe: lettersPipe,
      appIdentity,
      letters: 'KXQMTR',
      name: 'Mara Okafor',
      joiner: { kind: 'browser', device: 'Mara browser' },
      link: { key: m.appliance.peerId as PeerIdString, device: 'Home Whombat' },
    });
    expect(joined.ok).toBe(true);

    // Owner calls `boxes.add`: Whombat links using its content identity and emits `links` + `link` on `me:mara` only.
    const added = (await owner.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'boxes.add',
      input: { box: fakeBox.peerId, via: { route: 'home_network', handle: fakeBox.boxHandle } },
    })) as unknown as Ok;
    expect(added.output).toMatchObject({
      ok: true,
      output: {
        state: 'linked',
        box: fakeBox.peerId,
        name: 'Linden Lane',
        link: { state: 'connected' },
        you: { name: 'Mara Okafor', role: 'owner' },
      },
    });
    expect(existsSync(homeLinkFilePath(linksDir, fakeBox.peerId))).toBe(true);

    const ownerLinkEv = await owner.waitFor(
      (x) =>
        x.t === 'event' &&
        x.topic === topics.me(IDS.mara) &&
        (x.event as { type?: string; message?: { kind?: string } }).type === 'homeBox.message' &&
        (x.event as { message?: { kind?: string } }).message?.kind === 'links',
    );
    expect(ownerLinkEv).toBeTruthy();

    // Member NEVER receives the owner's `links` / `link` events.
    expect(
      member.received.some(
        (x) => x.t === 'event' && (x.event as { type?: string }).type === 'homeBox.message',
      ),
    ).toBe(false);

    // Owner opens a sealed app session through a real `home_box` tunnel over the real Whombat session!
    const { pipe: appPipe, tunnel } = await openTestClientTunnelPipe(owner, {
      to: 'home_box',
      box: fakeBox.peerId,
    });

    // SESSION ISOLATION: BOTH owner's second device AND member are denied `homebox:<tunnel>` and `tunnel.send/close`!
    ownerSecondDevice.send({ t: 'subscribe', sub: 's-steal-owner2', topics: [homeTunnelTopic(tunnel)] });
    const stealOwner2 = await ownerSecondDevice.waitFor(
      (x) => x.t === 'subscribed' && x.sub === 's-steal-owner2',
    );
    expect(stealOwner2).toMatchObject({
      denied: [{ topic: homeTunnelTopic(tunnel), reason: 'not_found' }],
    });

    member.send({ t: 'subscribe', sub: 's-steal-member', topics: [homeTunnelTopic(tunnel)] });
    const stealMember = await member.waitFor((x) => x.t === 'subscribed' && x.sub === 's-steal-member');
    expect(stealMember).toMatchObject({
      denied: [{ topic: homeTunnelTopic(tunnel), reason: 'not_found' }],
    });

    const stealSend = (await ownerSecondDevice.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'tunnel.send',
      input: { tunnel, seq: 99, data: 'AAEC' },
    })) as unknown as Ok;
    expect(stealSend.output).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'not_found', what: 'tunnel' },
    });

    // Run real sealed Home API 2 calls + sealed live message + unreadability proof!
    const appSession = await openTestAppSessionOverPipe({
      box: fakeBox.peerId,
      pipe: appPipe,
      identity: appIdentity,
    });
    expect(appSession.state()).toMatchObject({ state: 'open', route: 'whombat' });

    const overview = await appSession.call('overview', {});
    expect(overview).toEqual(CALL_EXAMPLES.overview.output);

    const CANARY = 'INT-SECRET-CANARY-3b8f91e2';
    const renamed = (await appSession.call('me.rename', { name: CANARY })) as { name: string };
    expect(renamed.name).toBe(CANARY);

    // Receive a sealed `live` message from the Home box inside the app session (never on Whombat's bus in plaintext!).
    const liveGot: unknown[] = [];
    appSession.onLive((ev) => liveGot.push(ev));
    await fakeBox.sendAppLive(appIdentity.peerId as PeerIdString, { kind: 'changed', what: ['rooms'] });
    await waitFor(() => liveGot.length === 1);
    expect(liveGot[0]).toEqual({ type: 'message', seq: 0, message: { kind: 'changed', what: ['rooms'] } });

    // Verify neither CANARY nor 'me.rename' nor appIdentity.peerId ever appeared on Whombat's bus!
    const busText = busFrames
      .map((f) => {
        const msg = (f.event as { message?: { data?: string } }).message;
        const decoded = typeof msg?.data === 'string' ? Buffer.from(msg.data, 'base64').toString('utf8') : '';
        return `${JSON.stringify(f)}\n${decoded}`;
      })
      .join('\n');
    expect(busText).not.toContain(CANARY);
    expect(busText).not.toContain('me.rename');
    expect(busText).not.toContain(appIdentity.peerId);

    // Closing the opening Whombat session automatically closes its tunnels on the server.
    expect(m.runtime.homeBox.activeTunnelCount()).toBe(1);
    owner.close();
    await waitFor(() => m.runtime.homeBox.activeTunnelCount() === 0);

    await appSession.close();
    offBus();

    // `notify` box_ask uses the owner's real burrow slug, localizes EN/NL, and hides the joiner's name when previews are off.
    const [burrowRow] = await m.t.services.db
      .select({ slug: burrows.slug })
      .from(burrows)
      .where(eq(burrows.id, TEST_BURROW_ID));
    expect(burrowRow?.slug).toBeTruthy();
    const realBurrowSlug = burrowRow?.slug ?? '';
    expect(realBurrowSlug).not.toBe('home');

    const [ownerRow] = await m.t.services.db
      .select({ accountId: principals.accountId, preferences: accounts.preferences })
      .from(principals)
      .innerJoin(accounts, eq(accounts.id, principals.accountId))
      .where(eq(principals.id, IDS.mara));
    const ownerAccountId = ownerRow?.accountId ?? '';
    expect(ownerAccountId).toBeTruthy();
    const origPreferences = ownerRow?.preferences ?? { theme: 'system' as const, timeZone: null };
    const baseNotifications = notificationPreferencesOf(origPreferences);

    const pushed: Array<{ to: readonly string[]; payload: PushPayload; options?: ControlPushOptions }> = [];
    const origControl = m.t.services.push.control;
    m.t.services.push.control = async (to, payload, options) => {
      pushed.push({ to, payload, options });
    };
    try {
      // 1) English owner, previews on (default)
      const enNotify = await fakeBox.sendBoxAsk(m.appliance.peerId as PeerIdString, 'notify', {
        what: 'join_waiting',
        join: 'hj_abcdefghijklmnop',
        name: 'Teo Lindholm',
        until: '2026-12-12T10:15:00Z',
      });
      expect(enNotify).toEqual({ ok: true, output: { told: true } });
      expect(pushed).toHaveLength(1);
      expect(pushed[0]?.to).toEqual([IDS.mara]);
      expect(pushed[0]?.payload.burrow).toBe(realBurrowSlug);
      expect(pushed[0]?.payload.preview).toBeUndefined();
      expect(pushed[0]?.payload.body).toContain('Teo Lindholm');
      expect(pushed[0]?.options?.preview?.body).toContain('Teo Lindholm');

      // 2) Dutch owner, previews on
      await m.t.services.db
        .update(accounts)
        .set({ preferences: { ...origPreferences, locale: 'nl' } })
        .where(eq(accounts.id, ownerAccountId));
      const nlNotify = await fakeBox.sendBoxAsk(m.appliance.peerId as PeerIdString, 'notify', {
        what: 'join_waiting',
        join: 'hj_bcdefghijklmnopq',
        name: 'Teo Lindholm',
        until: '2026-12-12T10:15:00Z',
      });
      expect(nlNotify).toEqual({ ok: true, output: { told: true } });
      expect(pushed).toHaveLength(2);
      expect(pushed[1]?.payload.burrow).toBe(realBurrowSlug);
      expect(pushed[1]?.payload.body).toContain('Teo Lindholm');
      expect(pushed[1]?.payload.body).toContain('Home-box');
      expect(pushed[1]?.options?.preview?.body).toContain('Home-box');

      // 3) Owner with previews turned off: joiner's name must NOT appear anywhere, generic localized line used
      await m.t.services.db
        .update(accounts)
        .set({
          preferences: {
            ...origPreferences,
            locale: 'nl',
            notifications: { ...baseNotifications, previews: false },
          },
        })
        .where(eq(accounts.id, ownerAccountId));
      const privateNotify = await fakeBox.sendBoxAsk(m.appliance.peerId as PeerIdString, 'notify', {
        what: 'join_waiting',
        join: 'hj_cdefghijklmnopqr',
        name: 'Teo SecretName',
        until: '2026-12-12T10:15:00Z',
      });
      expect(privateNotify).toEqual({ ok: true, output: { told: true } });
      expect(pushed).toHaveLength(3);
      expect(pushed[2]?.payload.burrow).toBe(realBurrowSlug);
      expect(pushed[2]?.payload.preview).toBe(false);
      expect(pushed[2]?.payload.title).toBe('Whombat');
      expect(pushed[2]?.options?.preview).toBeUndefined();
      expect(JSON.stringify(pushed[2])).not.toContain('Teo SecretName');
    } finally {
      m.t.services.push.control = origControl;
      await m.t.services.db
        .update(accounts)
        .set({ preferences: origPreferences })
        .where(eq(accounts.id, ownerAccountId));
    }

    // Unlink from owner's second device deletes the link file cleanly.
    const unlinked = (await ownerSecondDevice.request('homeBox.call', {
      api: HOME_API,
      lang: 'en',
      call: 'unlink',
      input: { box: fakeBox.peerId },
    })) as unknown as Ok;
    expect(unlinked.output).toEqual({ ok: true, api: HOME_API, output: { unlinked: true } });
    expect(existsSync(homeLinkFilePath(linksDir, fakeBox.peerId))).toBe(false);
  });
});
