/** All Whombats on the phone: the sheet, the tabs, one Chat list, who answers and how a tap reaches another Whombat. */
import { homeBoxEntries } from '@whombat/client/home-box/v2';
import type { ApplianceSummary, KnownAppliance, SwitcherRow } from '@whombat/client/managed';
import type { WhombatPoolSnapshot } from '@whombat/client/unified';
import { DEFAULT_AGENT_NAME } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  answerers,
  channelHop,
  createHops,
  hopOf,
  mergeChatRows,
  newChatHop,
  readableOthers,
  routeOfAction,
  routeOfCall,
  rowKey,
  sheetView,
  tabIn,
  tabsIn,
  threadHop,
  unreachableLine,
} from './model';

const TABS = ['ChatRoom', 'NeedsYou', 'Automations', 'Settings'] as const;

function summary(device: string, name: string): ApplianceSummary {
  return {
    device,
    orgId: 'org_1',
    name,
    state: 'claimed',
    contentPeerId: `peer_${device}`,
    lastSeenAt: null,
    revocationsPending: 0,
  };
}

function row(device: string, name: string, over: Partial<SwitcherRow> = {}): SwitcherRow {
  return {
    device,
    name,
    here: false,
    online: true,
    setUp: false,
    meta: `meta of ${name}`,
    appliance: summary(device, name),
    ...over,
  };
}

function box(device: string, name: string, over: Partial<WhombatPoolSnapshot> = {}): WhombatPoolSnapshot {
  return {
    device,
    name,
    burrowSlug: `slug-${device}`,
    purpose: null,
    accent: 'slate',
    isolationRisk: 'low',
    host: null,
    assistantName: null,
    status: 'open',
    waitingCount: 0,
    unreadChatCount: 0,
    needsYou: [],
    conversations: [],
    homeChats: [],
    updatedAt: null,
    error: null,
    focused: false,
    viewerRole: 'owner',
    ...over,
  } as WhombatPoolSnapshot;
}

const known = (): Pick<KnownAppliance, 'purpose' | 'accent' | 'enrolled'> => ({
  purpose: null,
  accent: null,
  enrolled: true,
});

describe('the tabs in All Whombats', () => {
  it('keeps Chat, Inbox, and Automations, opens Chat for a tab the mode doesn’t have, and keeps ones it has', () => {
    expect(tabsIn(true, TABS)).toEqual(['ChatRoom', 'NeedsYou', 'Automations']);
    expect(tabsIn(false, TABS)).toEqual(TABS);
    expect(tabIn(true, TABS, 'Settings')).toBe('ChatRoom');
    expect(tabIn(true, TABS, 'NeedsYou')).toBe('NeedsYou');
    expect(tabIn(true, TABS, 'Automations')).toBe('Automations');
    expect(tabIn(false, TABS, 'Settings')).toBe('Settings');
  });
});

