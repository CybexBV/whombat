/**
 * The passkey move's wizard as a person meets it: each step's picture and words for the state it is given, every
 * button calling its action, the guide's tabs, and the checklist that never touches what must be kept.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  CleanupDomainEntry,
  CleanupHoldEntry,
  MigrationBoxPlan,
  MigrationSummary,
} from '@whombat/client/managed';
import { unifiedWords } from '@whombat/client/unified';
import { describe, expect, it, vi } from 'vitest';
import { boxStage } from './MigrationVisuals';
import { PasskeyMigrationWizard } from './PasskeyMigrationWizard';
import type { MigrationStep, PasskeyMigrationController } from './types';

const W = unifiedWords();
/** The item of a fixture list at `i`, without a non-null assertion. */
function nth<T>(list: readonly T[], i: number): T {
  const item = list[i];
  if (item === undefined) throw new Error(`no item ${i}`);
  return item;
}
const M = W.migration;

function box(
  patch: Partial<MigrationBoxPlan> & Pick<MigrationBoxPlan, 'device' | 'status'>,
): MigrationBoxPlan {
  return {
    name: patch.device,
    kind: 'whombat',
    host: `${patch.device}.example.com`,
    enrolled: true,
    reachable: true,
    hasUnifiedKey: false,
    unifiedCredentialIds: [],
    adoptableCredentialIds: [],
    legacyPasskeys: [],
    supportsRetireLegacy: true,
    needsBackupVerify: false,
    canRetireLegacy: false,
    purpose: null,
    accent: null,
    ...patch,
  };
}

function summary(patch: Partial<MigrationSummary> = {}): MigrationSummary {
  const boxes = patch.boxes ?? [];
  const n = (s: MigrationBoxPlan['status']) => boxes.filter((b) => b.status === s).length;
  const done = n('done');
  return {
    overall: 'in_progress',
    shouldPromptMigration: true,
    keyAction: 'create',
    targetCredentialId: null,
    boxes,
    counts: {
      total: boxes.length,
      done,
      remaining: boxes.length - done,
      offline: n('offline'),
      locked: n('locked'),
      open: n('open'),
      backupsPending: n('backups_pending'),
      readyToRetire: n('ready_to_retire'),
      needsUpdate: n('needs_update'),
    },
    legacyControlPasskeys: [],
    protectedControlPasskeyIds: [],
    canRemoveLegacyControl: false,
    cleanup: {
      keep: { domain: 'app.whombat.com', credentialId: 'cred_1', label: 'Your Whombats' },
      safeToDelete: [],
      keepForNow: [],
      whombatAppInviteWarning: false,
    },
    ...patch,
  };
}

function controller(patch: Partial<PasskeyMigrationController> = {}): PasskeyMigrationController {
  return {
    step: 'welcome',
    setStep: vi.fn(),
    loading: false,
    busyAction: null,
    prompt: null,
    error: null,
    notice: null,
    clearError: vi.fn(),
    summary: summary(),
    accountEmail: 'mara@example.com',
    inlineEnroll: null,
    closeInlineEnroll: vi.fn(),
    onInlineEnrolled: vi.fn(),
    refresh: vi.fn(async () => {}),
    unlockWithPasskey: vi.fn(async () => {}),
    connectBoxViaBridge: vi.fn(async () => {}),
    connectBoxViaScreen: vi.fn(),
    connectBoxViaKit: vi.fn(),
    linkAllConnected: vi.fn(async () => {}),
    hintMissingOffer: false,
    replaceMissingKey: vi.fn(async () => {}),
    verifyBackups: vi.fn(async () => {}),
    retireLegacyOnBox: vi.fn(async () => {}),
    retireAllReady: vi.fn(async () => {}),
    removeLegacyControlPasskeys: vi.fn(async () => {}),
    finish: vi.fn(),
    exit: vi.fn(),
    ...patch,
  };
}

const at = (step: MigrationStep, patch: Partial<PasskeyMigrationController> = {}) => {
  const c = controller({ step, ...patch });
  render(<PasskeyMigrationWizard controller={c} />);
  return c;
};

