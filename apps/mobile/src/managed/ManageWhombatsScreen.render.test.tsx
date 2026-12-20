/**
 * Mobile Manage your Whombats (`ManageWhombatsScreen`) render tests:
 * - Migration banner card (`needsMigration`), Open-all bar (`openAllPasskey`).
 * - Tapping Unlock opens the native Unlock sheet, runs passkey unlock or alternative ways, stays open on cancel, and
 *   auto-closes once the Whombat unlocks.
 * - Homes are Whombat Home's: no home row, only the way to Whombat Home where the Link has homes or nothing is listed.
 */
import {
  type HomeRow,
  homeText,
  type KnownAppliance,
  type LinkAccount,
  type LinkedBox,
  whombatLinkText,
} from '@whombat/client/managed';
import { unifiedWords, whombatIdentityWords } from '@whombat/client/unified';
import { Pressable } from 'react-native';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { PRODUCT_NAV_EN } from '../i18n/messages/productNav';
import { renderOnPhone } from '../test/render';
import { Text } from '../theme/Text';
import { type ManageWhombatsProps, ManageWhombatsScreen } from './ManageWhombatsScreen';
import { NO_LINK_ACCOUNT } from './manageWhombats';

vi.mock('../ui/headers', () => ({
  Screen: ({ children }: { children?: unknown }) => children,
}));
vi.mock('../avatars/Avatars', () => ({
  HumanAvatar: () => null,
  WhombatAvatar: () => null,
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
    spec: { title: string | null; sections: { id: string; title: string }[][] } | null;
    onPick: (id: string) => void;
    onClose: () => void;
  }) =>
    spec ? (
      <>
        <Text>{spec.title}</Text>
        {spec.sections.flat().map((item) => (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            accessibilityLabel={item.title}
            onPress={() => {
              onClose();
              onPick(item.id);
            }}
          />
        ))}
      </>
    ) : null,
}));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('./expoStores', () => {
  const files = new Map<string, string>();
  return {
    documentTextFile: (name: string) => ({
      read: () => files.get(name) ?? null,
      write: (value: string) => files.set(name, value),
      remove: () => files.delete(name),
    }),
  };
});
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

/** The way to Whombat Home on the page: a link, named by its words. */
function homeAppLinks(screen: Awaited<ReturnType<typeof renderOnPhone>>) {
  const open = PRODUCT_NAV_EN['productNav.homeApp.open'];
  return screen
    .all('Pressable')
    .filter((node) => node.props.accessibilityRole === 'link')
    .filter((node) => String(node.props.accessibilityLabel ?? '').startsWith(open));
}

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

