import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { createRegistry, type KnownAppliance } from '@whombat/client/managed';
import { type WhombatPoolSnapshot, whombatNames, whyMultipleWhombats } from '@whombat/client/unified';
import { describe, expect, it, vi } from 'vitest';
import { UnifiedSwitcher } from '../../app/shell/WhombatSwitcher';
import { WebI18nProvider } from '../../i18n/provider';
import { findEnrolledForIntent, parseHostedOpenIntent } from '../../managed/HostedDirectEnroll';
import { mergeDirectIntoAccountRegistry, useManagedSelection } from '../../managed/UnifiedEntry';
import {
  BoxAppHandoffBanner,
  PurposePicker,
  PurposePromptBanner,
  SplitNudgeBanner,
  WhyMultipleWhombats,
} from './PurposePicker';
import type { UnifiedSwitch } from './unifiedSwitch';
import { distinguishWhombats, WhombatNames, whombatIdentities } from './whombatIdentity';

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

function makeSwitch(boxes: readonly WhombatPoolSnapshot[], over: Partial<UnifiedSwitch> = {}): UnifiedSwitch {
  return {
    subscribe: () => () => {},
    snapshots: () => boxes,
    openAll: vi.fn(),
    open: vi.fn(),
    add: vi.fn(),
    manage: vi.fn(),
    ...over,
  };
}

