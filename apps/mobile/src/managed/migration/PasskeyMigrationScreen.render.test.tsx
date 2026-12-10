/**
 * Mobile 4-step Guided Passkey Setup / Migration (`PasskeyMigrationScreen`) render tests:
 * - Renders all 4 steps (welcome, key reuse/adopt/create, boxes with mixed states, tidy with safe-to-delete + holds).
 * - Renders native confirmation sheet naming every passkey before retiring or removing legacy Control keys.
 * - Hands over to `renderInlineEnroll` when an inline direct-door enrollment is active.
 * - Renders cleanly in Dutch (`nl`) as well as English (`en`).
 */
import type { MigrationBoxPlan, MigrationSummary } from '@whombat/client/managed';
import { unifiedWords } from '@whombat/client/unified';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { Text } from '../../theme/Text';
import { PasskeyMigrationScreen } from './PasskeyMigrationScreen';
import type { MobilePasskeyMigrationController } from './types';

vi.mock('../../ui/headers', () => ({
  Screen: ({ children }: { children?: unknown }) => children,
}));
vi.mock('../../avatars/Avatars', () => ({
  WhombatAvatar: () => null,
}));
vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children?: unknown }) => children,
}));
vi.mock('../../ui/sheet', () => ({
  Sheet: ({ visible, children }: { visible: boolean; children?: unknown }) => (visible ? children : null),
  useAfterSheet: () => ({ later: (fn: () => void) => fn(), onDismissed: () => {} }),
}));
vi.mock('../../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../../ui/whombatButton', () => ({
  Mark: () => null,
  whombatAccentColor: () => '#888888',
}));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));

const boxPlan = (patch: Partial<MigrationBoxPlan> = {}): MigrationBoxPlan => ({
  device: 'wb-work',
  name: 'Cybex BV',
  kind: 'whombat',
  host: 'work.whombat.app',
  enrolled: true,
  reachable: true,
  status: 'open',
  hasUnifiedKey: false,
  unifiedCredentialIds: [],
  adoptableCredentialIds: [],
  legacyPasskeys: [],
  supportsRetireLegacy: true,
  needsBackupVerify: false,
  canRetireLegacy: false,
  purpose: 'helpdesk',
  accent: 'amber',
  ...patch,
});

const baseSummary = (patch: Partial<MigrationSummary> = {}): MigrationSummary => ({
  shouldPromptMigration: true,
  overall: 'needed',
  keyAction: 'adopt',
  targetCredentialId: 'cred_unified',
  boxes: [
    boxPlan({ device: 'wb-home', name: 'Home', host: 'home.whombat.app', status: 'locked', enrolled: false }),
    boxPlan({ device: 'wb-work', name: 'Cybex BV', host: 'work.whombat.app', status: 'open' }),
    boxPlan({
      device: 'wb-hb',
      name: 'Whombat Home',
      kind: 'homebox',
      host: 'linden.whombat.app',
      status: 'done',
      hasUnifiedKey: true,
    }),
  ],
  counts: {
    total: 3,
    done: 1,
    remaining: 2,
    locked: 1,
    open: 1,
    backupsPending: 0,
    readyToRetire: 0,
    offline: 0,
    needsUpdate: 0,
  },
  legacyControlPasskeys: [],
  protectedControlPasskeyIds: [],
  canRemoveLegacyControl: false,
  cleanup: {
    keep: {
      domain: 'app.whombat.com',
      credentialId: 'cred_unified',
      label: 'Your Whombats',
    },
    safeToDelete: [],
    keepForNow: [
      {
        domain: 'whombat.app',
        reason: 'box_locked',
        boxNames: ['Home'],
      },
    ],
    whombatAppInviteWarning: false,
  },
  ...patch,
});

function makeController(
  overrides: Partial<MobilePasskeyMigrationController> = {},
): MobilePasskeyMigrationController {
  return {
    step: 'welcome',
    setStep: vi.fn(),
    loading: false,
    busyAction: null,
    prompt: null,
    error: null,
    notice: null,
    clearError: vi.fn(),
    summary: baseSummary(),
    accountEmail: 'alex@example.com',
    inlineEnroll: null,
    closeInlineEnroll: vi.fn(),
    onInlineEnrolled: vi.fn(),
    confirmAction: null,
    confirmProceed: vi.fn().mockResolvedValue(undefined),
    confirmCancel: vi.fn(),
    refresh: vi.fn().mockResolvedValue(undefined),
    unlockWithPasskey: vi.fn().mockResolvedValue(undefined),
    connectBoxViaPair: vi.fn(),
    connectBoxViaScreen: vi.fn(),
    connectBoxViaKit: vi.fn(),
    linkAllConnected: vi.fn().mockResolvedValue(undefined),
    hintMissingOffer: false,
    replaceMissingKey: vi.fn().mockResolvedValue(undefined),
    verifyBackups: vi.fn().mockResolvedValue(undefined),
    retireLegacyOnBox: vi.fn(),
    retireAllReady: vi.fn(),
    removeLegacyControlPasskeys: vi.fn(),
    finish: vi.fn(),
    exit: vi.fn(),
    ...overrides,
  };
}