describe('matching Whombat names in Manage', () => {
  const name = 'Studio '.repeat(11).trim();
  const work = {
    ...enrolledWork,
    name,
    peerId: '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH',
  };
  const workLabel = `UWY56 · ${name}`;
  const other = { ...workBox, device: 'wb-123456', host: 'other.whombat.app', name };
  const otherLabel = `123456 · ${name}`;
  const appliance = {
    device: other.device,
    orgId: work.orgId,
    name,
    state: 'claimed' as const,
    contentPeerId: '12D3KooWB4YDRsnEyE1AfeV5fbDEVYP4zcRcTfwhdnxydWRvdMur',
    lastSeenAt: now,
    revocationsPending: 0,
  };

  it('keeps the pin on spoken actions and confirmations, and acts on the selected record or Link device', async () => {
    const w = homeText('en');
    const phone = w.device('phone');
    const link = whombatLinkText('en');
    // This phone joined through the address, before it knew the Link device id.
    const joined = { ...work, device: work.peerId };
    const props = baseProps({
      account: { ...NO_LINK_ACCOUNT, boxes: [other, workBox] },
      known: [joined],
      onRemove: vi.fn(async () => null),
    });
    const screen = await renderOnPhone(<ManageWhombatsScreen {...props} />);
    expect(screen.texts()).toContain(workLabel);
    expect(screen.texts()).toContain(otherLabel);
    expect(screen.texts().filter((text) => text === 'S')).toHaveLength(2);
    expect(screen.all('View').some((v) => v.props.accessibilityLabel?.startsWith(workLabel))).toBe(true);
    await button(screen, w.settingsName(workLabel)).press();
    expect(props.onOpen).toHaveBeenCalledWith({ kind: 'known', known: joined }, '/settings');
    await button(screen, w.openName(workLabel)).press();
    expect(props.onOpen).toHaveBeenLastCalledWith({ kind: 'known', known: joined }, undefined);
    await button(screen, w.more(workLabel)).press();
    expect(screen.texts().filter((text) => text === workLabel)).toHaveLength(2);
    await button(screen, phone.forget).press();
    expect(screen.texts()).toContain(phone.forgetConfirm(workLabel));
    await button(screen, w.forgetIt).press();
    expect(props.onForget).toHaveBeenCalledWith(joined);
    await button(screen, w.more(workLabel)).press();
    await button(screen, w.remove).press();
    expect(screen.texts()).toContain(link.removeConfirm(workLabel));
    await button(screen, link.removeIt).press();
    expect(props.onRemove).toHaveBeenCalledWith(workBox.device);
    await screen.unmount();
  });

  it('shows the selected Whombat’s pin in the icon editor and keeps its initial on both marks', async () => {
    const second = {
      ...work,
      device: other.device,
      peerId: appliance.contentPeerId,
      ownAddress: `https://${other.host}/`,
    };
    const label = `M4E4H · ${name}`;
    const props = baseProps({
      account: { ...NO_LINK_ACCOUNT, boxes: [workBox, other] },
      known: [work, second],
      lastOpened: work.device,
    });
    const screen = await renderOnPhone(<ManageWhombatsScreen {...props} />);
    const pageLength = screen.texts().length;
    await button(screen, homeText('en').more(label)).press();
    await button(screen, whombatIdentityWords('en').title).press();
    const editor = screen.texts().slice(pageLength);
    expect(editor).toContain(label);
    expect(editor.filter((text) => text === 'S')).toHaveLength(2);
    await screen.unmount();
  });

  it('labels Unlock and passes the original locked row to the chosen way in', async () => {
    const s = unifiedWords('nl').signIn;
    const props = baseProps({
      account: { ...NO_LINK_ACCOUNT, boxes: [other, workBox] },
      known: [work],
      onUnlockBox: vi.fn(),
    });
    const screen = await renderOnPhone(<ManageWhombatsScreen {...props} />, { locale: 'nl' });
    await button(screen, s.unlockName(otherLabel)).press();
    expect(screen.texts()).toContain(s.unlockSheetTitle(otherLabel));
    await button(screen, s.unlockWithPair).press();
    expect(props.onUnlockBox).toHaveBeenCalledWith(
      expect.objectContaining({ device: other.device, name, host: other.host }),
      'pair',
    );
    await screen.unmount();
  });

  it('uses the directory device until pinned and edits only the actual name', async () => {
    const w = homeText('en');
    const props = baseProps({
      hosted: [appliance],
      known: [work],
      onRenameDirectory: vi.fn(async () => null),
    });
    const screen = await renderOnPhone(<ManageWhombatsScreen {...props} />);
    await button(screen, w.device('phone').letInName(otherLabel)).press();
    expect(props.onOpen).toHaveBeenCalledWith({ kind: 'directory', appliance }, undefined);
    await button(screen, w.more(otherLabel)).press();
    await button(screen, w.actions.rename).press();
    const field = screen.all('TextInput')[0];
    expect(field?.props.accessibilityLabel).toBe(w.rename.labelFor(otherLabel));
    expect(field?.props.value).toBe(name);
    await act(async () => field?.props.onChangeText('Office'));
    await button(screen, w.rename.save).press();
    expect(props.onRenameDirectory).toHaveBeenCalledWith(appliance, 'Office');
    await screen.rerender(<ManageWhombatsScreen {...props} hosted={[{ ...appliance, name: 'Office' }]} />);
    expect(screen.texts()).toContain(name);
    expect(screen.texts()).not.toContain(workLabel);
    await screen.unmount();
  });

  it('names the retired Whombat on its own Forget button and confirmation', async () => {
    const w = homeText('en');
    const retired = { ...work, device: appliance.device, peerId: appliance.contentPeerId };
    const label = `M4E4H · ${name}`;
    const props = baseProps({
      hosted: [{ ...appliance, state: 'retired' }],
      known: [work, retired],
    });
    const screen = await renderOnPhone(<ManageWhombatsScreen {...props} />);
    expect(screen.texts()).toContain(workLabel);
    await button(screen, w.forgetName(label)).press();
    expect(screen.texts()).toContain(w.device('phone').forgetConfirm(label));
    await button(screen, w.forgetIt).press();
    expect(props.onForget).toHaveBeenCalledWith(retired);
    await screen.unmount();
  });
});

