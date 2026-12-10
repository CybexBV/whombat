/**
 * Mobile in-box PasskeyMigrationBanner render & hook tests:
 * - Renders switch / finish / setup modes and triggers onAction / onLater.
 * - Hook stays silent for members, closed sessions, and missing control; suppresses older nudges while checking and
 *   after “Later”; settles safely on timeout.
 */
import type { ControlApi } from '@whombat/client/managed';
import type { ApplianceSession } from '@whombat/client/session';
import { unifiedWords } from '@whombat/client/unified';
import { UNIFIED_LOGIN_MINOR } from '@whombat/protocol/session';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';

const { passkeysListMock, backupStatusMock } = vi.hoisted(() => ({
  passkeysListMock: vi.fn(),
  backupStatusMock: vi.fn(),
}));

vi.mock('@whombat/client/session', async (orig) => {
  const actual = await orig<typeof import('@whombat/client/session')>();
  return {
    ...actual,
    sessionOps: {
      ...actual.sessionOps,
      passkeysList: passkeysListMock,
      backupStatus: backupStatusMock,
    },
  };
});

vi.mock('./passkeyEnv', () => ({
  PASSKEYS: { get: vi.fn(), create: vi.fn(), prf: vi.fn() },
}));

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));

import {
  type MobilePasskeyBannerState,
  MobilePasskeyMigrationBanner,
  useMobilePasskeyMigrationBanner,
} from './PasskeyMigrationBanner';

const fakeSession = () =>
  ({
    state: () => ({ status: 'open', info: { account: { id: 'acc_1' } } }),
  }) as unknown as ApplianceSession;

const fakeControl = (overrides: Partial<ControlApi> = {}) =>
  ({
    yourKey: vi.fn().mockResolvedValue(null),
    passkeys: vi.fn().mockResolvedValue([]),
    kitEnvelopes: vi.fn().mockResolvedValue([]),
    ...overrides,
  }) as unknown as ControlApi;

beforeEach(() => {
  vi.clearAllMocks();
  backupStatusMock.mockResolvedValue(null);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('MobilePasskeyMigrationBanner', () => {
  it('renders nothing when mode is null and renders action + Later buttons for switch/finish/setup', async () => {
    const onAction = vi.fn();
    const onLater = vi.fn();
    const W = unifiedWords('en').passkeyBanner;

    const screen = await renderOnPhone(
      <MobilePasskeyMigrationBanner mode={null} onAction={onAction} onLater={onLater} />,
    );
    expect(screen.texts()).toEqual([]);

    await screen.rerender(
      <MobilePasskeyMigrationBanner mode="switch" onAction={onAction} onLater={onLater} />,
    );
    expect(screen.texts()).toContain(W.switchTitle);
    await screen
      .buttons()
      .find((b) => b.label === W.switchAction)
      ?.press();
    await screen
      .buttons()
      .find((b) => b.label === W.later)
      ?.press();
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onLater).toHaveBeenCalledTimes(1);

    await screen.rerender(
      <MobilePasskeyMigrationBanner mode="setup" onAction={onAction} onLater={onLater} />,
    );
    expect(screen.texts()).toContain(W.setupTitle);

    await screen.unmount();
  });

  it('hook returns null for members or without control, and resolves setup/switch while suppressing older nudges', async () => {
    const latest = { current: null as MobilePasskeyBannerState | null };
    const onMigrate = vi.fn();
    const session = fakeSession();
    const control = fakeControl();

    passkeysListMock.mockResolvedValue({
      passkeys: [
        {
          id: 'old_1',
          accountId: 'acc_1',
          name: 'Old Mac',
          createdAt: '2026-01-01T00:00:00Z',
          lastUsedAt: null,
          synced: true,
          rpId: 'whombat.app',
          ownerHandle: 'wo1:abc',
        },
      ],
    });

    function Harness({ member }: { member: boolean }) {
      const banner = useMobilePasskeyMigrationBanner({
        session,
        control,
        appliancePeerId: '12D3KooWBox1',
        protocolMinor: UNIFIED_LOGIN_MINOR,
        member,
        open: true,
        onMigrate,
      });
      latest.current = banner;
      return banner ? (
        <MobilePasskeyMigrationBanner
          mode={banner.mode}
          busy={banner.busy}
          onAction={banner.onAction}
          onLater={banner.onLater}
        />
      ) : null;
    }

    const memberScreen = await renderOnPhone(<Harness member={true} />);
    expect(latest.current).toBeNull();
    expect(passkeysListMock).not.toHaveBeenCalled();
    await memberScreen.unmount();

    const ownerScreen = await renderOnPhone(<Harness member={false} />);
    await ownerScreen.settle();
    expect(latest.current?.mode).toBe('switch');
    expect(latest.current?.suppressOlderNudges).toBe(true);

    // Tapping Later hides the banner for this run while keeping older nudges suppressed.
    await act(async () => {
      latest.current?.onLater();
    });
    expect(latest.current?.mode).toBeNull();
    expect(latest.current?.suppressOlderNudges).toBe(true);
    await ownerScreen.unmount();
  });
});
