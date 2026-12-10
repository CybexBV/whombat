/**
 * Mobile Your Whombats (`ManageWhombatsScreen`) render tests:
 * - Migration banner card (`needsMigration`), Open-all bar (`openAllPasskey`), inline Whombat Home box rows.
 * - Tapping Unlock opens the native Unlock sheet, runs passkey unlock or alternative ways, stays open on cancel, and
 *   auto-closes once the Whombat unlocks.
 */
import type { HomeRow, KnownAppliance, LinkAccount, LinkedBox } from '@whombat/client/managed';
import { unifiedWords } from '@whombat/client/unified';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { type ManageWhombatsProps, ManageWhombatsScreen } from './ManageWhombatsScreen';
import { NO_LINK_ACCOUNT } from './manageWhombats';

vi.mock('../ui/headers', () => ({
  Screen: ({ children }: { children?: unknown }) => children,
}));
vi.mock('../avatars/Avatars', () => ({
  HumanAvatar: () => null,
  WhombatAvatar: () => null,
}));
vi.mock('../all/model', () => ({
  sheetAgentOf: () => null,
}));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children?: unknown }) => children,
}));
vi.mock('../ui/sheet', () => ({
  Sheet: ({ visible, children }: { visible: boolean; children?: unknown }) => (visible ? children : null),
  useAfterSheet: () => ({ later: (fn: () => void) => fn(), onDismissed: () => {} }),
}));
vi.mock('../ui/nativeMenu', () => ({
  hasNativeMenu: () => false,
  NativeMenu: ({ children }: { children?: unknown }) => children,
  MenuSheet: () => null,
}));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../ui/whombatButton', () => ({
  Mark: () => null,
  whombatAccentColor: () => '#888888',
}));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../navigation/hooks', () => ({ useAppNavigation: () => ({ navigate: vi.fn() }) }));

const now = Math.floor(Date.now() / 1000);

const workBox: LinkedBox = {
  device: 'wb-work',
  name: 'Cybex BV',
  state: 'on',
  since: now - 3600,
  graceEndsAt: null,
  label: 'work',
  host: 'work.whombat.app',
  lastSeenAt: now - 30,
};

const homeBox: LinkedBox = {
  device: 'wb-linden',
  name: 'Whombat Home',
  kind: 'homebox',
  state: 'on',
  since: now - 3600,
  graceEndsAt: null,
  label: 'linden',
  host: 'linden.whombat.app',
  lastSeenAt: now - 30,
};

const enrolledWork: KnownAppliance = {
  device: 'wb-work',
  orgId: 'org_1',
  name: 'Cybex BV',
  peerId: '12D3KooWWork1',
  pinSource: 'passkey',
  enrolled: true,
  kitPending: false,
  ownAddress: 'https://work.whombat.app/',
};

function baseProps(overrides: Partial<ManageWhombatsProps> = {}): ManageWhombatsProps {
  const account: LinkAccount = { ...NO_LINK_ACCOUNT, boxes: [workBox, homeBox] };
  return {
    account,
    hosted: [],
    known: [],
    lastOpened: null,
    refreshing: false,
    onRefresh: vi.fn(),
    joined: () => false,
    connect: () => null,
    onOpen: vi.fn(),
    onForget: vi.fn(),
    onNamed: vi.fn(),
    onAdd: vi.fn(),
    homeKeyOf: () => null,
    ...overrides,
  };
}

