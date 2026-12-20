import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '../test/deferred';

const phone = vi.hoisted(() => ({
  os: 'ios' as 'ios' | 'android',
  getLast: vi.fn(async (): Promise<unknown> => null),
  warm: vi.fn((_callback: (r: unknown) => void) => ({ remove() {} })),
  getInitialURL: vi.fn(async (): Promise<string | null> => null),
  clearLast: vi.fn(async () => {}),
}));

vi.mock('react-native', () => ({
  Linking: { getInitialURL: phone.getInitialURL },
  Platform: {
    get OS() {
      return phone.os;
    },
  },
}));

vi.mock('expo-notifications', () => ({
  getLastNotificationResponseAsync: phone.getLast,
  clearLastNotificationResponseAsync: phone.clearLast,
  addNotificationResponseReceivedListener: phone.warm,
}));

const { initialNotificationUrl, onNotificationTap } = await import('./taps');

const w = { kind: 'message', ref: 'n'.repeat(22), from: 's'.repeat(22) };
const response = { notification: { request: { content: { data: { w } } } } };

describe('initialNotificationUrl', () => {
  beforeEach(() => {
    vi.resetModules();
    phone.os = 'ios';
    phone.getLast.mockReset();
    phone.getInitialURL.mockReset();
    phone.clearLast.mockClear();
  });

  it('clears the last notification response after consuming a Whombat launch tap on iOS', async () => {
    const ref = 'AbCdEfGhIjKlMnOpQrStUv';
    phone.getLast.mockResolvedValue({
      notification: {
        request: {
          content: { data: null },
          trigger: {
            type: 'push',
            payload: { aps: { alert: { title: 'Dusty', body: 'Done' } }, w: { kind: 'mention', ref } },
          },
        },
      },
    });
    const url = await initialNotificationUrl();
    expect(url).toContain(`ref=${ref}`);
    expect(phone.clearLast).toHaveBeenCalledTimes(1);
  });

  it('starts on Chat, then returns to the saved tab when switching without reading the launch again', async () => {
    const { initialNavigation, navigationStarted } = await import('../navigation/launch');
    expect(await initialNavigation()).toEqual({ url: null, restoreTab: false });
    navigationStarted();
    expect(await initialNavigation()).toEqual({ url: null, restoreTab: true });
    expect(phone.getInitialURL).toHaveBeenCalledOnce();
    expect(phone.getLast).toHaveBeenCalledOnce();
  });

  it.each(['iOS response', 'Android URL', 'Android tray extras'])(
    'shares the %s once and keeps the saved tab beneath the tap',
    async (source) => {
      const { initialNavigation, initialNavigationUrl, launchUrl, navigationStarted } = await import(
        '../navigation/launch'
      );
      const push = `whombat://push?kind=message&ref=${w.ref}&from=${w.from}`;
      const tray = vi.fn(() => (source === 'Android tray extras' ? push : null));
      if (source !== 'iOS response') phone.os = 'android';
      if (source === 'Android URL') phone.getInitialURL.mockResolvedValue(push);
      phone.getLast.mockResolvedValue(response);
      expect(await Promise.all([launchUrl(tray), initialNavigation(), initialNavigationUrl()])).toEqual([
        push,
        { url: null, restoreTab: true },
        null,
      ]);
      navigationStarted();
      expect(await initialNavigationUrl()).toBeNull();
      expect(await launchUrl(tray)).toBeNull();
      expect(tray).toHaveBeenCalledOnce();
      expect(phone.getInitialURL).toHaveBeenCalledOnce();
      expect(phone.getLast).toHaveBeenCalledTimes(phone.os === 'ios' ? 1 : 0);
      expect(phone.clearLast).toHaveBeenCalledTimes(phone.os === 'ios' ? 1 : 0);
    },
  );

  it('gives an explicit link priority over an old response and consumes both', async () => {
    const { initialNavigation, initialNavigationUrl, launchUrl, navigationStarted } = await import(
      '../navigation/launch'
    );
    const link = 'whombat://approvals/2';
    phone.getInitialURL.mockResolvedValue(link);
    phone.getLast.mockResolvedValue(response);
    expect(await launchUrl()).toBe(link);
    expect(await initialNavigation()).toEqual({ url: link, restoreTab: false });
    expect(await initialNavigationUrl()).toBe(link);
    navigationStarted();
    expect(await initialNavigationUrl()).toBeNull();
    expect(phone.getInitialURL).toHaveBeenCalledOnce();
    expect(phone.clearLast).toHaveBeenCalledOnce();
  });

  it('ignores a malformed push URL on an ordinary start', async () => {
    const { initialNavigation } = await import('../navigation/launch');
    phone.getInitialURL.mockResolvedValue(`whombat://push?kind=message&ref=${w.ref}&from=short`);
    expect(await initialNavigation()).toEqual({ url: null, restoreTab: false });
  });

  it('drops a launch response that arrives after navigation started', async () => {
    const { launchUrl, navigationStarted } = await import('../navigation/launch');
    const pending = deferred<unknown>();
    phone.getLast.mockReturnValue(pending.promise);
    const url = launchUrl();
    navigationStarted();
    pending.resolve(response);
    expect(await url).toBeNull();
    expect(phone.clearLast).toHaveBeenCalledOnce();
  });

  it('clears a warm tap so an app restart cannot open it again', () => {
    const onUrl = vi.fn();
    const off = onNotificationTap(onUrl);
    const ref = 'x'.repeat(22);
    phone.warm.mock.calls.at(-1)?.[0]({
      notification: { request: { content: { data: { w: { kind: 'approval', ref } } } } },
    });
    expect(onUrl).toHaveBeenCalledWith(`whombat://push?kind=approval&ref=${ref}`);
    expect(phone.clearLast).toHaveBeenCalledOnce();
    off();
  });

  it('does not clear when there is no Whombat launch notification or on Android', async () => {
    expect(await initialNotificationUrl()).toBeNull();
    expect(phone.clearLast).not.toHaveBeenCalled();

    phone.os = 'android';
    phone.getLast.mockResolvedValue({
      notification: {
        request: { content: { data: { body: { ref: 'ref_launch', kind: 'message' } } }, trigger: null },
      },
    });
    expect(await initialNotificationUrl()).toBeNull();
    expect(phone.clearLast).not.toHaveBeenCalled();
  });
});