describe('sheetView', () => {
  const rows = [
    row('home', 'Home', { here: true }),
    row('support', 'Support', { online: true }),
    row('lab', 'Lab', { online: false }),
  ];
  const input = {
    rows,
    all: false,
    pool: null,
    waitingHere: 1,
    waitingOther: (d: string) => (d === 'support' ? 2 : 0),
    known: () => known(),
  };

  it('puts All Whombats first with what waits on every Whombat', () => {
    const view = sheetView(input);
    expect(view.all?.waiting).toBe(3);
    expect(view.all?.here).toBe(false);
    expect(view.all?.line).toContain('3');
    expect(view.all?.spoken).toContain('3');
  });

  it('ticks the open Whombat and counts what waits from its Inbox and the shade', () => {
    const view = sheetView(input);
    expect(view.rows.map((r) => [r.device, r.here, r.waiting])).toEqual([
      ['home', true, 1],
      ['support', false, 2],
      ['lab', false, 0],
    ]);
    // Without a live session each says where it stands in the directory's own words.
    expect(view.rows[2]?.line).toBe('meta of Lab');
    expect(view.rows[1]?.line).toBe('meta of Support');
    // Its count is beside the row; only the label says it again.
    expect(view.rows[1]?.label).toContain('2');
    expect(view.rows[0]?.line).toContain('1');
    expect(view.rows.map((r) => r.online)).toEqual([true, true, false]);
  });

  it('ticks All Whombats instead while it is open, and reads the pool then', () => {
    const view = sheetView({
      ...input,
      all: true,
      pool: [box('support', 'Support', { waitingCount: 4 }), box('lab', 'Lab', { status: 'offline' })],
    });
    expect(view.all?.here).toBe(true);
    expect(view.rows.some((r) => r.here)).toBe(false);
    expect(view.rows.find((r) => r.device === 'support')?.waiting).toBe(4);
    expect(view.rows.find((r) => r.device === 'lab')?.online).toBe(false);
    // The open Whombat isn't in the pool: its own Inbox counts it.
    expect(view.rows.find((r) => r.device === 'home')?.waiting).toBe(1);
  });

  it('has no All Whombats with one Whombat this phone is let in on', () => {
    const view = sheetView({
      ...input,
      rows: [row('home', 'Home', { here: true }), row('lab', 'Lab', { setUp: true })],
    });
    expect(view.all).toBeNull();
    expect(view.rows).toHaveLength(2);
  });

  it('wears each Whombat’s agent on its mark: the open one’s bootstrap, the pool, else what the phone remembers', () => {
    const remembered: Record<string, Pick<KnownAppliance, 'assistantName' | 'assistantLook'>> = {
      home: { assistantName: 'Old name', assistantLook: 'dusty' },
      support: { assistantName: 'Penny', assistantLook: 'penny' },
      lab: { assistantName: 'Dusty' },
    };
    const view = sheetView({
      ...input,
      known: (d) => ({ ...known(), ...remembered[d] }),
      agentHere: { name: 'Rex', look: 'bram' },
    });
    expect(view.rows.map((r) => [r.device, r.agent])).toEqual([
      ['home', { name: 'Rex', look: 'bram' }],
      ['support', { name: 'Penny', look: 'penny' }],
      // An older record knows only the name: Dusty's look.
      ['lab', { name: 'Dusty', look: 'dusty' }],
    ]);
    // The screen reader hears the agent with the Whombat.
    expect(view.rows[1]?.label).toContain('Penny');
    expect(view.rows[1]?.label.startsWith('Support')).toBe(true);

    const pooled = sheetView({
      ...input,
      all: true,
      known: (d) => ({ ...known(), ...remembered[d] }),
      pool: [box('support', 'Support', { assistantName: 'Clover', assistantLook: 'clover' })],
    });
    expect(pooled.rows.find((r) => r.device === 'support')?.agent).toEqual({
      name: 'Clover',
      look: 'clover',
    });
    // Nothing known yet: no badge rather than a guess.
    expect(sheetView(input).rows.every((r) => r.agent === null)).toBe(true);
  });
});

describe('the sheet with homes', () => {
  const homes = homeBoxEntries({
    own: [
      {
        box: 'hbx_linden',
        fingerprint: 'fp-linden',
        name: 'Linden Lane',
        handle: 'kxqmtr',
        address: '10.100.20.40',
        ownLink: false,
        joined: '2026-12-01T10:00:00.000Z',
      },
    ],
    app: 'phone',
  });
  const input = {
    rows: [row('home', 'Home', { here: true }), row('support', 'Support')],
    all: false,
    pool: null,
    waitingHere: 1,
    waitingOther: (d: string) => (d === 'support' ? 2 : d === 'home' ? 4 : 0),
    known: () => known(),
    homes,
    homeWaiting: () => 3,
    locale: 'en',
  };

  it('lists the homes after the Whombats, each with its count, and adds them up on the name button', () => {
    const view = sheetView(input);
    expect(view.homes.map((h) => [h.box, h.here, h.waiting])).toEqual([['hbx_linden', false, 3]]);
    expect(view.button).toMatchObject({ kind: 'whombat', count: 2 + 3 });
    // Manage says “boxes” once there are both kinds.
    expect(view.manage).not.toBe(sheetView({ ...input, homes: [] }).manage);
  });

  it('inside a home ticks the home, and the Whombat under its pages counts what it sent', () => {
    const view = sheetView({ ...input, home: 'hbx_linden' });
    expect(view.homes[0]?.here).toBe(true);
    expect(view.rows.some((r) => r.here)).toBe(false);
    expect(view.rows.find((r) => r.device === 'home')?.waiting).toBe(4);
    expect(view.button).toMatchObject({ kind: 'home', name: 'Linden Lane', count: 4 + 2 });
  });
});

