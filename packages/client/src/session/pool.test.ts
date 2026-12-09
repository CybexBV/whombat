import { HOME_API } from '@whombat/home-api/v2';
import { CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { HOME_V2_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import type { WhombatClient } from '../http/client';
import type { KnownAppliance } from '../managed/registry';
import { createSessionPool } from './pool';
import type { ApplianceSession, ConnectionState, SessionInfo } from './types';

function makeAppliance(device: string, name: string, over: Partial<KnownAppliance> = {}): KnownAppliance {
  return {
    device,
    orgId: 'org_1',
    name,
    peerId: `12D3KooW${device}`,
    pinSource: 'claim',
    enrolled: true,
    kitPending: false,
    ownAddress: `https://${device}.whombat.app/`,
    ...over,
  };
}

const OPEN_INFO: SessionInfo = {
  protocol: { major: 5, minor: 88 },
  capabilities: ['events'],
  appliance: { id: '12D3KooWBox', name: 'Box' },
  account: { id: 'acc_1', name: 'Mara', principals: [] },
  endpointId: 'ep_1',
  authzGeneration: 1,
  clearCache: false,
  channel: 'app',
  direct: null,
  edition: 'commercial',
};

function makeFakeSession() {
  let state: ConnectionState = { status: 'idle' };
  const stateListeners = new Set<(s: ConnectionState) => void>();
  const warmBulk = vi.fn();
  const invoked: { op: string; input: unknown }[] = [];
  let subscribedEvent: (() => void) | null = null;
  let closed = false;

  const setState = (next: ConnectionState) => {
    state = next;
    for (const l of stateListeners) l(next);
  };

  const session: ApplianceSession = {
    state: () => state,
    onState: (l) => {
      stateListeners.add(l);
      return () => stateListeners.delete(l);
    },
    onNotice: () => () => {},
    connect: () => {
      if (state.status === 'idle') setState({ status: 'connecting', attempt: 1 });
    },
    reconnectNow: () => {},
    close: () => {
      closed = true;
      setState({ status: 'closed', reason: 'closed' });
    },
    warmBulk,
    supports: () => true,
    call: vi.fn(),
    invoke: vi.fn(async (op: string, input: unknown) => {
      invoked.push({ op, input });
      return { status: 200, body: {}, requestId: 'req_1' };
    }),
    status: vi.fn(),
    subscribe: vi.fn((_topics, handlers) => {
      subscribedEvent = () =>
        handlers.onEvent({
          topic: 'me:p1',
          event: { type: 'notification.created' },
          cursor: '1',
          at: '2026-12-05T10:00:00Z',
        });
      return {
        setTopics: () => {},
        close: () => {
          subscribedEvent = null;
        },
      };
    }),
    openResource: vi.fn(),
    upload: vi.fn(),
    openCollab: () => null,
    openConsole: () => null,
  };

  return {
    session,
    warmBulk,
    invoked,
    isClosed: () => closed,
    open: () => setState({ status: 'open', info: OPEN_INFO }),
    offline: () =>
      setState({ status: 'reconnecting', attempt: 2, reason: 'offline', retryAt: Date.now() + 5000 }),
    updating: () =>
      setState({ status: 'reconnecting', attempt: 1, reason: 'busy', retryAt: Date.now() + 5000 }),
    emitState: setState,
    fireEvent: () => subscribedEvent?.(),
  };
}

function makeFakeClient(config: {
  slug: string;
  name: string;
  purpose: 'home' | 'helpdesk' | null;
  waiting: number;
  unread: number;
  failOverview?: boolean;
}) {
  const overviewCalls = vi.fn(async () => {
    if (config.failOverview) throw new Error('overview unavailable');
    const items = Array.from({ length: config.waiting }, (_, i) => ({
      id: `${config.slug}_item_${i + 1}`,
      kind: 'approval' as const,
      severity: 'warn' as const,
      title: `Approval ${i + 1}`,
      body: 'Waiting for your decision.',
      at: '2026-12-05T10:00:00Z',
      ref: { kind: 'approval' as const, id: `${config.slug}_item_${i + 1}` },
      actions: [],
      group: 'you' as const,
    }));
    return {
      summary: { needsYou: config.waiting, working: 0, problems: 0 },
      needsYou: items,
      needsYouList: items,
      chats: [],
      things: [],
      automationsToday: [],
      widgets: [],
      doneRecently: [],
      generatedAt: '2026-12-05T10:00:00Z',
    };
  });
  const client = {
    me: {
      get: vi.fn(async () => ({
        account: { id: 'acc_1', name: 'Mara' },
        memberships: [{ burrowSlug: config.slug, burrowName: config.name }],
        preferences: {},
      })),
    },
    conversations: {
      bootstrap: vi.fn(async () => ({
        burrow: {
          id: `bur_${config.slug}`,
          slug: config.slug,
          name: config.name,
          purpose: config.purpose,
          accent: null,
        },
        me: { id: 'prn_me', kind: 'person', name: 'Mara' },
        principals: [{ id: 'prn_agent', kind: 'agent', name: 'Dusty' }],
        sidebar: {
          dms: [
            {
              id: `cnv_${config.slug}_dm`,
              kind: 'dm',
              slug: 'chat',
              title: 'Direct',
              link: { type: 'dm', room: 'chat' },
              unread: config.unread,
              mentions: 0,
              prNumber: null,
              lastMessageAt: '2026-12-05T09:50:00Z',
            },
          ],
          branchRooms: [],
          counts: { canvases: 0, needsYou: 0 },
        },
        preferences: {},
        serverTime: '2026-12-05T10:00:00Z',
        realtime: { path: '/ws', topics: [`burrow:bur_${config.slug}`, 'me:prn_me'] },
      })),
      list: vi.fn(async () => ({ conversations: [] })),
    },
    channels: {
      list: vi.fn(async () => ({
        channels: [
          {
            id: `ch_${config.slug}_general`,
            slug: 'general',
            name: 'General',
            archived: false,
            unread: 0,
            mentions: 0,
            lastMessageAt: '2026-12-05T09:40:00Z',
          },
          {
            id: `ch_${config.slug}_old`,
            slug: 'archived-room',
            name: 'Archived',
            archived: true,
            unread: 5,
            mentions: 0,
            lastMessageAt: '2026-12-04T09:00:00Z',
          },
        ],
      })),
    },
    home: { overview: overviewCalls },
  } as unknown as WhombatClient;
  return { client, overviewCalls };
}

describe('createSessionPool', () => {
  it('never warms bulk sockets for background Whombats until focused', async () => {
    const fakes = new Map<string, ReturnType<typeof makeFakeSession>>();
    const clients = new Map<string, ReturnType<typeof makeFakeClient>>();

    const pool = createSessionPool({
      refreshDebounceMs: 5,
      createSession: ({ appliance }) => {
        const fake = makeFakeSession();
        fakes.set(appliance.device, fake);
        return fake.session;
      },
      createClient: (session) => {
        const entry = [...fakes.entries()].find(([, f]) => f.session === session);
        const device = entry?.[0] ?? 'home';
        const c = makeFakeClient({
          slug: device,
          name: device === 'home' ? 'Home' : 'Helpdesk',
          purpose: device === 'home' ? 'home' : 'helpdesk',
          waiting: device === 'home' ? 1 : 3,
          unread: device === 'home' ? 0 : 2,
        });
        clients.set(device, c);
        return c.client;
      },
    });

    pool.sync([makeAppliance('home', 'Home'), makeAppliance('helpdesk', 'Helpdesk')]);
    fakes.get('home')?.open();
    fakes.get('helpdesk')?.open();
    await vi.waitFor(() => {
      expect(pool.snapshotOf('helpdesk')?.waitingCount).toBe(3);
    });

    // Neither box is focused yet -> neither warmed bulk.
    expect(fakes.get('home')?.warmBulk).not.toHaveBeenCalled();
    expect(fakes.get('helpdesk')?.warmBulk).not.toHaveBeenCalled();

    // Focus Helpdesk -> ONLY Helpdesk warms bulk.
    pool.focus('helpdesk');
    expect(fakes.get('helpdesk')?.warmBulk).toHaveBeenCalledTimes(1);
    expect(fakes.get('home')?.warmBulk).not.toHaveBeenCalled();

    // Metadata loaded cleanly for both boxes, including active channels via channels.list and agent IDs.
    expect(pool.snapshotOf('helpdesk')).toMatchObject({
      purpose: 'helpdesk',
      accent: 'amber',
      isolationRisk: 'production',
      unreadChatCount: 2,
      assistantName: 'Dusty',
      agentPrincipalIds: ['prn_agent'],
      focused: true,
    });
    expect(pool.snapshotOf('helpdesk')?.conversations.map((c) => c.id)).toEqual([
      'cnv_helpdesk_dm',
      'ch_helpdesk_general',
    ]);
    expect(pool.snapshotOf('home')).toMatchObject({
      purpose: 'home',
      accent: 'green',
      isolationRisk: 'standard',
      focused: false,
    });

    pool.close();
  });

  it('isolates an offline or updating Whombat without affecting healthy boxes', async () => {
    const fakes = new Map<string, ReturnType<typeof makeFakeSession>>();
    const pool = createSessionPool({
      createSession: ({ appliance }) => {
        const fake = makeFakeSession();
        fakes.set(appliance.device, fake);
        return fake.session;
      },
      createClient: () =>
        makeFakeClient({ slug: 'home', name: 'Home', purpose: 'home', waiting: 2, unread: 1 }).client,
    });

    pool.sync([makeAppliance('home', 'Home'), makeAppliance('lab', 'Homelab')]);
    fakes.get('home')?.open();
    fakes.get('lab')?.updating();

    await vi.waitFor(() => expect(pool.snapshotOf('home')?.waitingCount).toBe(2));
    expect(pool.snapshotOf('home')?.status).toBe('open');
    expect(pool.snapshotOf('lab')?.status).toBe('updating');

    fakes.get('lab')?.offline();
    expect(pool.snapshotOf('lab')?.status).toBe('offline');
    expect(pool.snapshotOf('home')?.status).toBe('open');

    pool.close();
  });

  it('does not open background sessions in follower mode and accepts shared snapshots', () => {
    const created: string[] = [];
    const pool = createSessionPool({
      connectBackground: false,
      createSession: ({ appliance }) => {
        created.push(appliance.device);
        return makeFakeSession().session;
      },
    });

    const helpdesk = makeAppliance('helpdesk', 'Helpdesk');
    pool.sync([makeAppliance('home', 'Home'), helpdesk]);
    expect(created).toEqual([]);

    pool.applySharedSnapshots([
      {
        device: 'helpdesk',
        name: 'Helpdesk',
        burrowSlug: 'helpdesk',
        purpose: 'helpdesk',
        accent: 'amber',
        isolationRisk: 'production',
        host: 'helpdesk.whombat.app',
        assistantName: 'Dusty',
        status: 'open',
        waitingCount: 4,
        unreadChatCount: 2,
        needsYou: [],
        conversations: [],
        homeChats: [],
        updatedAt: '2026-12-05T10:00:00Z',
        error: null,
        focused: false,
        appliance: helpdesk,
      },
    ]);

    expect(pool.snapshotOf('helpdesk')?.waitingCount).toBe(4);
    expect(pool.snapshotOf('helpdesk')?.status).toBe('open');
    expect(created).toEqual([]);

    // Focusing one box in a follower tab opens ONLY that focused box.
    pool.focus('helpdesk');
    expect(created).toEqual(['helpdesk']);

    pool.close();
  });

  it('uses member-safe channel endpoints for invited members and omits owner Inbox data', async () => {
    const fakes = new Map<string, ReturnType<typeof makeFakeSession>>();
    const bootstrapSpy = vi.fn();
    const overviewSpy = vi.fn();
    const channelsListSpy = vi.fn(async () => ({
      channels: [
        {
          id: 'cnv_ops',
          slug: 'ops',
          name: 'ops',
          archived: false,
          unread: 3,
          mentions: 1,
          lastMessageAt: '2026-12-05T10:12:00Z',
        },
        {
          id: 'cnv_old',
          slug: 'old',
          name: 'old',
          archived: true,
          unread: 9,
          mentions: 0,
          lastMessageAt: '2026-12-01T10:00:00Z',
        },
      ],
    }));
    const channelsPeopleSpy = vi.fn(async () => ({
      people: [
        { id: 'prn_owner', kind: 'person', name: 'Mara' },
        { id: 'prn_agent', kind: 'agent', name: 'Dusty' },
      ],
    }));

    const pool = createSessionPool({
      createSession: ({ appliance }) => {
        const fake = makeFakeSession();
        fakes.set(appliance.device, fake);
        return fake.session;
      },
      createClient: () =>
        ({
          me: {
            get: vi.fn(async () => ({
              account: { id: 'acc_member', name: 'Noor' },
              memberships: [{ burrowSlug: 'helpdesk', burrowName: 'Helpdesk', role: 'member' }],
              preferences: {},
            })),
          },
          conversations: { bootstrap: bootstrapSpy },
          home: { overview: overviewSpy },
          channels: { list: channelsListSpy, people: channelsPeopleSpy },
        }) as unknown as WhombatClient,
    });

    pool.sync([makeAppliance('helpdesk', 'Helpdesk')]);
    fakes.get('helpdesk')?.open();
    await vi.waitFor(() => expect(pool.snapshotOf('helpdesk')?.unreadChatCount).toBe(3));

    expect(bootstrapSpy).not.toHaveBeenCalled();
    expect(overviewSpy).not.toHaveBeenCalled();
    expect(channelsListSpy).toHaveBeenCalledOnce();
    expect(channelsPeopleSpy).toHaveBeenCalledOnce();
    expect(pool.snapshotOf('helpdesk')).toMatchObject({
      viewerRole: 'member',
      needsYou: [],
      waitingCount: 0,
      unreadChatCount: 3,
      assistantName: 'Dusty',
      principalNames: { prn_owner: 'Mara', prn_agent: 'Dusty' },
    });
    expect(pool.snapshotOf('helpdesk')?.conversations.map((c) => c.id)).toEqual(['cnv_ops']);

    pool.close();
  });

  it('yields the focused socket when yieldFocusedSession is enabled and recycles bulk on demotion otherwise', async () => {
    const yieldedSessions: ReturnType<typeof makeFakeSession>[] = [];
    const yieldingPool = createSessionPool({
      yieldFocusedSession: true,
      createSession: () => {
        const fake = makeFakeSession();
        yieldedSessions.push(fake);
        return fake.session;
      },
      createClient: () =>
        makeFakeClient({ slug: 'home', name: 'Home', purpose: 'home', waiting: 1, unread: 0 }).client,
    });

    yieldingPool.sync([makeAppliance('home', 'Home')]);
    expect(yieldedSessions).toHaveLength(1);
    expect(yieldedSessions[0]?.isClosed()).toBe(false);

    // Focusing closes the pool's socket so the focused view owns the single socket.
    yieldingPool.focus('home');
    expect(yieldedSessions[0]?.isClosed()).toBe(true);
    expect(yieldedSessions).toHaveLength(1);

    // Leaving focus reconnects the background socket.
    yieldingPool.focus(null);
    expect(yieldedSessions).toHaveLength(2);
    expect(yieldedSessions[1]?.isClosed()).toBe(false);
    yieldingPool.close();

    // Without yieldFocusedSession, demoting a bulk-warmed focused box recycles its session.
    const standardSessions: ReturnType<typeof makeFakeSession>[] = [];
    const standardPool = createSessionPool({
      yieldFocusedSession: false,
      createSession: () => {
        const fake = makeFakeSession();
        standardSessions.push(fake);
        return fake.session;
      },
      createClient: () =>
        makeFakeClient({ slug: 'home', name: 'Home', purpose: 'home', waiting: 1, unread: 0 }).client,
    });
    standardPool.sync([makeAppliance('home', 'Home')]);
    standardSessions[0]?.open();
    standardPool.focus('home');
    expect(standardSessions[0]?.warmBulk).toHaveBeenCalledTimes(1);
    standardPool.focus(null);
    expect(standardSessions[0]?.isClosed()).toBe(true);
    expect(standardSessions).toHaveLength(2);
    standardPool.close();
  });

  it('wipes cached content on revocation/unenrollment and rejects shared snapshots with mismatched pins', async () => {
    let fake!: ReturnType<typeof makeFakeSession>;
    const pool = createSessionPool({
      connectBackground: true,
      createSession: () => {
        fake = makeFakeSession();
        return fake.session;
      },
      createClient: () =>
        makeFakeClient({ slug: 'home', name: 'Home', purpose: 'home', waiting: 2, unread: 1 }).client,
    });

    const home = makeAppliance('home', 'Home');
    pool.sync([home]);
    fake.open();
    await vi.waitFor(() => expect(pool.snapshotOf('home')?.waitingCount).toBe(2));

    // Unenrolling while focused still detaches and wipes cached private data.
    pool.focus('home');
    pool.sync([{ ...home, enrolled: false }]);
    expect(fake.isClosed()).toBe(true);
    expect(pool.snapshotOf('home')).toMatchObject({
      status: 'unenrolled',
      waitingCount: 0,
      unreadChatCount: 0,
      needsYou: [],
      conversations: [],
      homeChats: [],
      principalNames: {},
    });

    // Shared snapshots from a follower bus cannot overwrite unenrolled boxes or mismatched peerIds.
    const other = makeAppliance('helpdesk', 'Helpdesk', { peerId: '12D3KooWExpectedPin' });
    pool.setConnectBackground(false);
    pool.sync([{ ...home, enrolled: false }, other]);
    const homeSnap = pool.snapshotOf('home');
    const helpSnap = pool.snapshotOf('helpdesk');
    expect(homeSnap && helpSnap).toBeTruthy();
    if (homeSnap && helpSnap) {
      pool.applySharedSnapshots([
        {
          ...homeSnap,
          status: 'open',
          waitingCount: 9,
        },
        {
          ...helpSnap,
          appliance: { ...other, peerId: '12D3KooWWrongPin' },
          status: 'open',
          waitingCount: 7,
        },
        {
          ...helpSnap,
          appliance: { ...other, peerId: '' },
          status: 'open',
          waitingCount: 5,
        },
      ]);
    }
    expect(pool.snapshotOf('home')?.waitingCount).toBe(0);
    expect(pool.snapshotOf('helpdesk')?.waitingCount).toBe(0);
    pool.close();
  });

  it('re-subscribes member realtime topics after focus yield detaches and reattaches the session', async () => {
    const sessions: ReturnType<typeof makeFakeSession>[] = [];
    const pool = createSessionPool({
      connectBackground: true,
      yieldFocusedSession: true,
      createSession: () => {
        const s = makeFakeSession();
        sessions.push(s);
        return s.session;
      },
      createClient: () =>
        ({
          me: {
            get: vi.fn(async () => ({
              memberships: [
                {
                  burrowId: 'brw_team_1',
                  burrowSlug: 'team',
                  burrowName: 'Team',
                  principalId: 'prn_member_1',
                  role: 'member',
                },
              ],
            })),
          },
          channels: {
            list: vi.fn(async () => ({
              channels: [
                {
                  id: 'ch_1',
                  slug: 'support',
                  name: 'Support',
                  archived: false,
                  unread: 2,
                  mentions: 0,
                  lastMessageAt: '2026-12-05T10:00:00Z',
                },
              ],
            })),
            people: vi.fn(async () => ({ people: [] })),
          },
        }) as unknown as WhombatClient,
    });

    pool.sync([makeAppliance('team', 'Team')]);
    sessions[0]?.open();
    await vi.waitFor(() => expect(sessions[0]?.session.subscribe).toHaveBeenCalledTimes(1));
    expect(sessions[0]?.session.subscribe).toHaveBeenCalledWith(['me:prn_member_1'], expect.anything());

    // Focus detaches the background session, then unfocusing dials a new session which must re-subscribe.
    pool.focus('team');
    expect(sessions[0]?.isClosed()).toBe(true);
    pool.focus(null);
    expect(sessions).toHaveLength(2);
    sessions[1]?.open();
    await vi.waitFor(() => expect(sessions[1]?.session.subscribe).toHaveBeenCalledTimes(1));

    // Live not_enrolled transition clears cached member content immediately.
    sessions[1]?.emitState({ status: 'closed', reason: 'not_enrolled' });
    expect(pool.snapshotOf('team')).toMatchObject({
      status: 'unenrolled',
      conversations: [],
      unreadChatCount: 0,
    });
    pool.close();
  });

  it('protects focused-box snapshots from follower broadcasts and preserves patched metadata across sync', () => {
    const onMetadata = vi.fn();
    const home = makeAppliance('home', 'Home');
    const pool = createSessionPool({
      connectBackground: false,
      yieldFocusedSession: true,
      onMetadata,
      createSession: () => makeFakeSession().session,
    });

    pool.sync([home]);
    pool.focus('home');
    pool.patchSnapshot('home', {
      status: 'open',
      name: 'Family Home',
      purpose: 'home',
      accent: 'green',
      waitingCount: 3,
    });

    expect(onMetadata).toHaveBeenCalledWith({
      device: 'home',
      name: 'Family Home',
      purpose: 'home',
      accent: 'green',
    });

    // Leader broadcast must not overwrite the locally owned focused box.
    const focusedSnap = pool.snapshotOf('home');
    expect(focusedSnap).toBeTruthy();
    if (focusedSnap) {
      pool.applySharedSnapshots([{ ...focusedSnap, status: 'offline', waitingCount: 99 }]);
    }
    expect(pool.snapshotOf('home')?.status).toBe('open');
    expect(pool.snapshotOf('home')?.waitingCount).toBe(3);

    // Subsequent sync with unchanged registry metadata must not clobber patched live name.
    pool.sync([home]);
    expect(pool.snapshotOf('home')?.name).toBe('Family Home');
    pool.close();
  });

  it('keeps an on-demand follower handle alive across pool.sync until its hold window expires', async () => {
    const fakes = new Map<string, ReturnType<typeof makeFakeSession>>();
    const home = makeAppliance('home', 'Home');
    const helpdesk = makeAppliance('helpdesk', 'Helpdesk');
    const pool = createSessionPool({
      connectBackground: false,
      onDemandHoldMs: 40,
      createSession: ({ appliance }) => {
        const fake = makeFakeSession();
        fakes.set(appliance.device, fake);
        return fake.session;
      },
      createClient: () =>
        makeFakeClient({ slug: 'helpdesk', name: 'Helpdesk', purpose: 'helpdesk', waiting: 1, unread: 0 })
          .client,
    });

    pool.sync([home, helpdesk]);
    expect(fakes.size).toBe(0);

    const handle = pool.ensureHandle('helpdesk');
    expect(handle).not.toBeNull();
    // Repeated sync calls while an action is in flight must NOT cut off the follower handle.
    pool.sync([home, { ...helpdesk }]);
    expect(fakes.get('helpdesk')?.isClosed()).toBe(false);

    // After the hold window elapses, the follower releases the background socket cleanly.
    await vi.waitFor(() => expect(fakes.get('helpdesk')?.isClosed()).toBe(true), { timeout: 500 });
    pool.close();
  });

  it('fetches linked Home boxes for owner sessions on HOME_V2_MINOR+ and refreshes on homeBox.message, skipping members', async () => {
    const eventHook: {
      fire: ((ev: { topic: string; event: unknown; cursor: string; at: string }) => void) | null;
    } = {
      fire: null,
    };
    let boxesCalls = 0;
    const linkedBoxes = CALL_EXAMPLES.boxes.output.boxes;

    const makeRoleSession = (minor: number) => {
      let state: ConnectionState = { status: 'idle' };
      const stateListeners = new Set<(s: ConnectionState) => void>();
      const setState = (next: ConnectionState) => {
        state = next;
        for (const l of stateListeners) l(next);
      };
      const invoked: Array<{ op: string; input: unknown }> = [];
      const session: ApplianceSession = {
        state: () => state,
        onState: (l) => {
          stateListeners.add(l);
          return () => stateListeners.delete(l);
        },
        onNotice: () => () => {},
        connect: () => {
          if (state.status === 'idle') setState({ status: 'connecting', attempt: 1 });
        },
        reconnectNow: () => {},
        close: () => setState({ status: 'closed', reason: 'closed' }),
        warmBulk: vi.fn(),
        supports: () => true,
        call: vi.fn(),
        invoke: vi.fn(async (op: string, input: unknown) => {
          invoked.push({ op, input });
          if (op === 'homeBox.call') {
            boxesCalls++;
            return {
              status: 200,
              body: { ok: true, api: HOME_API, output: { boxes: linkedBoxes } },
              requestId: 'req_hb',
            };
          }
          return { status: 200, body: {}, requestId: 'req_1' };
        }),
        status: vi.fn(),
        subscribe: vi.fn((_topics, handlers) => {
          eventHook.fire = handlers.onEvent;
          return { setTopics: () => {}, close: () => {} };
        }),
        openResource: vi.fn(),
        upload: vi.fn(),
        openCollab: () => null,
        openConsole: () => null,
      };
      return {
        session,
        invoked,
        open: () => setState({ status: 'open', info: { ...OPEN_INFO, protocol: { major: 5, minor } } }),
      };
    };

    const ownerV2 = makeRoleSession(HOME_V2_MINOR);
    const memberV2 = makeRoleSession(HOME_V2_MINOR);
    const ownerV1 = makeRoleSession(HOME_V2_MINOR - 1);

    const pool = createSessionPool({
      refreshDebounceMs: 5,
      createSession: ({ appliance }) => {
        if (appliance.device === 'owner-v2') return ownerV2.session;
        if (appliance.device === 'member-v2') return memberV2.session;
        return ownerV1.session;
      },
      createClient: (session) => {
        const isMember = session === memberV2.session;
        const base = makeFakeClient({
          slug: 'box',
          name: 'Box',
          purpose: 'home',
          waiting: 0,
          unread: 0,
        }).client;
        if (isMember) {
          return {
            me: {
              get: vi.fn(async () => ({
                account: { id: 'acc_member', name: 'Noor' },
                memberships: [{ burrowSlug: 'box', burrowName: 'Box', role: 'member' }],
                preferences: {},
              })),
            },
            conversations: base.conversations,
            home: base.home,
            channels: {
              list: vi.fn(async () => ({ channels: [] })),
              people: vi.fn(async () => ({ people: [] })),
            },
          } as unknown as WhombatClient;
        }
        return base;
      },
    });

    pool.sync([
      makeAppliance('owner-v2', 'Owner V2'),
      makeAppliance('member-v2', 'Member V2'),
      makeAppliance('owner-v1', 'Owner V1'),
    ]);
    ownerV2.open();
    memberV2.open();
    ownerV1.open();

    await vi.waitFor(() => {
      expect(pool.snapshotOf('owner-v2')?.homeBoxes).toEqual(linkedBoxes);
      expect(pool.snapshotOf('member-v2')?.viewerRole).toBe('member');
      expect(pool.snapshotOf('owner-v1')?.viewerRole).toBe('owner');
    });

    expect(memberV2.invoked.some((x) => x.op === 'homeBox.call')).toBe(false);
    expect(ownerV1.invoked.some((x) => x.op === 'homeBox.call')).toBe(false);
    expect(pool.snapshotOf('member-v2')?.homeBoxes).toBeNull();
    expect(pool.snapshotOf('owner-v1')?.homeBoxes).toBeNull();

    const before = boxesCalls;
    eventHook.fire?.({
      topic: 'me:prn_me',
      event: { type: 'homeBox.message', api: HOME_API, message: { kind: 'links' } },
      cursor: '2',
      at: '2026-12-05T10:01:00Z',
    });
    await vi.waitFor(() => expect(boxesCalls).toBeGreaterThan(before));
    pool.close();
  });

  it('detaches and rebuilds an existing session when an appliance peerId changes in sync', () => {
    const created: { peerId: string; fake: ReturnType<typeof makeFakeSession> }[] = [];
    const pool = createSessionPool({
      connectBackground: true,
      createSession: ({ appliance }) => {
        const fake = makeFakeSession();
        created.push({ peerId: appliance.peerId, fake });
        return fake.session;
      },
    });

    const initial = makeAppliance('home', 'Home', { peerId: '12D3KooWOldPeer' });
    pool.sync([initial]);
    expect(created).toHaveLength(1);
    expect(created[0]?.peerId).toBe('12D3KooWOldPeer');
    expect(created[0]?.fake.isClosed()).toBe(false);

    // Syncing with a new peerId must close the old session and open a fresh one for the new peerId.
    pool.sync([{ ...initial, peerId: '12D3KooWNewPeer' }]);
    expect(created[0]?.fake.isClosed()).toBe(true);
    expect(created).toHaveLength(2);
    expect(created[1]?.peerId).toBe('12D3KooWNewPeer');
    expect(created[1]?.fake.isClosed()).toBe(false);
    pool.close();
  });

  it('closes only bulk on demotion when closeBulk is supported, and probeAll probes open sessions', () => {
    const closeBulk = vi.fn();
    const probe = vi.fn();
    const reconnectNow = vi.fn();
    const sessions = new Map<string, ReturnType<typeof makeFakeSession>>();
    const pool = createSessionPool({
      connectBackground: true,
      yieldFocusedSession: false,
      createSession: ({ appliance }) => {
        const fake = makeFakeSession();
        fake.session.closeBulk = closeBulk;
        fake.session.probe = probe;
        fake.session.reconnectNow = reconnectNow;
        sessions.set(appliance.device, fake);
        return fake.session;
      },
      createClient: () =>
        makeFakeClient({ slug: 'home', name: 'Home', purpose: 'home', waiting: 0, unread: 0 }).client,
    });

    pool.sync([makeAppliance('home', 'Home'), makeAppliance('lab', 'Lab')]);
    const home = sessions.get('home');
    const lab = sessions.get('lab');
    if (!home || !lab) throw new Error('expected pooled sessions for home and lab');
    home.open();
    lab.offline();

    pool.focus('home');
    expect(home.warmBulk).toHaveBeenCalledTimes(1);

    // Demoting home closes only its bulk socket and keeps the interactive session open without re-handshaking.
    pool.focus(null);
    expect(closeBulk).toHaveBeenCalledTimes(1);
    expect(home.isClosed()).toBe(false);

    // probeAll probes open sessions and nudges reconnecting sessions immediately.
    pool.probeAll?.({ fast: true });
    expect(probe).toHaveBeenCalledWith({ fast: true });
    expect(reconnectNow).toHaveBeenCalledTimes(1);

    pool.close();
  });
});