describe('Unified web shell components', () => {
  it('preserves the default Whombat when a thread names a box in All', () => {
    const registry = createRegistry('test-private-links');
    for (const device of ['home', 'studio']) {
      registry.put({
        device,
        name: device,
        orgId: '',
        peerId: `peer-${device}`,
        pinSource: 'claim',
        enrolled: true,
        kitPending: false,
      });
    }
    registry.setLastUsed('home');
    try {
      history.replaceState(null, '', '/all?box=studio&thread=msg_same');
      const { result, rerender } = renderHook(() => useManagedSelection(registry, location.search));
      expect(result.current.selected).toBeUndefined();
      expect(registry.lastUsed()).toBe('home');
      history.replaceState(null, '', '/chat?box=studio');
      rerender();
      expect(result.current.selected).toBe('studio');
      expect(registry.lastUsed()).toBe('studio');
    } finally {
      registry.clear();
      history.replaceState(null, '', '/');
    }
  });

  it('keeps the distinguishing code on the switcher button and both rows, with the original initial', () => {
    const name = 'Studio '.repeat(11).trim();
    const boxes = [
      { device: 'a', name, peerId: '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH' },
      { device: 'b', name, peerId: '12D3KooWB4YDRsnEyE1AfeV5fbDEVYP4zcRcTfwhdnxydWRvdMur' },
    ];
    const names = whombatNames(boxes);
    const snapshots = boxes.map((box) => makeBox(box.device, { name, appliance: box as KnownAppliance }));
    const unified = makeSwitch(distinguishWhombats(snapshots, names));
    render(
      <WebI18nProvider>
        <WhombatNames.Provider value={names}>
          <UnifiedSwitcher unified={unified} place={{ kind: 'whombat', device: 'a' }} burrowName={name} />
        </WhombatNames.Provider>
      </WebI18nProvider>,
    );
    const button = screen.getByRole('button', { name: /^UWY56 · Studio/ });
    expect(button.querySelector('[data-whombat-icon="letter"]')?.textContent).toBe('S');
    fireEvent.click(button);
    const menu = within(screen.getByRole('list', { name: 'Your Whombats' }));
    const selected = menu.getByRole('button', { name: /^UWY56 · Studio/, current: true });
    const other = menu.getByRole('button', { name: /^M4E4H · Studio/ });
    for (const row of [selected, other]) {
      expect(row.querySelector('[data-whombat-icon="letter"]')?.textContent).toBe('S');
    }
    fireEvent.click(other);
    expect(unified.open).toHaveBeenCalledWith('b');
  });

  it('opens the name menu with All Whombats first, each Whombat with what waits there, and the open one ticked', () => {
    const boxes = [
      makeBox('home', { name: 'Home', waitingCount: 1 }),
      makeBox('support', { name: 'Support', waitingCount: 2 }),
      makeBox('lab', { name: 'Lab', status: 'offline' }),
    ];
    const unified = makeSwitch(boxes);
    render(
      <WebI18nProvider>
        <UnifiedSwitcher unified={unified} place={{ kind: 'whombat', device: 'home' }} burrowName="Home" />
      </WebI18nProvider>,
    );
    // What waits in the other Whombats, beside the open one's name.
    const button = screen.getByRole('button', { name: /^Home\. Your Whombats\./ });
    expect(button.querySelector('[data-whombat-elsewhere]')?.textContent).toBe('2');
    fireEvent.click(button);
    const list = screen.getByRole('list', { name: 'Your Whombats' });
    const rows = within(list).getAllByRole('button');
    expect(rows.map((r) => r.getAttribute('data-whombat'))).toEqual(['all', 'home', 'support', 'lab']);
    expect(rows[1]?.getAttribute('aria-current')).toBe('true');
    // All Whombats has no count of its own: it would only add up the rows below.
    expect(rows[0]?.querySelector('[data-whombat-waiting]')).toBeNull();
    expect(rows[2]?.querySelector('[data-whombat-waiting]')?.textContent).toBe('2');
    expect(rows[1]?.textContent).toContain('This Whombat');
    expect(rows[3]?.textContent).toContain('Offline');
    fireEvent.click(rows[2] as HTMLElement);
    expect(unified.open).toHaveBeenCalledWith('support');
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: /^All Whombats/ }));
    expect(unified.openAll).toHaveBeenCalled();
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: 'Add a Whombat' }));
    expect(unified.add).toHaveBeenCalled();
  });

  it('shows each Whombat’s own mark, even for the same agent, and keeps the assistant in the spoken label', () => {
    const boxes = [
      makeBox('home', { name: 'Home', assistantName: 'Penny', assistantLook: 'penny' }),
      makeBox('books', {
        name: 'Books',
        assistantName: 'Penny',
        assistantLook: 'penny',
        healthTone: 'warn',
        appliance: { device: 'books', peerId: 'peer-books' } as KnownAppliance,
      }),
      makeBox('lab', { name: 'Lab', assistantName: null }),
    ];
    render(
      <WebI18nProvider>
        <UnifiedSwitcher
          unified={makeSwitch(boxes)}
          place={{ kind: 'whombat', device: 'home' }}
          burrowName="Home"
        />
      </WebI18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Home\. Your Whombats\./ }));
    const list = screen.getByRole('list', { name: 'Your Whombats' });
    const row = (device: string) => list.querySelector(`[data-whombat="${device}"]`) as HTMLElement;
    expect(row('books').querySelector('[data-whombat-icon="letter"]')?.textContent).toBe('B');
    expect(row('home').querySelector('[data-whombat-icon="letter"]')?.textContent).toBe('H');
    expect(row('books').querySelector('img')).toBeNull();
    expect(row('home').querySelector('img')).toBeNull();
    act(() => {
      whombatIdentities.set('peer-books', { icon: 'banknote', accent: 'teal' });
    });
    expect(
      row('books').querySelector('[data-whombat-icon="banknote"][data-whombat-accent="teal"] svg'),
    ).toBeTruthy();
    expect(row('books').querySelector('[data-health="warn"]')).toBeTruthy();
    expect(row('home').querySelector('[data-whombat-icon="letter"]')?.textContent).toBe('H');
    expect(row('books').getAttribute('aria-label')).toMatch(/^Books, Penny, /);
    act(() => {
      whombatIdentities.set('peer-books', { icon: 'letter', accent: null });
    });
    expect(row('lab').getAttribute('aria-label')).toMatch(/^Lab, /);
    expect(row('lab').getAttribute('aria-label')).not.toContain('Dusty');
  });

  it('keeps the mark through a directory change and reads edits from another tab, but never reuses it for a new pin', () => {
    const show = (device: string, peerId: string) => {
      const box = makeBox(device, { name: 'Lab', appliance: { device, peerId } as KnownAppliance });
      return (
        <WebI18nProvider>
          <UnifiedSwitcher unified={makeSwitch([box])} place={{ kind: 'whombat', device }} />
        </WebI18nProvider>
      );
    };
    const { container, rerender } = render(show('direct', 'lab-pin'));
    const icon = () =>
      container
        .querySelector('[data-whombat-switcher] [data-whombat-icon]')
        ?.getAttribute('data-whombat-icon');
    act(() => {
      whombatIdentities.set('lab-pin', { icon: 'globe', accent: null });
    });
    rerender(show('directory', 'lab-pin'));
    expect(icon()).toBe('globe');
    const key = Object.keys(localStorage).find((key) => key.startsWith('whombat:identity:'));
    if (!key) throw new Error('missing preference');
    act(() => {
      localStorage.setItem(key, JSON.stringify({ icon: 'camera', accent: 'teal' }));
      window.dispatchEvent(new StorageEvent('storage', { key }));
    });
    expect(icon()).toBe('camera');
    rerender(show('directory', 'replacement-pin'));
    expect(icon()).toBe('letter');
    localStorage.removeItem(key);
  });

  it('shows All Whombats as open, with no count beside it', () => {
    const boxes = [
      makeBox('home', { name: 'Home', waitingCount: 1 }),
      makeBox('support', { name: 'Support' }),
    ];
    render(
      <WebI18nProvider>
        <UnifiedSwitcher unified={makeSwitch(boxes)} place={{ kind: 'all' }} />
      </WebI18nProvider>,
    );
    const button = screen.getByRole('button', { name: /^All Whombats\. Your Whombats\.$/ });
    expect(button.querySelector('[data-whombat-elsewhere]')).toBeNull();
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: /^All Whombats/, current: true })).toBeTruthy();
  });

  it('in a home, ticks no Whombat and counts what waits on every one of them', () => {
    const boxes = [
      makeBox('home', { name: 'Home', waitingCount: 1 }),
      makeBox('support', { name: 'Support', waitingCount: 2 }),
    ];
    const unified = makeSwitch(boxes);
    render(
      <WebI18nProvider>
        <UnifiedSwitcher
          unified={unified}
          place={{ kind: 'home', box: 'hbx_linden' }}
          burrowName="Linden Lane"
          under="home"
        />
      </WebI18nProvider>,
    );
    const button = screen.getByRole('button', { name: /^Linden Lane\./ });
    expect(button.querySelector('[data-whombat-elsewhere]')?.textContent).toBe('3');
    fireEvent.click(button);
    const list = screen.getByRole('list', { name: 'Your Whombats' });
    expect(within(list).queryAllByRole('button', { current: true })).toHaveLength(0);
    fireEvent.click(list.querySelector('[data-whombat="home"]') as HTMLElement);
    expect(unified.open).toHaveBeenCalledWith('home', '/');
  });

  it('says once, under the name, where to switch between Whombats', () => {
    window.localStorage.removeItem('whombat:switch-hint-seen');
    const boxes = [makeBox('home', { name: 'Home' }), makeBox('support', { name: 'Support' })];
    const { unmount } = render(
      <WebI18nProvider>
        <UnifiedSwitcher unified={makeSwitch(boxes)} place={{ kind: 'all' }} />
      </WebI18nProvider>,
    );
    const hint = document.querySelector('[data-switch-hint]') as HTMLElement;
    expect(hint).toBeTruthy();
    fireEvent.click(within(hint).getByRole('button'));
    expect(document.querySelector('[data-switch-hint]')).toBeNull();
    unmount();
    render(
      <WebI18nProvider>
        <UnifiedSwitcher unified={makeSwitch(boxes)} place={{ kind: 'all' }} />
      </WebI18nProvider>,
    );
    expect(document.querySelector('[data-switch-hint]')).toBeNull();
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

    expect(screen.getByText(whyMultipleWhombats('en').title)).toBeTruthy();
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