describe('PasskeyMigrationWizard frame', () => {
  it('marks its step and lets every step be opened from the rail and the phone bar', async () => {
    const c = at('key');
    const root = screen.getByTestId('passkey-migration-wizard');
    expect(root.dataset.step).toBe('key');
    expect(screen.getByTestId('migration-rail-step-key').getAttribute('aria-current')).toBe('step');
    expect(screen.getByTestId('migration-rail-step-welcome').dataset.state).toBe('done');
    expect(screen.getByTestId('migration-tab-step-key').getAttribute('aria-current')).toBe('step');

    await userEvent.click(screen.getByTestId('migration-rail-step-tidy'));
    expect(c.setStep).toHaveBeenLastCalledWith('tidy');
    await userEvent.click(screen.getByTestId('migration-tab-step-boxes'));
    expect(c.setStep).toHaveBeenLastCalledWith('boxes');
  });

  it('leaves for Your Whombats from the rail and the phone bar', async () => {
    const c = at('welcome');
    await userEvent.click(screen.getByTestId('migration-exit'));
    await userEvent.click(screen.getByTestId('migration-exit-mobile'));
    expect(c.exit).toHaveBeenCalledTimes(2);
  });

  it('shows an error that can be dismissed', async () => {
    const c = at('boxes', { error: 'Something failed' });
    expect(screen.getByRole('alert').textContent).toContain('Something failed');
    await userEvent.click(screen.getByTestId('migration-error-dismiss'));
    expect(c.clearError).toHaveBeenCalledOnce();
  });

  it('shows the browser’s passkey prompt and a calm notice while they last', () => {
    at('boxes', { prompt: 'Touch your key', notice: 'All tidy' });
    expect(screen.getByTestId('migration-prompt').textContent).toContain('Touch your key');
    expect(screen.getByTestId('migration-notice').textContent).toContain('All tidy');
  });

  it('shows the boxes’ progress on the rail once there are boxes', () => {
    at('welcome', {
      summary: summary({
        boxes: [box({ device: 'a', status: 'done' }), box({ device: 'b', status: 'open' })],
      }),
    });
    expect(screen.getByTestId('migration-rail-progress').textContent).toContain(M.boxesProgress(1, 2));
  });
});

describe('step 1: what’s changing', () => {
  it('draws before and now with the privacy note, and starts or skips', async () => {
    const c = at('welcome');
    const diagram = screen.getByTestId('migration-before-now');
    expect(diagram.textContent).toContain(M.beforeTitle);
    expect(diagram.textContent).toContain(M.afterTitle);
    expect(diagram.textContent).toContain('work.whombat.app');
    expect(diagram.textContent).toContain('app.whombat.com');
    expect(screen.getByTestId('migration-privacy').textContent).toContain(M.privacyNote);

    await userEvent.click(screen.getByTestId('migration-welcome-start'));
    expect(c.setStep).toHaveBeenCalledWith('key');
    await userEvent.click(screen.getByTestId('migration-welcome-skip'));
    expect(c.exit).toHaveBeenCalledOnce();
  });
});

describe('step 2: your one key', () => {
  it.each([
    ['create', M.keyTitleCreate, M.keyCtaCreate],
    ['reuse', M.keyTitleReuse, M.keyCtaReuse],
    ['adopt', M.keyTitleAdopt, M.keyCtaAdopt],
  ] as const)('words the key for %s', async (keyAction, title, cta) => {
    const c = at('key', { summary: summary({ keyAction }) });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title);
    expect(screen.getByTestId('migration-key-vault').dataset.action).toBe(keyAction);
    expect(screen.getByTestId('migration-key-vault').textContent).toContain('mara@example.com');
    expect(screen.getByTestId('migration-scope-mobile').textContent).toBe(M.keyScopeMobile);
    const go = screen.getByTestId('migration-key-continue');
    expect(go.textContent).toBe(cta);
    await userEvent.click(go);
    expect(c.setStep).toHaveBeenCalledWith('boxes');
  });

  it('goes back to the first step', async () => {
    const c = at('key');
    await userEvent.click(screen.getByTestId('migration-back'));
    expect(c.setStep).toHaveBeenCalledWith('welcome');
  });
});

