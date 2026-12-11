/**
 * Mobile Manage your boxes (`ManageWhombatsScreen`) render tests:
 * - Migration banner card (`needsMigration`), Open-all bar (`openAllPasskey`), homes under Your homes.
 * - Tapping Unlock opens the native Unlock sheet, runs passkey unlock or alternative ways, stays open on cancel, and
 *   auto-closes once the Whombat unlocks.
 * - Add a box offers a Whombat or a Whombat Home; a Home-only person reads “Your home”.
 */
import {
  homeBoxAppWords,
  homeBoxHandleOf,
  memoryOwnHomeBoxStore,
  type OwnHomeBox,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import {
  type HomeRow,
  homeText,
  type KnownAppliance,
  type LinkAccount,
  type LinkedBox,
  whombatLinkText,
} from '@whombat/client/managed';
import { unifiedWords } from '@whombat/client/unified';
import { Pressable } from 'react-native';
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
// The ⋯ menu as the sheet a phone without iOS's menu draws: each choice a button.
vi.mock('../ui/nativeMenu', () => ({
  hasNativeMenu: false,
  NativeMenu: ({ children }: { children?: unknown }) => children,
  MenuSheet: ({
    spec,
    onPick,
    onClose,
  }: {
    spec: { sections: { id: string; title: string }[][] } | null;
    onPick: (id: string) => void;
    onClose: () => void;
  }) =>
    spec
      ? spec.sections.flat().map((item) => (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            accessibilityLabel={item.title}
            onPress={() => {
              onClose();
              onPick(item.id);
            }}
          />
        ))
      : null,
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

const linden: OwnHomeBox = {
  box: FAKE_HOME_BOX.key,
  fingerprint: FAKE_HOME_BOX.fingerprint,
  name: 'Linden Lane',
  handle: homeBoxHandleOf(FAKE_HOME_BOX.fingerprint),
  address: null,
  ownLink: true,
  host: 'linden.whombat.app',
  device: 'wb-linden',
  joined: new Date(now * 1000).toISOString(),
};

const unifiedLink = whombatLinkText('en');

function button(screen: Awaited<ReturnType<typeof renderOnPhone>>, label: string) {
  const found = screen.buttons().find((b) => b.label === label);
  if (!found)
    throw new Error(
      `no button “${label}” in ${screen
        .buttons()
        .map((b) => b.label)
        .join(' | ')}`,
    );
  return found;
}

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

  it('a home this phone keeps sits under Your homes once: Open and Settings, ⋯ Forget on this phone and Remove', async () => {
    const w = homeText('en');
    const own = memoryOwnHomeBoxStore([linden]);
    const onOpenHomeBox = vi.fn();
    const onRemove = vi.fn(async () => null);
    const tidyHome = vi.fn(async () => {});
    const screen = await renderOnPhone(
      <ManageWhombatsScreen {...baseProps({ ownHomes: own, onOpenHomeBox, onRemove, tidyHome })} />,
    );
    // Both kinds: “Your boxes”, each kind under its own label; the home by the name this phone keeps, once.
    expect(screen.texts()).toContain(w.titleFor({ whombats: 1, homes: 1 }));
    expect(screen.texts()).toContain(w.whombats.toUpperCase());
    expect(screen.texts()).toContain(w.titleHomes(2).toUpperCase());
    expect(screen.texts().filter((t) => t === 'Linden Lane')).toHaveLength(1);
    expect(screen.texts()).not.toContain('Whombat Home');

    await button(screen, w.openName('Linden Lane')).press();
    expect(onOpenHomeBox.mock.calls[0]?.[0]).toBe(linden.box);
    await button(screen, w.settingsName('Linden Lane')).press();
    expect(onOpenHomeBox).toHaveBeenLastCalledWith(linden.box, 'settings');

    // Remove from Whombat Link, asked first.
    await button(screen, w.more('Linden Lane')).press();
    await button(screen, w.remove).press();
    expect(screen.texts()).toContain(w.homeRow.removeConfirm('Linden Lane'));
    await button(screen, unifiedLink.removeIt).press();
    expect(onRemove).toHaveBeenCalledWith('wb-linden');

    // Forget on this phone, asked first: its record goes; the Link still lists it, so the row stays, locked.
    await button(screen, w.more('Linden Lane')).press();
    await button(screen, w.device('phone').forget).press();
    expect(screen.texts()).toContain(w.homeRow.forgetConfirm('phone', 'Linden Lane'));
    await button(screen, w.forgetIt).press();
    await screen.settle();
    expect(own.list()).toEqual([]);
    expect(tidyHome).toHaveBeenCalledWith(linden.box, null);
    expect(
      screen.buttons().some((b) => b.label === unifiedWords('en').signIn.unlockName('Whombat Home')),
    ).toBe(true);
    await screen.unmount();
  });

  it('a Home-only person: “Your home”, no Whombat list, and Add a box offers a Whombat or a Whombat Home', async () => {
    const w = homeText('en');
    const words = homeBoxAppWords('en').addBox;
    const onAdd = vi.fn();
    const homePages = vi.fn(() => null);
    const screen = await renderOnPhone(
      <ManageWhombatsScreen
        {...baseProps({
          account: NO_LINK_ACCOUNT,
          ownHomes: memoryOwnHomeBoxStore([{ ...linden, device: null }]),
          homePages,
          onAdd,
        })}
      />,
    );
    expect(screen.texts()).toContain(w.titleHomes(1));
    expect(screen.texts()).not.toContain(w.emptyTitle);
    expect(screen.texts()).toContain(w.addHintHomes);
    const add = button(screen, w.add);
    await add.press();
    await button(screen, `${words.whombat}. ${words.whombatLine}`).press();
    expect(onAdd).toHaveBeenCalledTimes(1);
    await button(screen, `${words.home}. ${words.homeLine}`).press();
    expect(homePages).toHaveBeenCalledWith({ screen: 'add' }, expect.any(Function));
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
