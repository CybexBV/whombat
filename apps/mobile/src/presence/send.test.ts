import { createClient } from '@whombat/client';
import { createFakeAppliance } from '@whombat/client/fake';
import { createSecureSession } from '@whombat/client/session';
import {
  type HousePresenceResponse,
  HousePresenceSetBody,
  type HousePresenceSnapshotEntry,
  projectMyPresence,
  projectPeoplePresence,
} from '@whombat/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createPresenceEngine } from './engine';
import { type PresenceTarget, presenceRegionId } from './model';
import { createPresenceSender, type PresenceLink } from './send';

const SPOT = { lat: 52, lon: 5, radiusM: 150 };
const ME = 'prn_me';
const OTHER = 'prn_other';

/**
 * A box with one house and two people, answering `house.presence` and `house.presence.set` with the same rules the
 * server uses (`projectMyPresence`, `projectPeoplePresence`): what a report becomes for that person.
 */
function fakeBox(opts: { sharing?: boolean; spot?: typeof SPOT | null } = {}) {
  const spot = opts.spot === undefined ? SPOT : opts.spot;
  const rows: Record<string, HousePresenceSnapshotEntry> = {
    [ME]: {
      principalId: ME,
      name: 'Sam',
      sharing: opts.sharing ?? true,
      reportedState: null,
      reportedAt: null,
      stateChangedAt: null,
      backgroundAllowed: true,
    },
    [OTHER]: {
      principalId: OTHER,
      name: 'Anna',
      sharing: true,
      reportedState: 'home',
      reportedAt: new Date().toISOString(),
      stateChangedAt: null,
      backgroundAllowed: true,
    },
  };
  const sets: unknown[] = [];
  const presence = (): HousePresenceResponse => ({
    houseId: 'hse_1',
    spot,
    me: projectMyPresence(rows[ME] ?? null),
    people:
      projectPeoplePresence(Object.values(rows), {
        role: 'owner',
        permissions: { see: true, control: true, cameras: true, doors: true, alerts: true, technical: true },
      } as never) ?? [],
  });
  const appliance = createFakeAppliance({
    handle: async (op, input) => {
      if (op === 'house.presence') return { status: 200, body: presence() };
      if (op === 'house.presence.set') {
        const body = (input as { body: unknown }).body;
        sets.push(body);
        const parsed = HousePresenceSetBody.safeParse(body);
        if (!parsed.success)
          return { status: 400, body: { error: { code: 'validation_failed', message: 'Invalid.' } } };
        const me = rows[ME] as HousePresenceSnapshotEntry;
        if (parsed.data.seenAt && Date.parse(parsed.data.seenAt) > Date.now() + 5 * 60_000)
          return {
            status: 400,
            body: {
              error: { code: 'bad_request', message: 'Future.', details: { code: 'invalid_timestamp' } },
            },
          };
        if (!me.sharing && parsed.data.state)
          return {
            status: 400,
            body: {
              error: { code: 'bad_request', message: 'Not sharing.', details: { code: 'not_sharing' } },
            },
          };
        if (parsed.data.state && parsed.data.seenAt) {
          if (!me.reportedAt || parsed.data.seenAt >= me.reportedAt) {
            if (me.reportedState !== parsed.data.state) me.stateChangedAt = parsed.data.seenAt;
            me.reportedState = parsed.data.state;
            me.reportedAt = parsed.data.seenAt;
          }
        }
        if (typeof parsed.data.backgroundAllowed === 'boolean')
          me.backgroundAllowed = parsed.data.backgroundAllowed;
        return { status: 200, body: { me: projectMyPresence(me) } };
      }
      return { status: 404, body: { error: { code: 'not_found', message: 'No.' } } };
    },
  });
  return {
    appliance,
    sets,
    presence,
    stopSharing: () => Object.assign(rows[ME] as object, { sharing: false }),
  };
}

