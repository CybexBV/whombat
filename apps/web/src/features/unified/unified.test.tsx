import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRegistry, type KnownAppliance } from '@whombat/client/managed';
import type { WhombatPoolSnapshot } from '@whombat/client/unified';
import type { ConversationSummary, NeedsYouItem } from '@whombat/core';
import { describe, expect, it, vi } from 'vitest';
import { WebI18nProvider } from '../../i18n/provider';
import { findEnrolledForIntent, parseHostedOpenIntent } from '../../managed/HostedDirectEnroll';
import { mergeDirectIntoAccountRegistry } from '../../managed/UnifiedEntry';
import {
  BoxAppHandoffBanner,
  PurposePicker,
  PurposePromptBanner,
  SplitNudgeBanner,
  WhyMultipleWhombats,
} from './PurposePicker';
import { UnifiedChatScreen } from './UnifiedChatScreen';
import { UnifiedInboxScreen } from './UnifiedInboxScreen';
import { WhombatRail } from './WhombatRail';

function makeBox(device: string, over: Partial<WhombatPoolSnapshot> = {}): WhombatPoolSnapshot {
  return {
    device,
    name: device,
    burrowSlug: device,
    purpose: 'home',
    accent: 'green',
    isolationRisk: 'standard',
    host: `${device}.whombat.app`,
    assistantName: 'Dusty',
    status: 'open',
    waitingCount: 0,
    unreadChatCount: 0,
    needsYou: [],
    conversations: [],
    homeChats: [],
    updatedAt: '2026-12-05T10:00:00Z',
    error: null,
    focused: false,
    ...over,
  };
}