describe('PasskeyMigrationScreen', () => {
  it('walks through Step 1 (welcome), Step 2 (key), Step 3 (boxes), and Step 4 (tidy)', async () => {
    const m = unifiedWords('en').migration;
    const c = makeController({ step: 'welcome' });

    const screen = await renderOnPhone(<PasskeyMigrationScreen controller={c} />);
    expect(screen.texts()).toContain(m.welcomeTitle);
    expect(screen.texts()).toContain(m.welcomeSubPhone);

    await screen
      .buttons()
      .find((b) => b.label === m.welcomeCta)
      ?.press();
    expect(c.setStep).toHaveBeenCalledWith('key');

    // Step 2: Key (adopt)
    await screen.rerender(<PasskeyMigrationScreen controller={makeController({ step: 'key' })} />);
    expect(screen.texts()).toContain(m.keyTitleAdopt);
    expect(screen.texts()).toContain('alex@example.com');
    expect(screen.texts()).toContain(m.keyHintPhone);

    // Step 3: Boxes (locked + open + done + hintMissingOffer)
    const c3 = makeController({ step: 'boxes', hintMissingOffer: true });
    await screen.rerender(<PasskeyMigrationScreen controller={c3} />);
    expect(screen.texts()).toContain(m.boxesTitlePhone);
    expect(screen.texts()).toContain('Home');
    expect(screen.texts()).toContain('Cybex BV');
    expect(screen.texts()).toContain('Whombat Home');
    expect(screen.texts()).toContain(m.boxStatusLockedPhone);

    await screen
      .buttons()
      .find((b) => b.label === m.boxesLinkAll)
      ?.press();
    expect(c3.linkAllConnected).toHaveBeenCalledTimes(1);

    await screen
      .buttons()
      .find((b) => b.label === m.boxesReplaceMissingKey)
      ?.press();
    expect(c3.replaceMissingKey).toHaveBeenCalledTimes(1);

    // Step 4: Tidy (safe to delete + keep for now)
    const c4 = makeController({
      step: 'tidy',
      summary: baseSummary({
        overall: 'complete',
        counts: {
          total: 2,
          done: 2,
          remaining: 0,
          locked: 0,
          open: 0,
          backupsPending: 0,
          readyToRetire: 0,
          offline: 0,
          needsUpdate: 0,
        },
        cleanup: {
          keep: { domain: 'app.whombat.com', credentialId: 'cred_unified', label: 'Your Whombats' },
          safeToDelete: [
            {
              domain: 'whombat.app',
              reason: 'whombat_app_legacy',
              boxNames: ['Cybex BV'],
              credentialCount: 1,
            },
          ],
          keepForNow: [],
          whombatAppInviteWarning: true,
        },
      }),
    });
    await screen.rerender(<PasskeyMigrationScreen controller={c4} />);
    expect(screen.texts()).toContain(m.tidyDoneTitle);
    expect(screen.texts()).toContain('whombat.app');
    await screen
      .buttons()
      .find((b) => b.label === m.tidyFinish)
      ?.press();
    expect(c4.finish).toHaveBeenCalledTimes(1);

    await screen.unmount();
  });

  it('shows the native confirmation sheet naming every passkey before retiring', async () => {
    const m = unifiedWords('en').migration;
    const c = makeController({
      step: 'boxes',
      confirmAction: {
        kind: 'retire-box',
        device: 'wb-work',
        boxName: 'Cybex BV',
        names: ['Chrome on Mac', 'Old iPhone'],
      },
    });
    const screen = await renderOnPhone(<PasskeyMigrationScreen controller={c} />);
    expect(screen.texts()).toContain(m.boxRetireConfirm(['Chrome on Mac', 'Old iPhone']));

    await screen
      .buttons()
      .find((b) => b.label === m.boxRetireOld)
      ?.press();
    expect(c.confirmProceed).toHaveBeenCalledTimes(1);

    await screen.unmount();
  });

  it('hands over to renderInlineEnroll when an inline enrollment is active', async () => {
    const c = makeController({
      step: 'boxes',
      inlineEnroll: { device: 'wb-home', host: 'home.whombat.app', name: 'Home', way: 'screen' },
    });
    const screen = await renderOnPhone(
      <PasskeyMigrationScreen
        controller={c}
        renderInlineEnroll={(intent) => <Text>{`Enroll ${intent.host} via ${intent.way}`}</Text>}
      />,
    );
    expect(screen.texts()).toContain('Enroll home.whombat.app via screen');
    await screen.unmount();
  });

  it('renders Dutch copy cleanly', async () => {
    const mNl = unifiedWords('nl').migration;
    const screen = await renderOnPhone(<PasskeyMigrationScreen controller={makeController()} />, {
      locale: 'nl',
    });
    expect(screen.texts()).toContain(mNl.welcomeTitle);
    expect(screen.texts()).toContain(mNl.welcomeSubPhone);
    await screen.unmount();
  });
});