describe('ManageWhombatsScreen unified passkey experience', () => {
  it('shows the Open-all bar and Unlock for a locked Whombat (never for a home), and opens UnlockSheet', async () => {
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
    expect(screen.buttons().some((b) => b.label === s.unlockName('Whombat Home'))).toBe(false);

    // Open-all bar triggers runOpenAll
    const openAllBtn = screen.buttons().find((b) => b.label === s.openAllPasskey);
    expect(openAllBtn).toBeDefined();
    await openAllBtn?.press();
    expect(runOpenAll).toHaveBeenCalledTimes(1);

    // Tapping Unlock on Cybex BV opens the UnlockSheet with passkey + wizard + 3 Whombat ways
    const unlockButtons = screen.buttons().filter((b) => b.label.includes(s.unlock));
    expect(unlockButtons.length).toBeGreaterThanOrEqual(1);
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

  it('changes the icon on this phone without opening a session and can follow the Whombat’s colour again', async () => {
    const words = whombatIdentityWords('nl');
    const props = baseProps({ known: [{ ...enrolledWork, accent: 'teal' }] });
    const screen = await renderOnPhone(<ManageWhombatsScreen {...props} />, { locale: 'nl' });
    const edit = async () => {
      await button(screen, homeText('nl').more(enrolledWork.name ?? '')).press();
      await button(screen, words.title).press();
    };
    const hasMark = (id: string) => screen.all('View').some((node) => node.props.testID === id);
    await edit();
    await button(screen, words.icons.briefcase).press();
    await button(screen, words.cancel).press();
    expect(hasMark('whombat-mark-letter-teal')).toBe(true);
    await edit();
    await button(screen, words.icons.star).press();
    await button(screen, unifiedWords('nl').accents.amber).press();
    await button(screen, words.save).press();
    expect(hasMark('whombat-mark-star-amber')).toBe(true);
    await edit();
    await button(screen, words.reset).press();
    await button(screen, words.save).press();
    expect(hasMark('whombat-mark-letter-teal')).toBe(true);
    expect(props.onOpen).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('homes on the account’s Link are Whombat Home’s: no row of theirs, one way to open Whombat Home', async () => {
    const w = homeText('en');
    const onHomeApp = vi.fn();
    const screen = await renderOnPhone(
      <ManageWhombatsScreen {...baseProps({ known: [enrolledWork], onHomeApp })} />,
    );
    // The Whombat words: the page counts and lists Whombats only.
    expect(screen.texts()).toContain(w.titleFor({ whombats: 1, homes: 0 }));
    expect(screen.texts()).not.toContain(w.titleHomes(2).toUpperCase());
    expect(screen.buttons().some((b) => b.label === w.openName('Whombat Home'))).toBe(false);
    expect(screen.buttons().some((b) => b.label === w.settingsName('Whombat Home'))).toBe(false);
    const links = homeAppLinks(screen);
    expect(links).toHaveLength(1);
    links[0]?.props.onPress?.({});
    expect(onHomeApp).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });

  it('a Whombat-only account sees no way to Whombat Home; adding adds a Whombat', async () => {
    const onAdd = vi.fn();
    const screen = await renderOnPhone(
      <ManageWhombatsScreen
        {...baseProps({ account: { ...NO_LINK_ACCOUNT, boxes: [workBox] }, known: [enrolledWork], onAdd })}
      />,
    );
    expect(homeAppLinks(screen)).toHaveLength(0);
    await button(screen, unifiedWords('en').switcher.add).press();
    expect(onAdd).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });

  it('nothing listed yet: Add your Whombat leads, and Whombat Home is a quiet way for someone here for a home', async () => {
    const w = homeText('en');
    const onAdd = vi.fn();
    const onHomeApp = vi.fn();
    const screen = await renderOnPhone(
      <ManageWhombatsScreen {...baseProps({ account: NO_LINK_ACCOUNT, onAdd, onHomeApp })} />,
    );
    expect(screen.texts()).toContain(w.emptyTitle);
    await button(screen, unifiedWords('en').switcher.add).press();
    expect(onAdd).toHaveBeenCalledTimes(1);
    homeAppLinks(screen)[0]?.props.onPress?.({});
    expect(onHomeApp).toHaveBeenCalledTimes(1);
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