const opened: { close(): void }[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

/** A short session to the fake box over the real secure channel, as the phone opens one in the background. */
function opener(box: ReturnType<typeof fakeBox>, counts = { opens: 0 }) {
  return async (): Promise<PresenceLink> => {
    counts.opens += 1;
    const session = createSecureSession({ connector: box.appliance.connector });
    opened.push(session);
    await new Promise<void>((resolve, reject) => {
      const off = session.onState((s) => {
        if (s.status === 'open') {
          off();
          resolve();
        } else if (s.status === 'closed') {
          off();
          reject(new Error(s.reason));
        }
      });
      session.connect();
    });
    return { client: createClient({ session }), close: () => session.close() };
  };
}

const target = (): PresenceTarget => ({
  key: 'org_a/dev_home',
  orgId: 'org_a',
  device: 'dev_home',
  peerId: 'peer_home',
  registry: 'acct_1',
  community: false,
  burrow: 'thuis',
  houseId: 'hse_1',
  spot: SPOT,
  seen: null,
  sent: null,
  backgroundTold: true,
  reporter: null,
});

describe('a report from the phone reaching its box', () => {
  it('lands as Home, then Away, for that person, over a session of its own, and carries no location', async () => {
    const box = fakeBox();
    let stored: PresenceTarget[] = [];
    let fix: { lat: number; lon: number; accuracyM: number } | null = { lat: 52.0001, lon: 5, accuracyM: 10 };
    const engine = createPresenceEngine({
      store: {
        read: async () => stored,
        write: async (t) => {
          stored = t;
        },
      },
      sender: createPresenceSender({ open: opener(box), live: () => undefined }),
      os: {
        access: async () => 'always',
        fix: async () => fix,
        watch: async () => {},
        watching: async () => true,
        renewals: async () => {},
      },
    });
    const { seen: _s, sent: _t, backgroundTold: _b, reporter: _r, ...house } = target();
    await engine.start(house, { backgroundTold: true });
    const meHome = box.presence().people.find((p) => p.principalId === ME);
    expect(meHome?.status).toBe('home');
    expect(box.presence().people.find((p) => p.principalId === OTHER)?.status).toBe('home');

    fix = { lat: 52.03, lon: 5, accuracyM: 10 };
    await engine.regionEvent({ identifier: presenceRegionId('outer', 'org_a/dev_home'), event: 'exit' });
    expect(box.presence().people.find((p) => p.principalId === ME)?.status).toBe('away');
    // Anna's own state is hers: Sam's phone never touches it.
    expect(box.presence().people.find((p) => p.principalId === OTHER)?.status).toBe('home');

    expect(box.sets).toHaveLength(2);
    for (const body of box.sets) {
      expect(Object.keys(body as object).sort()).toEqual(['seenAt', 'state']);
    }
  });

  it('stops when the box says sharing is off, and waits when the box can’t be reached', async () => {
    const box = fakeBox({ sharing: false });
    const counts = { opens: 0 };
    const sender = createPresenceSender({ open: opener(box, counts), live: () => undefined });
    const body = { state: 'home' as const, seenAt: new Date().toISOString() };
    expect(await sender.send(target(), body)).toEqual({ outcome: 'stopped' });
    expect(box.sets).toEqual([]);

    const locked = createPresenceSender({ open: async () => null, live: () => undefined });
    expect(await locked.send(target(), body)).toEqual({ outcome: 'later' });
    const forgotten = createPresenceSender({ open: async () => 'gone', live: () => undefined });
    expect(await forgotten.send(target(), body)).toEqual({ outcome: 'stopped' });
  });

  it('stops without reporting when the house’s circle was cleared', async () => {
    const box = fakeBox({ spot: null });
    const sender = createPresenceSender({ open: opener(box), live: () => undefined });
    const body = { state: 'away' as const, seenAt: new Date().toISOString() };
    expect(await sender.send(target(), body)).toEqual({ outcome: 'stopped' });
    expect(box.sets).toEqual([]);
  });

  it('goes over the open app’s own connection when it has one', async () => {
    const box = fakeBox();
    const counts = { opens: 0 };
    const link = await opener(box)();
    const sender = createPresenceSender({
      open: opener(box, counts),
      live: () => ({ open: () => true, client: link.client }),
    });
    const refreshed: string[] = [];
    const result = await sender.send(target(), { state: 'away', seenAt: new Date().toISOString() });
    expect(result).toEqual({ outcome: 'sent' });
    expect(counts.opens).toBe(0);
    expect(box.presence().me.status).toBe('away');

    // The open screen reads the person's state again after a report over its connection.
    const told = createPresenceSender({
      open: opener(box, counts),
      live: () => ({ open: () => true, client: link.client, sent: (burrow) => refreshed.push(burrow) }),
    });
    expect(await told.send(target(), { state: 'home', seenAt: new Date().toISOString() })).toEqual({
      outcome: 'sent',
    });
    expect(refreshed).toEqual(['thuis']);
  });

  it('gives the box a presence-only key once, over the phone’s own session, where the phone needs one', async () => {
    const box = fakeBox();
    const link = await opener(box)();
    const given: { burrow: string; publicKey: string }[] = [];
    const register = async (input: { burrow: string; publicKey: string }) => {
      given.push(input);
      return { peerId: 'peer_key_1' };
    };
    const keys = { ensure: async () => ({ publicKey: 'ab'.repeat(32), peerId: 'peer_key_1' }) };
    const body = () => ({ state: 'home' as const, seenAt: new Date().toISOString() });

    const sender = createPresenceSender({
      open: async () => ({ ...link, kind: 'device', register, close: () => {} }),
      live: () => undefined,
      keys,
    });
    expect(await sender.send(target(), body())).toMatchObject({ outcome: 'sent', reporter: 'peer_key_1' });
    expect(given).toEqual([{ burrow: 'thuis', publicKey: 'ab'.repeat(32) }]);
    // The box has it: not given again.
    expect(await sender.send({ ...target(), reporter: 'peer_key_1' }, body())).not.toHaveProperty('reporter');
    expect(given).toHaveLength(1);

    // Over the open app's connection too; a phone that reads its own key while locked gives none.
    const viaLive = createPresenceSender({
      open: async () => null,
      live: () => ({ open: () => true, client: link.client, register }),
      keys,
    });
    expect(await viaLive.send(target(), body())).toEqual({ outcome: 'sent', reporter: 'peer_key_1' });
    const android = createPresenceSender({
      open: async () => null,
      live: () => ({ open: () => true, client: link.client, register }),
    });
    expect(await android.send(target(), body())).toEqual({ outcome: 'sent' });
    expect(given).toHaveLength(2);
  });

  it('reports through the presence-only key while locked, and waits when the box no longer has it', async () => {
    const box = fakeBox();
    const link = await opener(box)();
    const reporter = (client = link.client) =>
      createPresenceSender({
        open: async () => ({ client, kind: 'reporter', close: () => {} }),
        live: () => undefined,
      });
    const keyed = { ...target(), reporter: 'peer_key_1' };
    const body = { state: 'away' as const, seenAt: new Date().toISOString() };

    // The box answers with the person's state and the circle: the engine learns sharing and the circle from them.
    const withSpot = {
      request: async () => ({ status: 'ok', data: { me: box.presence().me, spot: SPOT }, eventIds: [] }),
    } as unknown as PresenceLink['client'];
    expect(await reporter(withSpot).send(keyed, body)).toEqual({
      outcome: 'sent',
      box: { sharing: true, spot: SPOT, houseId: 'hse_1' },
    });
    // Nothing but Home or Away goes this way.
    expect(await reporter().send(keyed, { backgroundAllowed: false })).toEqual({ outcome: 'later' });

    // The key went (sharing off, the device removed): the report waits, and the key is given up.
    const gone = {
      request: async () => {
        throw Object.assign(new Error('gone'), {
          code: 'forbidden',
          status: 403,
          details: { code: 'presence_key_gone' },
        });
      },
    } as unknown as PresenceLink['client'];
    expect(await reporter(gone).send(keyed, body)).toEqual({ outcome: 'later', reporterLost: true });
    const lost = createPresenceSender({ open: async () => 'reporter_lost', live: () => undefined });
    expect(await lost.send(keyed, body)).toEqual({ outcome: 'later', reporterLost: true });
  });

  it('reads the box’s refusals: sharing off elsewhere stops, a bad clock drops the report', async () => {
    const box = fakeBox();
    const link = await opener(box)();
    const sender = createPresenceSender({
      open: async () => null,
      live: () => ({ open: () => true, client: link.client }),
    });
    // The phone's clock runs an hour ahead.
    const ahead = new Date(Date.now() + 60 * 60_000).toISOString();
    expect(await sender.send(target(), { state: 'home', seenAt: ahead })).toEqual({ outcome: 'refused' });
    box.stopSharing();
    expect(await sender.send(target(), { state: 'home', seenAt: new Date().toISOString() })).toEqual({
      outcome: 'stopped',
    });
    // A body that could never pass isn't sent at all.
    expect(await sender.send(target(), { state: 'home' } as never)).toEqual({ outcome: 'refused' });
  });
});