describe('mergeChatRows', () => {
  it('lists every Whombat’s threads newest first, each keeping its Whombat', () => {
    const merged = mergeChatRows([
      {
        device: 'home',
        rows: [
          { row: { rootId: 'm1' }, at: '2026-12-05T13:55:00Z' },
          { row: { rootId: 'm2' }, at: '2026-12-04T09:00:00Z' },
        ],
      },
      { device: 'support', rows: [{ row: { rootId: 'm1' }, at: '2026-12-05T14:02:00Z' }] },
    ]);
    expect(merged.map((m) => [m.device, m.row.rootId])).toEqual([
      ['support', 'm1'],
      ['home', 'm1'],
      ['home', 'm2'],
    ]);
  });

  it('keys rows apart when two Whombats use the same thread id', () => {
    const merged = mergeChatRows([
      { device: 'home', rows: [{ row: { rootId: 'm1' }, at: '2026-12-05T10:00:00Z' }] },
      { device: 'lab', rows: [{ row: { rootId: 'm1' }, at: '2026-12-05T11:00:00Z' }] },
    ]);
    expect(new Set(merged.map((m) => m.key)).size).toBe(2);
    expect(merged[0]?.key).toBe(rowKey('lab', 'm1'));
  });
});

describe('readableOthers', () => {
  it('reads the other Whombats the person owns that answer or are on their way', () => {
    const boxes = [
      box('home', 'Home'),
      box('support', 'Support'),
      box('lab', 'Lab', { status: 'connecting' }),
      box('old', 'Old', { status: 'offline' }),
      box('club', 'Club', { viewerRole: 'member' }),
      box('waiting', 'Waiting', { viewerRole: null }),
      box('new', 'New', { burrowSlug: null }),
    ];
    expect(readableOthers(boxes, 'home').map((b) => b.device)).toEqual(['support', 'lab']);
  });
});

describe('unreachableLine', () => {
  it('names a Whombat out of reach, and one whose list didn’t answer', () => {
    const line = unreachableLine({
      boxes: [box('home', 'Home'), box('lab', 'Lab', { status: 'offline' }), box('support', 'Support')],
      mounted: 'home',
      failed: ['support'],
    });
    expect(line).toContain('Lab');
    expect(line).toContain('Support');
    expect(line).not.toContain('Home');
  });

  it('says nothing when every Whombat can be read, and never names the open one, whose own screens say how it is', () => {
    expect(unreachableLine({ boxes: [box('home', 'Home'), box('lab', 'Lab')], mounted: 'home' })).toBeNull();
    expect(
      unreachableLine({ boxes: [box('home', 'Home', { status: 'offline' })], mounted: 'home' }),
    ).toBeNull();
  });
});

describe('answerers', () => {
  const mounted = { device: 'home', agent: 'Dusty', name: 'Home', tint: null };

  it('offers each Whombat’s assistant, the open one’s as its own bootstrap names it, and that one picked', () => {
    const list = answerers({
      boxes: [
        box('home', 'Home', { assistantName: 'Old name' }),
        box('support', 'Support', { assistantName: 'Neo' }),
        box('lab', 'Lab', { assistantName: 'Banjo', status: 'offline' }),
      ],
      mounted,
    });
    expect(list.map((a) => [a.device, a.agent, a.here, a.online])).toEqual([
      ['home', 'Dusty', true, true],
      ['support', 'Neo', false, true],
      ['lab', 'Banjo', false, false],
    ]);
    expect(list[1]?.label).toContain('Neo');
    expect(list[1]?.label).toContain('Support');
    expect(list[2]?.line).toContain('Lab');
  });

  it('leaves out Whombats where the person has no Chat of their own', () => {
    const list = answerers({
      boxes: [
        box('home', 'Home'),
        box('club', 'Club', { viewerRole: 'member' }),
        box('waiting', 'Waiting', { viewerRole: null }),
        box('gone', 'Gone', { status: 'revoked' }),
        box('new', 'New', { status: 'unenrolled' }),
      ],
      mounted,
    });
    expect(list.map((a) => a.device)).toEqual(['home']);
  });

  it('puts the open Whombat first when the pool hasn’t listed it, and names an unnamed assistant', () => {
    const list = answerers({ boxes: [box('lab', 'Lab')], mounted });
    expect(list.map((a) => a.device)).toEqual(['home', 'lab']);
    expect(list[1]?.agent).toBe(DEFAULT_AGENT_NAME);
  });

  it('shows each assistant in its own look, Dusty’s until the pool knows it', () => {
    const list = answerers({
      boxes: [
        box('home', 'Home'),
        box('lab', 'Lab', { assistantName: 'Romy', assistantLook: 'romy' }),
        box('x', 'X'),
      ],
      mounted: { ...mounted, look: 'penny' },
    });
    expect(list.map((a) => [a.device, a.look])).toEqual([
      ['home', 'penny'],
      ['lab', 'romy'],
      ['x', 'dusty'],
    ]);
  });
});

