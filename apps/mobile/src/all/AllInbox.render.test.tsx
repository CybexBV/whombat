import { agentWords } from '@whombat/client';
import { channelGroups, replyOnPlaceholder, type WhombatPoolSnapshot } from '@whombat/client/unified';
import type { NeedsYouItem } from '@whombat/core';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { phoneInboxList } from '../data/needsYou';
import { renderOnPhone } from '../test/render';
import { AutomationsTab } from './AllAutomations';
import { InboxTab } from './AllInbox';
import { DataContext, type InboxList } from './dataContext';
import type { ScopeValue } from './scope';

vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
vi.mock('./host', () => ({ useAllOn: () => true }));
vi.mock('./homes', () => ({ HomeInboxSection: () => null }));
vi.mock('./AllChat', () => ({ UnreachableLine: () => null }));
vi.mock('./scope', () => ({
  useForeignHop: () => null,
  RowScope: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../managed/context', () => ({
  useManaged: () => ({
    applianceId: 'work',
    whombats: { known: (device: string) => ({ peerId: `peer-${device}` }) },
  }),
}));
vi.mock('../managed/backupPasskey', () => ({ useBackupPasskeyTap: () => null }));
vi.mock('../navigation/hooks', () => ({ useAppNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock('../navigation/panes', () => ({
  usePaneRole: () => null,
  useBeside: () => null,
  isBeside: () => false,
}));
vi.mock('../screens/AutomationsScreen', () => ({ AutomationsScreen: () => null }));
vi.mock('../data/useAutomationNames', () => {
  const names = { agent: 'Neo', connectionLabel: () => undefined, conversationTitle: () => undefined };
  return { useAutomationNames: () => names };
});
vi.mock('../avatars/useThingCard', () => ({ useThingCard: () => () => null }));
vi.mock('../data/useAgent', () => ({ useAgentWords: () => agentWords('Neo', 'en') }));
vi.mock('../data/BurrowProvider', () => {
  const view = { timeZone: 'UTC', now: new Date('2026-09-24T05:30:00Z') };
  return {
    useViewContext: () => view,
    useBurrowBase: () => ({ slug: 'hq', timeZone: 'UTC', clock: () => new Date() }),
  };
});
vi.mock('../screens/feedback', () => ({ useDecisionFeedback: () => ({}) }));
vi.mock('../ui/headers', () => ({ Screen: ({ children }: { children: ReactNode }) => children }));
vi.mock('../ui/topRow', () => ({ TabTop: () => null }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/whombatButton', () => ({ useWhombatName: () => 'Work' }));
vi.mock('../ui/whombatIdentity', () => {
  const marked = { icon: 'server', accent: 'teal' };
  return {
    whombatIdentities: {
      get: (peer: string) => (peer === 'peer-lab' ? marked : undefined),
      subscribe: () => () => {},
    },
  };
});
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/swipeRow', () => ({
  closeSwipeRows: vi.fn(),
  SwipeRow: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../ui/nativeMenu', () => ({
  hasNativeMenu: false,
  NativeMenu: ({ children }: { children: ReactNode }) => children,
  MenuSheet: () => null,
}));
vi.mock('../ui/sheet', () => ({
  Sheet: ({ visible, children }: { visible: boolean; children: ReactNode }) => (visible ? children : null),
  useAfterSheet: () => ({ later: vi.fn(), onDismissed: vi.fn() }),
}));

const finding: NeedsYouItem = {
  id: 'ahead:ahc_1',
  ref: { kind: 'ahead', id: 'ahc_1' },
  kind: 'ahead',
  severity: 'info',
  title: 'Earlier train',
  body: 'It leaves at 10:15.',
  at: '2026-10-30T08:00:00.000Z',
  group: 'you',
  actions: [],
  ahead: { checkId: 'ahc_1', source: 'calendar', kind: 'time', sources: [] },
};
const approval: NeedsYouItem = {
  id: 'approval:31',
  ref: { kind: 'approval', id: '31' },
  kind: 'approval',
  severity: 'warn',
  title: 'Restart?',
  body: 'Apply the new settings.',
  at: finding.at,
  approvalNumber: 31,
  actions: [
    { id: 'approve', kind: 'approve', label: 'Yes', style: 'primary' },
    { id: 'decline', kind: 'decline', label: 'No', style: 'secondary' },
  ],
};

const overview = {
  needsYou: [],
  needsYouList: [finding, approval],
  summary: { needsYou: 2, working: 0, problems: 0 },
};

function inbox(device: string): InboxList {
  const view = phoneInboxList(overview, { now: Date.now(), timeZone: 'UTC', assistant: 'Neo' }, 'en');
  return {
    device,
    scope: device === 'work' ? null : ({ device } as ScopeValue),
    assistant: 'Neo',
    view,
    loading: false,
    failed: false,
    badge: { count: 2, tone: null },
    run: vi.fn(async () => true),
    refetch: vi.fn(),
  };
}

function page(lists: InboxList[], tab = <InboxTab />) {
  const boxes = ['work', 'lab'].map(
    (device) =>
      ({
        device,
        name: device === 'work' ? 'Work' : 'Lab',
        burrowSlug: 'hq',
        accent: 'blue',
        status: 'open',
        viewerRole: 'owner',
      }) as WhombatPoolSnapshot,
  );
  return (
    <DataContext.Provider
      value={{
        devices: ['work', 'lab'],
        boxes,
        mounted: 'work',
        channels: new Map(),
        groups: channelGroups([]),
        chats: new Map(),
        inboxes: new Map(lists.map((l) => [l.device, l])),
      }}
    >
      {tab}
    </DataContext.Provider>
  );
}

describe('All Whombats Inbox and Automations', () => {
  it('keeps the mark on the reply sheet and discards it when its Whombat leaves, even with matching item ids', async () => {
    const work = inbox('work');
    const lab = inbox('lab');
    // The sheet checks the current Inbox before allowing a reply. Give it the same items as the list.
    const phone = await renderOnPhone(page([work, lab]), {
      reply: async (url, response) =>
        url.endsWith('/home') ? Response.json({ ...(await response.json()), ...overview }) : response,
    });
    const marks = () => phone.all('View').filter((v) => v.props.testID === 'whombat-mark-server-teal');
    expect(marks()).toHaveLength(2);
    const open = phone.buttons().find((b) => /Earlier train.*Lab/.test(b.label));
    expect(open).toBeDefined();
    await open?.press();
    await phone.settle();
    expect(marks()).toHaveLength(3);
    expect(phone.all('TextInput')[0]?.props.accessibilityLabel).toBe(replyOnPlaceholder('Neo', 'Lab'));
    await phone.rerender(page([work]));
    expect(phone.all('TextInput')).toHaveLength(0);
    expect(marks()).toHaveLength(0);
    await phone.rerender(page([work, lab]));
    expect(phone.all('TextInput')).toHaveLength(0);
    await phone.unmount();
  });
  it('answers on the named Whombat and hides foreign rows without a source scope', async () => {
    const work = inbox('work');
    const lab = inbox('lab');
    const phone = await renderOnPhone(page([work, lab]));
    const no = phone.buttons().find((b) => b.label === 'No, on Lab');
    expect(no).toBeDefined();
    await no?.press();
    expect(lab.run).toHaveBeenCalledWith(approval, expect.anything());
    expect(work.run).not.toHaveBeenCalled();
    await phone.rerender(page([work, { ...lab, scope: null }]));
    expect(phone.buttons().some((b) => b.label.includes('Lab'))).toBe(false);
    expect(phone.buttons().some((b) => b.label === 'No, on Work')).toBe(true);
    await phone.unmount();
  });

  it('names the source of automation rows and schedule actions and drops them when the source leaves', async () => {
    const work = inbox('work');
    const lab = inbox('lab');
    const phone = await renderOnPhone(page([work, lab], <AutomationsTab />));
    await phone.settle();
    const rows = () => phone.buttons().filter((b) => /Review billing/.test(b.label));
    const hints = () =>
      phone
        .all('Pressable')
        .map((b) => b.props.accessibilityHint)
        .filter(Boolean);
    expect(rows().map((b) => b.label)).toEqual([
      expect.stringMatching(/Work$/),
      expect.stringMatching(/Lab$/),
    ]);
    expect(hints()).toContainEqual(expect.stringMatching(/backups.*Lab/));
    expect(phone.all('View').some((v) => v.props.testID === 'whombat-mark-server-teal')).toBe(true);
    await phone.rerender(page([work], <AutomationsTab />));
    expect(rows().map((b) => b.label)).toEqual([expect.stringMatching(/Work$/)]);
    expect(hints()).not.toContainEqual(expect.stringMatching(/Lab/));
    await phone.unmount();
  });
});