describe('Unified web shell components', () => {
  it('renders WhombatRail with All Whombats badge, per-box tiles, and callbacks', () => {
    const onAll = vi.fn();
    const onBox = vi.fn();
    const onAdd = vi.fn();
    const boxes = [
      makeBox('home', { name: 'Home', purpose: 'home', accent: 'green', waitingCount: 1 }),
      makeBox('helpdesk', { name: 'Helpdesk', purpose: 'helpdesk', accent: 'amber', waitingCount: 2 }),
    ];

    render(
      <WebI18nProvider>
        <WhombatRail
          boxes={boxes}
          selection={{ kind: 'all', tab: 'inbox' }}
          onSelectAll={onAll}
          onSelectBox={onBox}
          onAdd={onAdd}
        />
      </WebI18nProvider>,
    );

    const allBtn = screen.getByRole('button', { name: /All Whombats/i });
    expect(allBtn.getAttribute('aria-current')).toBe('page');
    expect(allBtn.textContent).toContain('3');

    fireEvent.click(screen.getByRole('button', { name: /Helpdesk/i }));
    expect(onBox).toHaveBeenCalledWith('helpdesk');

    fireEvent.click(screen.getByRole('button', { name: /Add a Whombat/i }));
    expect(onAdd).toHaveBeenCalledOnce();
  });

  it('renders UnifiedInboxScreen with coloured pills, production caution, offline banner, and approve action', async () => {
    const onDecide = vi.fn<(_row: unknown, _decision: 'approve' | 'decline') => Promise<void>>(
      async () => {},
    );
    const onOpen = vi.fn();
    const item = {
      id: 'app_1',
      kind: 'approval',
      severity: 'warn',
      title: 'Send refund to customer',
      body: 'Order #421',
      subject: 'Refund',
      at: '2026-12-05T10:00:00Z',
      approvalNumber: 42,
      ref: { kind: 'approval', id: 'app_1' },
      actions: [{ id: 'act_1', kind: 'approve', label: 'Approve', style: 'primary' }],
      group: 'you',
    } as unknown as NeedsYouItem;

    const boxes = [
      makeBox('helpdesk', {
        name: 'Helpdesk',
        purpose: 'helpdesk',
        accent: 'amber',
        isolationRisk: 'production',
        waitingCount: 1,
        needsYou: [item],
      }),
      makeBox('lab', { name: 'Homelab', purpose: 'homelab', accent: 'blue', status: 'offline' }),
    ];

    render(
      <WebI18nProvider>
        <UnifiedInboxScreen boxes={boxes} onOpenWhombat={onOpen} onDecideApproval={onDecide} />
      </WebI18nProvider>,
    );

    expect(screen.getByText('Send refund to customer')).toBeTruthy();
    expect(screen.getByText(/Production/i)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Homelab');

    fireEvent.click(screen.getByRole('button', { name: 'Yes, do it' }));
    await waitFor(() => expect(onDecide).toHaveBeenCalledOnce());
    expect(onDecide.mock.calls[0]?.[1]).toBe('approve');

    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(onOpen).toHaveBeenCalledWith('helpdesk', '/helpdesk/inbox');
  });

  it('shows an inline error when an approval fails and preserves item href on Open', async () => {
    const onDecide = vi.fn(async () => {
      throw new Error('network error');
    });
    const onOpen = vi.fn();
    const item = {
      id: 'app_2',
      kind: 'approval',
      severity: 'warn',
      title: 'Deploy release',
      body: 'v1.2',
      at: '2026-12-05T10:00:00Z',
      approvalNumber: 7,
      href: '/runs/7',
      ref: { kind: 'approval', id: 'app_2' },
      actions: [{ id: 'act_1', kind: 'approve', label: 'Approve', style: 'primary' }],
      group: 'you',
    } as unknown as NeedsYouItem;

    render(
      <WebI18nProvider>
        <UnifiedInboxScreen
          boxes={[
            makeBox('software', {
              name: 'Software',
              purpose: 'software',
              accent: 'purple',
              needsYou: [item],
            }),
          ]}
          onOpenWhombat={onOpen}
          onDecideApproval={onDecide}
        />
      </WebI18nProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Yes, do it' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(onOpen).toHaveBeenCalledWith('software', '/runs/7');
  });

  it('renders UnifiedChatScreen with explicit Whombat+room placeholder and sends to the chosen Whombat', async () => {
    const send = vi.fn<(_row: unknown, _text: string) => Promise<void>>(async () => {});
    const load = vi.fn(async () => [
      { id: 'm1', author: 'Dusty', text: 'Customer asked about invoice #9.', at: '2026-12-05T10:00:00Z' },
    ]);
    const conv: ConversationSummary = {
      id: 'cnv_sup',
      kind: 'channel',
      slug: 'support',
      title: 'support',
      link: { type: 'chat', id: 'cnv_sup' },
      unread: 2,
      mentions: 0,
      prNumber: null,
      lastMessageAt: '2026-12-05T10:01:00Z',
    };
    const boxes = [
      makeBox('helpdesk', {
        name: 'Helpdesk',
        purpose: 'helpdesk',
        accent: 'amber',
        conversations: [conv],
        unreadChatCount: 2,
      }),
    ];

    render(
      <WebI18nProvider>
        <UnifiedChatScreen boxes={boxes} onOpenWhombat={vi.fn()} loadMessages={load} sendMessage={send} />
      </WebI18nProvider>,
    );

    await waitFor(() => expect(screen.getByText('Customer asked about invoice #9.')).toBeTruthy());
    const input = screen.getByPlaceholderText(/Helpdesk · #support/);
    fireEvent.change(input, { target: { value: 'Looks good, send it.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0]?.[1]).toBe('Looks good, send it.');
  });

  it('keeps UnifiedChatScreen drafts isolated across live reorders and filters, and opens channels at /channels/:id', async () => {
    const send = vi.fn<(_row: { key: string; whombat: { device: string } }, _text: string) => Promise<void>>(
      async () => {},
    );
    const load = vi.fn(async () => []);
    const onOpen = vi.fn();
    const homeConv: ConversationSummary = {
      id: 'cnv_home',
      kind: 'dm',
      slug: 'chat',
      title: 'Direct',
      link: { type: 'dm', room: 'chat' },
      unread: 0,
      mentions: 0,
      prNumber: null,
      lastMessageAt: '2026-12-05T10:05:00Z',
    };
    const helpConv: ConversationSummary = {
      id: 'cnv_sup',
      kind: 'channel',
      slug: 'support',
      title: 'support',
      link: { type: 'chat', id: 'cnv_sup' },
      unread: 1,
      mentions: 0,
      prNumber: null,
      lastMessageAt: '2026-12-05T10:01:00Z',
    };

    const initialBoxes = [
      makeBox('home', { name: 'Home', purpose: 'home', accent: 'green', conversations: [homeConv] }),
      makeBox('helpdesk', {
        name: 'Helpdesk',
        purpose: 'helpdesk',
        accent: 'amber',
        conversations: [helpConv],
      }),
    ];

    const { rerender } = render(
      <WebI18nProvider>
        <UnifiedChatScreen
          boxes={initialBoxes}
          onOpenWhombat={onOpen}
          loadMessages={load}
          sendMessage={send}
        />
      </WebI18nProvider>,
    );

    // Home is selected first because it has the newest lastMessageAt.
    const homeInput = await screen.findByPlaceholderText(/Home · Private/);
    fireEvent.change(homeInput, { target: { value: 'Draft for Home only' } });

    // Live update pushes Helpdesk ahead of Home in recency -> active selection stays pinned to Home!
    const reorderedBoxes = [
      makeBox('home', { name: 'Home', purpose: 'home', accent: 'green', conversations: [homeConv] }),
      makeBox('helpdesk', {
        name: 'Helpdesk',
        purpose: 'helpdesk',
        accent: 'amber',
        conversations: [{ ...helpConv, lastMessageAt: '2026-12-05T10:10:00Z' }],
      }),
    ];
    rerender(
      <WebI18nProvider>
        <UnifiedChatScreen
          boxes={reorderedBoxes}
          onOpenWhombat={onOpen}
          loadMessages={load}
          sendMessage={send}
        />
      </WebI18nProvider>,
    );
    expect((screen.getByPlaceholderText(/Home · Private/) as HTMLInputElement).value).toBe(
      'Draft for Home only',
    );

    // Sending goes to Home (never Helpdesk).
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0]?.[0].whombat.device).toBe('home');
    expect(send.mock.calls[0]?.[1]).toBe('Draft for Home only');

    // Clicking Helpdesk #support and then Open passes `/helpdesk/channels/cnv_sup`.
    fireEvent.click(screen.getByRole('button', { name: /#support/i }));
    await waitFor(() => expect(screen.getByPlaceholderText(/Helpdesk · #support/)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Open in Helpdesk/i }));
    expect(onOpen).toHaveBeenCalledWith('helpdesk', '/helpdesk/channels/cnv_sup');
  });

  it('renders PurposePicker, WhyMultipleWhombats, PurposePromptBanner, SplitNudgeBanner, and BoxAppHandoffBanner', async () => {
    const onChange = vi.fn();
    render(
      <WebI18nProvider>
        <PurposePicker value="home" accent="green" onChange={onChange} />
        <WhyMultipleWhombats />
        <SplitNudgeBanner currentPurpose="home" currentName="Home" target={{ catalogId: 'freshdesk' }} />
        <BoxAppHandoffBanner host="home.whombat.app" name="Home" peerId="12D3KooWBoxPeerId" />
      </WebI18nProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Helpdesk/i }));
    expect(onChange).toHaveBeenCalledWith({ purpose: 'helpdesk', accent: 'amber' });

    expect(screen.getByText(/Why run separate Whombats/i)).toBeTruthy();
    expect(screen.getByText(/Consider a separate Helpdesk Whombat/i)).toBeTruthy();

    const appLink = screen.getByRole('link', { name: /Open in app\.whombat\.com/i });
    const href = appLink.getAttribute('href') ?? '';
    expect(href).toContain('open=home.whombat.app');
    expect(href).toContain('#peer=12D3KooWBoxPeerId');
    expect(href).not.toContain('?open=home.whombat.app&peer=');

    // Clicking "Open this Whombat directly" dismisses the handoff banner for this session.
    fireEvent.click(screen.getByRole('button', { name: /Open this Whombat directly/i }));
    expect(screen.queryByRole('link', { name: /Open in app\.whombat\.com/i })).toBeNull();
    sessionStorage.clear();

    const onSave = vi.fn(async () => {});
    render(
      <WebI18nProvider>
        <PurposePromptBanner name="Home" onSave={onSave} onDismiss={vi.fn()} />
      </WebI18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Pick a purpose/i }));
    fireEvent.click(screen.getByRole('button', { name: /Save purpose/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
  });

  it('parses hosted direct-door open intents without trusting URL names/devices and enforces strict PeerId matching', () => {
    const peer = '12D3KooWAbCdEfGhIjKlMnOpQrStUvWxYz1234567890123456';
    const otherPeer = '12D3KooWOtherBoxPeerId0123456789012345678901234567';
    const handoff = parseHostedOpenIntent(
      '/',
      '?open=home.whombat.app&device=spoof',
      `#peer=${peer}&name=SpoofedName`,
    );
    expect(handoff).toEqual({
      kind: 'open',
      host: 'home.whombat.app',
      peerId: peer,
    });

    // Never intercepts non-root `?open=` deep links such as `/log?open=...`.
    expect(parseHostedOpenIntent('/log', '?open=home.whombat.app', `#peer=${peer}`)).toBeNull();
    // Never trusts `?peer=` in the query string (PeerId must stay in the hash fragment).
    expect(parseHostedOpenIntent('/', `?open=home.whombat.app&peer=${peer}`, '')).toEqual({
      kind: 'open-need-pin',
      host: 'home.whombat.app',
    });

    const unpinned = parseHostedOpenIntent('/', '?open=helpdesk.whombat.app', '');
    expect(unpinned).toEqual({
      kind: 'open-need-pin',
      host: 'helpdesk.whombat.app',
    });

    // Rejects arbitrary external hosts.
    expect(parseHostedOpenIntent('/', '?open=evil.example', `#peer=${peer}`)).toBeNull();

    const enrolled: KnownAppliance = {
      device: 'home',
      orgId: '',
      name: 'Home',
      peerId: peer,
      pinSource: 'add-link',
      enrolled: true,
      kitPending: false,
      ownAddress: 'https://home.whombat.app/',
    };
    expect(handoff && findEnrolledForIntent([enrolled], handoff)?.device).toBe('home');
    expect(unpinned && findEnrolledForIntent([enrolled], unpinned)).toBeNull();
    // Same host with a different pinned PeerId must NEVER silently match the stale enrolled record.
    expect(
      findEnrolledForIntent([enrolled], { kind: 'open', host: 'home.whombat.app', peerId: otherPeer }),
    ).toBeNull();
  });

  it('shows purpose icons for unique purposes on WhombatRail and 2-letter monograms when purposes repeat', () => {
    const dupA = makeBox('sw1', { name: 'Frontend', purpose: 'software', accent: 'purple' });
    const dupB = makeBox('sw2', { name: 'Backend API', purpose: 'software', accent: 'blue' });
    const home = makeBox('home', { name: 'Home', purpose: 'home', accent: 'green' });
    render(
      <WebI18nProvider>
        <WhombatRail
          boxes={[home, dupA, dupB]}
          selection={{ kind: 'all', tab: 'inbox' }}
          onSelectAll={vi.fn()}
          onSelectBox={vi.fn()}
        />
      </WebI18nProvider>,
    );
    // Home has a unique purpose so it renders a purpose icon (no monogram text); repeated Software boxes render 2-letter monograms.
    const homeBtn = screen.getByRole('button', { name: /Home/i });
    expect(homeBtn.querySelector('svg')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Frontend/i }).textContent).toContain('Fr');
    expect(screen.getByRole('button', { name: /Backend API/i }).textContent).toContain('BA');
  });

  it('merges enrolled direct Whombats into a signed-in account registry while preserving existing pins', () => {
    localStorage.clear();
    const direct = createRegistry('direct');
    const account = createRegistry('acc_merge_1');
    direct.put({
      device: 'dev_direct_ok',
      orgId: '',
      name: 'Home',
      peerId: '12D3KooWDirectBox1',
      pinSource: 'add-link',
      enrolled: true,
      kitPending: false,
      ownAddress: 'https://home.whombat.app/',
    });
    direct.put({
      device: 'dev_conflict',
      orgId: '',
      name: 'Other',
      peerId: '12D3KooWDirectConflict',
      pinSource: 'add-link',
      enrolled: true,
      kitPending: false,
    });
    account.put({
      device: 'dev_conflict',
      orgId: 'org_1',
      name: 'Existing Pin',
      peerId: '12D3KooWAccountPinned',
      pinSource: 'claim',
      enrolled: true,
      kitPending: false,
    });

    mergeDirectIntoAccountRegistry('acc_merge_1');

    expect(account.get('dev_direct_ok')?.peerId).toBe('12D3KooWDirectBox1');
    expect(account.get('dev_conflict')?.peerId).toBe('12D3KooWAccountPinned');
    expect(direct.get('dev_direct_ok')).toBeUndefined();
    expect(direct.get('dev_conflict')?.peerId).toBe('12D3KooWDirectConflict');
    localStorage.clear();
  });
});