describe('reaching another Whombat', () => {
  it('opens a thread over its Chat tab, and a new chat there', () => {
    expect(threadHop('m1', 'Chat')).toEqual({
      routes: [
        { name: 'Tabs', params: { screen: 'ChatRoom' } },
        { name: 'Thread', params: { messageId: 'm1', back: 'Chat' } },
      ],
    });
    const fresh = newChatHop();
    expect('routes' in fresh && fresh.routes.at(-1)?.name).toBe('NewChat');
  });

  it('puts a thread over that Whombat’s Chat, an automation over its Automations, any other page as it is', () => {
    expect(hopOf({ name: 'Thread', params: { messageId: 'm1' } })).toEqual({
      routes: [
        { name: 'Tabs', params: { screen: 'ChatRoom' } },
        { name: 'Thread', params: { messageId: 'm1' } },
      ],
    });
    expect(hopOf({ name: 'Automation', params: { id: 'aut_1' } })).toEqual({
      routes: [
        { name: 'Tabs', params: { screen: 'Automations' } },
        { name: 'Automation', params: { id: 'aut_1' } },
      ],
    });
    expect(hopOf({ name: 'Approval', params: { number: 3 } })).toEqual({
      routes: [{ name: 'Approval', params: { number: 3 } }],
    });
  });

  it('reads where a navigation call or action goes', () => {
    expect(routeOfCall('Thread', { messageId: 'm1' })).toEqual({
      name: 'Thread',
      params: { messageId: 'm1' },
    });
    expect(routeOfCall({ name: 'Approval' })).toEqual({ name: 'Approval' });
    expect(routeOfCall(42)).toBeNull();
    expect(
      routeOfAction({ type: 'REPLACE', payload: { name: 'Thread', params: { messageId: 'm2' } } }),
    ).toEqual({
      name: 'Thread',
      params: { messageId: 'm2' },
    });
    // Going back, params and resets stay with the screen the row is on.
    expect(routeOfAction({ type: 'GO_BACK' })).toBeNull();
    expect(routeOfAction({ type: 'SET_PARAMS', payload: { params: {} } })).toBeNull();
    expect(routeOfAction(null)).toBeNull();
  });

  it('gives a tap to that Whombat’s navigator once, and its draft to its new chat once', () => {
    const hops = createHops();
    hops.put({ cacheScope: 'scope', device: 'lab', target: newChatHop(), draft: 'Is the backup done?' });
    expect(hops.take('home', 'scope')).toBeNull();
    expect(hops.takeDraft('lab', 'scope')).toBeNull();
    expect(hops.take('lab', 'scope')).toEqual(newChatHop());
    expect(hops.take('lab', 'scope')).toBeNull();
    expect(hops.takeDraft('home', 'scope')).toBeNull();
    expect(hops.takeDraft('lab', 'scope')).toBe('Is the backup done?');
    expect(hops.takeDraft('lab', 'scope')).toBeNull();
  });

  it('opens the selected room once and never gives a tap or draft to another viewer', () => {
    const hops = createHops();
    const target = channelHop('cnv_ch_general');
    expect(target).toEqual({
      routes: [{ name: 'Tabs', params: { screen: 'ChatRoom', params: { room: 'cnv_ch_general' } } }],
    });
    hops.put({ device: 'lab', cacheScope: 'scope', target, draft: null });
    expect(hops.has('home', 'scope')).toBe(false);
    expect(hops.has('lab', 'scope')).toBe(true);
    expect(hops.take('lab', 'scope')).toEqual(target);
    expect(hops.has('lab', 'scope')).toBe(false);
    hops.put({ device: 'lab', cacheScope: 'scope', target: newChatHop(), draft: 'Private' });
    expect(hops.has('lab', 'changed')).toBe(false);
    expect(hops.takeDraft('lab', 'changed')).toBeNull();
    expect(hops.take('lab', 'changed')).toBeNull();
    expect(hops.takeDraft('lab', 'scope')).toBeNull();
  });

  it('lets a newer tap replace one still waiting', () => {
    const hops = createHops();
    hops.put({ cacheScope: 'scope', device: 'lab', target: threadHop('m1', 'Chat'), draft: null });
    hops.put({ cacheScope: 'scope', device: 'support', target: threadHop('m2', 'Chat'), draft: null });
    expect(hops.take('lab', 'scope')).toBeNull();
    expect(hops.take('support', 'scope')).toEqual(threadHop('m2', 'Chat'));
  });
});