describe('step 3: your Whombats', () => {
  const boxes = [
    box({ device: 'locked', status: 'locked', enrolled: false }),
    box({ device: 'open', status: 'open' }),
    box({ device: 'backups', status: 'backups_pending', hasUnifiedKey: true }),
    box({ device: 'retire', status: 'ready_to_retire', hasUnifiedKey: true, canRetireLegacy: true }),
    box({ device: 'offline', status: 'offline', reachable: false }),
    box({ device: 'update', status: 'needs_update' }),
    box({ device: 'done', status: 'done', hasUnifiedKey: true, kind: 'homebox' }),
  ];

  it('gives each Whombat its status and only the actions its status needs', () => {
    at('boxes', { summary: summary({ boxes }) });
    const status = (d: string) =>
      within(screen.getByTestId(`migration-box-${d}`)).getByTestId('migration-box-status');
    expect(status('locked').textContent).toBe(M.boxStatusLocked);
    expect(status('open').textContent).toBe(M.boxStatusOpen);
    expect(status('backups').textContent).toBe(M.boxStatusBackups);
    expect(status('retire').textContent).toBe(M.boxStatusRetire);
    expect(status('offline').textContent).toBe(M.boxStatusOffline);
    expect(status('update').textContent).toBe(M.boxStatusUpdate);
    expect(status('done').textContent).toBe(M.boxStatusDone);

    expect(screen.getByTestId('migration-box-bridge-locked')).toBeTruthy();
    expect(screen.getByTestId('migration-box-verify-backups')).toBeTruthy();
    expect(screen.getByTestId('migration-box-retire-retire')).toBeTruthy();
    for (const d of ['offline', 'update', 'done', 'open']) {
      expect(within(screen.getByTestId(`migration-box-${d}`)).queryAllByRole('button')).toHaveLength(0);
    }
    expect(screen.getByTestId('migration-phone-tip').textContent).toContain(M.boxPhoneTipTitle);
    expect(screen.getByTestId('migration-boxes-progress').textContent).toContain(M.boxesProgress(1, 7));
  });

  it('offers passkey unlock instead of subdomain bridge buttons for a locked Whombat Home box', async () => {
    const c = at('boxes', {
      summary: summary({
        boxes: [
          box({
            device: 'homebox-1',
            name: 'Whombat Home',
            kind: 'homebox',
            host: 'house.whombat.app',
            status: 'locked',
            enrolled: false,
          }),
        ],
      }),
    });
    const card = screen.getByTestId('migration-box-homebox-1');
    expect(within(card).queryByTestId('migration-box-bridge-homebox-1')).toBeNull();
    expect(within(card).queryByTestId('migration-box-screen-homebox-1')).toBeNull();
    expect(within(card).queryByTestId('migration-box-kit-homebox-1')).toBeNull();
    expect(card.textContent).not.toContain('house.whombat.app');
    expect(card.textContent).toContain(M.boxPhoneTipBody);
    await userEvent.click(within(card).getByTestId('migration-box-unlock-homebox-1'));
    expect(c.unlockWithPasskey).toHaveBeenCalledOnce();
  });

  it('calls each Whombat’s actions with its device', async () => {
    const c = at('boxes', { summary: summary({ boxes }) });
    await userEvent.click(screen.getByTestId('migration-box-bridge-locked'));
    expect(c.connectBoxViaBridge).toHaveBeenCalledWith('locked');
    await userEvent.click(screen.getByTestId('migration-box-screen-locked'));
    expect(c.connectBoxViaScreen).toHaveBeenCalledWith('locked');
    await userEvent.click(screen.getByTestId('migration-box-kit-locked'));
    expect(c.connectBoxViaKit).toHaveBeenCalledWith('locked');
    await userEvent.click(screen.getByTestId('migration-box-verify-backups'));
    expect(c.verifyBackups).toHaveBeenCalledWith('backups');
    await userEvent.click(screen.getByTestId('migration-box-retire-retire'));
    expect(c.retireLegacyOnBox).toHaveBeenCalledWith('retire');
    await userEvent.click(screen.getByTestId('migration-refresh'));
    await userEvent.click(screen.getByTestId('migration-phone-tip-refresh'));
    expect(c.refresh).toHaveBeenCalledTimes(2);
  });

  it('links all connected Whombats first, and says so while it links', async () => {
    const c = at('boxes', { summary: summary({ boxes }) });
    expect(screen.queryByTestId('migration-retire-all')).toBeNull();
    expect(screen.queryByTestId('migration-replace-missing-key')).toBeNull();
    await userEvent.click(screen.getByTestId('migration-link-all'));
    expect(c.linkAllConnected).toHaveBeenCalledOnce();
  });

  it('offers an explicit create-new-passkey button when reusing or adopting a passkey fails', async () => {
    const c = at('boxes', {
      summary: summary({ keyAction: 'reuse', targetCredentialId: 'cred_missing', boxes }),
      hintMissingOffer: true,
    });
    const btn = screen.getByTestId('migration-replace-missing-key');
    expect(btn.textContent).toBe(M.boxesReplaceMissingKey);
    await userEvent.click(btn);
    expect(c.replaceMissingKey).toHaveBeenCalledOnce();

    const adopt = controller({
      step: 'boxes',
      summary: summary({ keyAction: 'adopt', targetCredentialId: 'cred_other_manager', boxes }),
      hintMissingOffer: true,
    });
    const view = render(<PasskeyMigrationWizard controller={adopt} />);
    await userEvent.click(within(view.container).getByTestId('migration-replace-missing-key'));
    expect(adopt.replaceMissingKey).toHaveBeenCalledOnce();
  });

  it('holds every other action while one runs', () => {
    at('boxes', { summary: summary({ boxes }), busyAction: 'link-all' });
    const linking = screen.getByTestId('migration-link-all') as HTMLButtonElement;
    expect(linking.textContent).toBe(M.boxesLinking);
    expect(linking.disabled).toBe(true);
    expect((screen.getByTestId('migration-box-bridge-locked') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('migration-box-verify-backups') as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers to retire older keys everywhere once nothing needs linking', async () => {
    const ready = [nth(boxes, 3), nth(boxes, 6)];
    const c = at('boxes', { summary: summary({ boxes: ready }) });
    expect(screen.queryByTestId('migration-link-all')).toBeNull();
    expect(screen.queryByTestId('migration-phone-tip')).toBeNull();
    await userEvent.click(screen.getByTestId('migration-retire-all'));
    expect(c.retireAllReady).toHaveBeenCalledOnce();
  });

  it('says it is retiring and verifying while those run', () => {
    const { unmount } = render(
      <PasskeyMigrationWizard
        controller={controller({
          step: 'boxes',
          summary: summary({ boxes: [nth(boxes, 3)] }),
          busyAction: 'retire-all',
        })}
      />,
    );
    expect(screen.getByTestId('migration-retire-all').textContent).toBe(M.boxesRetiring);
    unmount();
    at('boxes', { summary: summary({ boxes: [nth(boxes, 2)] }), busyAction: 'verify:backups' });
    expect(screen.getByTestId('migration-box-verify-backups').textContent).toBe(M.boxVerifyingBackups);
  });

  it('continues to tidying up, partly when some Whombats wait', async () => {
    const c = at('boxes', { summary: summary({ boxes }) });
    const go = screen.getByTestId('migration-boxes-continue');
    expect(go.textContent).toBe(M.boxesContinuePartial);
    await userEvent.click(go);
    expect(c.setStep).toHaveBeenCalledWith('tidy');
    await userEvent.click(screen.getByTestId('migration-back'));
    expect(c.setStep).toHaveBeenCalledWith('key');
  });

  it('says plainly it continues when every Whombat is done', () => {
    at('boxes', { summary: summary({ boxes: [nth(boxes, 6)] }) });
    expect(screen.getByTestId('migration-boxes-continue').textContent).toBe(M.boxesContinue);
  });

  it('draws where each Whombat stands on its way', () => {
    expect(boxStage(nth(boxes, 0))).toEqual({ reached: 0, held: false });
    expect(boxStage(nth(boxes, 1))).toEqual({ reached: 1, held: false });
    expect(boxStage(nth(boxes, 2))).toEqual({ reached: 2, held: false });
    expect(boxStage(nth(boxes, 3))).toEqual({ reached: 3, held: false });
    expect(boxStage(nth(boxes, 4))).toEqual({ reached: 1, held: true });
    expect(boxStage(nth(boxes, 6))).toEqual({ reached: 4, held: false });
  });
});

describe('step 4: tidy up', () => {
  const safe: CleanupDomainEntry[] = [
    { domain: 'whombat.app', reason: 'whombat_app_legacy', boxNames: ['Work'], credentialCount: 1 },
    { domain: 'work.example.com', reason: 'box_subdomain', boxNames: ['Work'], credentialCount: 1 },
    {
      domain: 'app.whombat.com',
      reason: 'older_account_passkey',
      boxNames: [],
      credentialCount: 1,
      olderNames: ['Old laptop'],
    },
  ];
  const held: CleanupHoldEntry[] = [
    { domain: 'home.example.com', reason: 'box_offline', boxNames: ['Home'] },
    { domain: 'lab.example.com', reason: 'box_locked', boxNames: ['Lab'] },
  ];

  it('shows what to keep, what can go and each one’s reason', () => {
    at('tidy', {
      summary: summary({
        boxes: [box({ device: 'w', status: 'done' })],
        cleanup: {
          keep: { domain: 'app.whombat.com', credentialId: 'c', label: 'Your Whombats' },
          safeToDelete: safe,
          keepForNow: [],
          whombatAppInviteWarning: true,
        },
      }),
    });
    expect(screen.getByTestId('migration-keep').textContent).toContain('app.whombat.com');
    // The reminder about invited Whombats sits right under the `whombat.app` row, and only there.
    const whombatAppRow = screen.getByTestId('migration-safe-item-whombat.app').closest('li');
    expect(within(whombatAppRow as HTMLElement).getByTestId('migration-invited-note').textContent).toContain(
      'whombat.app',
    );
    expect(screen.getAllByTestId('migration-invited-note')).toHaveLength(1);
    expect(screen.getByTestId('migration-keep').textContent).toContain(M.tidyKeepBadge);
    expect(screen.queryByTestId('migration-hold')).toBeNull();
    expect(screen.getByTestId('migration-safe-item-whombat.app').textContent).toContain(M.tidySafeItemLegacy);
    expect(screen.getByTestId('migration-safe-item-work.example.com').textContent).toContain(
      M.tidySafeItemBox(['Work']),
    );
    expect(screen.getByTestId('migration-safe-item-app.whombat.com').textContent).toContain(
      M.tidySafeItemControl(['Old laptop']),
    );
    expect(screen.getByTestId('migration-tidy-summary').textContent).toContain(M.tidyDoneTitle);
    expect(screen.getByTestId('migration-tidy-summary').textContent).toContain(M.tidyDoneSub);
  });

  it('keeps held domains with their reason and checks off only what can go', async () => {
    at('tidy', {
      summary: summary({
        boxes: [box({ device: 'h', status: 'offline' })],
        cleanup: {
          keep: { domain: 'app.whombat.com', credentialId: 'c', label: 'Your Whombats' },
          safeToDelete: [nth(safe, 1)],
          keepForNow: held,
          whombatAppInviteWarning: false,
        },
      }),
    });
    expect(screen.getByTestId('migration-rail-step-boxes').dataset.state).toBe('todo');
    expect(screen.getByTestId('migration-hold-home.example.com').textContent).toContain(
      M.tidyHoldOffline(['Home']),
    );
    expect(screen.getByTestId('migration-hold-lab.example.com').textContent).toContain(
      M.tidyHoldLocked(['Lab']),
    );
    expect(screen.getByTestId('migration-tidy-summary').textContent).toContain(M.tidyDonePartialTitle);
    expect(screen.getByTestId('migration-tidy-summary').textContent).toContain(M.tidyDonePartialSub);

    const item = screen.getByTestId('migration-safe-item-work.example.com');
    expect(item.getAttribute('aria-pressed')).toBe('false');
    await userEvent.click(item);
    expect(item.getAttribute('aria-pressed')).toBe('true');
    // The held ones stay as they were: nothing to tick, nothing changed.
    const hold = screen.getByTestId('migration-hold');
    expect(within(hold).queryAllByRole('button')).toHaveLength(0);
    expect(hold.textContent).toContain('home.example.com');
    await userEvent.click(item);
    expect(item.getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps whombat.app while it may still open invited Whombats elsewhere, without the reminder', () => {
    at('tidy', {
      summary: summary({
        boxes: [box({ device: 'w', status: 'done' })],
        cleanup: {
          keep: { domain: 'app.whombat.com', credentialId: 'c', label: 'Your Whombats' },
          safeToDelete: [nth(safe, 1)],
          keepForNow: [{ domain: 'whombat.app', reason: 'invited_or_other_browser', boxNames: [] }],
          whombatAppInviteWarning: false,
        },
      }),
    });
    expect(screen.getByTestId('migration-hold-whombat.app').textContent).toContain(M.tidyHoldInvited);
    expect(screen.queryByTestId('migration-safe-item-whombat.app')).toBeNull();
    expect(screen.queryByTestId('migration-invited-note')).toBeNull();
  });

  it('says so when nothing needs deleting', () => {
    at('tidy');
    expect(screen.getByTestId('migration-safe-empty').textContent).toBe(M.tidySafeEmpty);
  });

  it('removes older account passkeys only once every Whombat is done', async () => {
    const legacy = [
      {
        id: 'pk_old',
        name: 'Old laptop',
        appliance: null,
        createdAt: '2026-01-01T00:00:00Z',
        lastUsedAt: null,
      },
    ];
    const { unmount } = render(
      <PasskeyMigrationWizard
        controller={controller({
          step: 'tidy',
          summary: summary({ boxes: [box({ device: 'x', status: 'open' })], legacyControlPasskeys: legacy }),
        })}
      />,
    );
    expect(screen.queryByTestId('migration-remove-control')).toBeNull();
    unmount();
    const c = at('tidy', {
      summary: summary({
        keyAction: 'reuse',
        boxes: [box({ device: 'x', status: 'done' })],
        legacyControlPasskeys: legacy,
        canRemoveLegacyControl: true,
      }),
    });
    await userEvent.click(screen.getByTestId('migration-remove-control'));
    expect(c.removeLegacyControlPasskeys).toHaveBeenCalledOnce();
  });

  it('switches the password manager guide by click and by arrow keys', async () => {
    at('tidy');
    const panel = () => screen.getByTestId('migration-guide-panel');
    const [onePassword, apple, google] = [nth(M.guides, 0), nth(M.guides, 1), nth(M.guides, 2)];
    expect(panel().dataset.guide).toBe('1password');
    expect(panel().textContent).toContain(onePassword.steps[0]);

    await userEvent.click(screen.getByTestId('migration-guide-tab-apple'));
    expect(screen.getByTestId('migration-guide-tab-apple').getAttribute('aria-selected')).toBe('true');
    expect(panel().textContent).toContain(apple.steps[0]);

    fireEvent.keyDown(screen.getByTestId('migration-guide-tab-apple'), { key: 'ArrowRight' });
    expect(panel().dataset.guide).toBe('google');
    expect(panel().textContent).toContain(google.steps[2]);
    expect(document.activeElement).toBe(screen.getByTestId('migration-guide-tab-google'));

    fireEvent.keyDown(screen.getByTestId('migration-guide-tab-google'), { key: 'ArrowRight' });
    expect(panel().dataset.guide).toBe('1password');
    expect(screen.getAllByRole('tab')).toHaveLength(3);
  });

  it('finishes into all Whombats or goes back a step', async () => {
    const c = at('tidy');
    await userEvent.click(screen.getByTestId('migration-finish'));
    expect(c.finish).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByTestId('migration-tidy-back'));
    expect(c.setStep).toHaveBeenCalledWith('boxes');
  });
});