describe('ManageWhombatsScreen unified passkey experience', () => {
  it('shows the Open-all bar and Unlock buttons for locked Whombat + Home boxes, and opens UnlockSheet', async () => {
    const runOpenAll = vi.fn();
    const onMigrate = vi.fn();
    const onUnlockBox = vi.fn();
    const s = unifiedWords('en').signIn;

    const props = baseProps({
      openAllPasskey: { busy: false, error: null, run: runOpenAll },
      onMigrate,
      onUnlockBox,
    });
    const screen = await renderOnPhone(<ManageWhombatsScreen {...props} />);

    expect(screen.texts()).toContain(s.openAllHintPhone);
    expect(screen.texts()).toContain('Cybex BV');
    expect(screen.texts()).toContain('Whombat Home');

    // Open-all bar triggers runOpenAll
    const openAllBtn = screen.buttons().find((b) => b.label === s.openAllPasskey);
    expect(openAllBtn).toBeDefined();
    await openAllBtn?.press();
    expect(runOpenAll).toHaveBeenCalledTimes(1);

    // Tapping Unlock on Cybex BV opens the UnlockSheet with passkey + wizard + 3 Whombat ways
    const unlockButtons = screen.buttons().filter((b) => b.label.includes(s.unlock));
    expect(unlockButtons.length).toBeGreaterThanOrEqual(2);
    const workUnlock = screen.buttons().find((b) => b.label === s.unlockName('Cybex BV'));
    expect(workUnlock).toBeDefined();
    await workUnlock?.press();

    expect(screen.texts()).toContain(s.unlockSheetTitle('Cybex BV'));
    expect(screen.buttons().some((b) => b.label === s.unlockWithPasskey)).toBe(true);
    expect(screen.buttons().some((b) => b.label === s.unlockWithScreen)).toBe(true);
    expect(screen.buttons().some((b) => b.label === s.unlockWithPair)).toBe(true);
    expect(screen.buttons().some((b) => b.label === s.unlockWithKit)).toBe(true);

    // Cancelling passkey (busy true -> false with no error and still locked) keeps UnlockSheet open
    await screen.rerender(
      <ManageWhombatsScreen
        {...baseProps({
          openAllPasskey: { busy: true, error: null, run: runOpenAll },
          onMigrate,
          onUnlockBox,
        })}
      />,
    );
    await screen.rerender(<ManageWhombatsScreen {...props} />);
    expect(screen.texts()).toContain(s.unlockSheetTitle('Cybex BV'));

    // Once Cybex BV becomes enrolled, UnlockSheet closes itself automatically
    await screen.rerender(
      <ManageWhombatsScreen
        {...baseProps({
          known: [enrolledWork],
          openAllPasskey: { busy: false, error: null, run: runOpenAll },
          onMigrate,
          onUnlockBox,
        })}
      />,
    );
    expect(screen.texts()).not.toContain(s.unlockSheetTitle('Cybex BV'));

    await screen.unmount();
  });

  it('shows the migration banner when needsMigration is true and invokes onMigrate', async () => {
    const onMigrate = vi.fn();
    const s = unifiedWords('en').signIn;
    const screen = await renderOnPhone(
      <ManageWhombatsScreen
        {...baseProps({
          known: [enrolledWork],
          needsMigration: true,
          onMigrate,
        })}
      />,
    );

    expect(screen.texts()).toContain(s.migrateBannerTitle);
    expect(screen.texts()).toContain(s.migrateBannerBodyPhone);
    const startBtn = screen.buttons().find((b) => b.label === s.migrateBannerAction);
    expect(startBtn).toBeDefined();
    await startBtn?.press();
    expect(onMigrate).toHaveBeenCalledTimes(1);

    await screen.unmount();
  });

  it('opens an unlocked inline Home box via onOpenHomeBox without duplicating it under YOUR HOMES', async () => {
    const onOpenHomeBox = vi.fn();
    const screen = await renderOnPhone(
      <ManageWhombatsScreen
        {...baseProps({
          homeKeyOf: (b) => (b.device === 'wb-linden' ? '12D3KooWHome1' : null),
          onOpenHomeBox,
        })}
      />,
    );

    const openHomeBtn = screen.buttons().find((b) => b.label.includes('Whombat Home'));
    expect(openHomeBtn).toBeDefined();
    await openHomeBtn?.press();
    expect(onOpenHomeBox).toHaveBeenCalledWith('12D3KooWHome1');

    await screen.unmount();
  });

  it('routes locked Whombat unlock alternatives (screen/pair/kit) through onUnlockBox', async () => {
    const onUnlockBox = vi.fn();
    const s = unifiedWords('en').signIn;
    const screen = await renderOnPhone(
      <ManageWhombatsScreen
        {...baseProps({
          account: { ...NO_LINK_ACCOUNT, boxes: [workBox] },
          onUnlockBox,
        })}
      />,
    );
    const unlockBtn = screen.buttons().find((b) => b.label === s.unlockName('Cybex BV'));
    expect(unlockBtn).toBeDefined();
    await unlockBtn?.press();
    const screenBtn = screen.buttons().find((b) => b.label === s.unlockWithScreen);
    expect(screenBtn).toBeDefined();
    await screenBtn?.press();
    expect(onUnlockBox).toHaveBeenCalledTimes(1);
    const [row, way] = onUnlockBox.mock.calls[0] as [HomeRow, string];
    expect(row.device).toBe('wb-work');
    expect(way).toBe('screen');
    await screen.unmount();
  });
});
