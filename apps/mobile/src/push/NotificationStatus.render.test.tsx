import { describe, expect, it, vi } from 'vitest';
import { mobileTranslator } from '../i18n/translate';
import { memoryStore, STORAGE_KEYS } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { ThemeProvider, useTheme } from '../theme/theme';
import { NotificationStatus } from './NotificationStatus';
import type { PushVisit } from './visit';

vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children?: unknown }) => children,
}));
vi.mock('../avatars/Avatars', () => ({ WhombatAvatar: () => null }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../managed/productFrame', () => ({ FrameBrand: () => null, HomeTip: () => null }));

describe('opening a notification that cannot load', () => {
  it.each([
    ['en', 'light'],
    ['nl', 'dark'],
  ])('names the target and offers Back and retry in %s, %s', async (locale, theme) => {
    const { t } = mobileTranslator(locale);
    const store = memoryStore({ [STORAGE_KEYS.theme]: theme });
    const back = vi.fn();
    const retry = vi.fn();
    const reconnect = vi.fn();
    const visit: PushVisit = {
      tap: { kind: 'message', ref: 'n'.repeat(22) },
      phase: 'offline',
      attempt: 0,
      target: {
        device: 'studio',
        peerId: 'studio-peer',
        orgId: 'test',
        name: 'Studio',
        enrolled: true,
        kitPending: false,
        pinSource: 'add-link',
      },
      back,
      retry,
      close: vi.fn(),
      show: vi.fn(),
    };
    let dark: boolean | null = null;
    function Status({ visit }: { visit: PushVisit }) {
      dark = useTheme().dark;
      return (
        <NotificationStatus visit={visit} state={{ status: 'idle' }} name="Studio" onRetry={reconnect} />
      );
    }
    const node = (v: PushVisit) => (
      <ThemeProvider store={store}>
        <Status visit={v} />
      </ThemeProvider>
    );
    const screen = await renderOnPhone(node(visit), { locale });
    try {
      expect(dark).toBe(theme === 'dark');
      expect(screen.texts()).toContain('Studio');
      expect(screen.texts()).toContain(t('navigation.notificationOffline'));
      const again = t('copy.copy.phone.tryAgain');
      await screen
        .buttons()
        .find((b) => b.label === again)
        ?.press();
      expect(retry).toHaveBeenCalledOnce();
      expect(reconnect).toHaveBeenCalledOnce();
      await screen.rerender(node({ ...visit, phase: 'missing' }));
      expect(screen.texts()).toContain(t('navigation.notificationGone'));
      expect(screen.buttons().map((b) => b.label)).not.toContain(again);
      await screen
        .buttons()
        .find((b) => b.label === t('managed.back'))
        ?.press();
      expect(back).toHaveBeenCalledOnce();
    } finally {
      await screen.unmount();
    }
  });
});
