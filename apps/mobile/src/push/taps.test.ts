import { beforeEach, describe, expect, it, vi } from 'vitest';

const ios = vi.hoisted(() => ({
  os: 'ios' as 'ios' | 'android',
  lastResponse: null as unknown,
  warm: vi.fn((_callback: (r: unknown) => void) => ({ remove() {} })),
  getInitialURL: vi.fn(async (): Promise<string | null> => null),
  clearLast: vi.fn(async () => {}),
}));

vi.mock('react-native', () => ({
  Linking: { getInitialURL: ios.getInitialURL },
  Platform: {
    get OS() {
      return ios.os;
    },
  },
}));

vi.mock('expo-notifications', () => ({
  getLastNotificationResponseAsync: vi.fn(async () => ios.lastResponse),
  clearLastNotificationResponseAsync: ios.clearLast,
  addNotificationResponseReceivedListener: ios.warm,
}));

const { initialNotificationUrl, onNotificationTap } = await import('./taps');

describe('initialNotificationUrl', () => {
  beforeEach(() => {
    ios.os = 'ios';
    ios.lastResponse = null;
    ios.clearLast.mockClear();
  });

  it('clears the last notification response after consuming a Whombat launch tap on iOS', async () => {
    const ref = 'AbCdEfGhIjKlMnOpQrStUv';
    ios.lastResponse = {
      notification: {
        request: {
          content: { data: null },
          trigger: {
            type: 'push',
            payload: { aps: { alert: { title: 'Dusty', body: 'Done' } }, w: { kind: 'mention', ref } },
          },
        },
      },
    };
    const url = await initialNotificationUrl();
    expect(url).toContain(`ref=${ref}`);
    expect(ios.clearLast).toHaveBeenCalledTimes(1);
  });

  it('shares a cold launch response with the navigator without reapplying a tap or suppressing restoration', async () => {
    const { initialNavigationUrl, launchNotification, navigationStarted } = await import(
      '../navigation/launch'
    );
    const ref = 'n'.repeat(22);
    ios.lastResponse = { notification: { request: { content: { data: { w: { kind: 'message', ref } } } } } };
    expect(await Promise.all([launchNotification(), initialNavigationUrl()])).toEqual([
      `whombat://push?kind=message&ref=${ref}`,
      null,
    ]);
    expect(ios.clearLast).toHaveBeenCalledOnce();
    ios.getInitialURL.mockResolvedValue('whombat://approvals/2');
    expect(await initialNavigationUrl()).toBe('whombat://approvals/2');
    navigationStarted();
    expect(await initialNavigationUrl()).toBeNull();
    expect(await launchNotification()).toBeNull();
  });

  it('clears a warm tap so an app restart cannot open it again', () => {
    const onUrl = vi.fn();
    const off = onNotificationTap(onUrl);
    const ref = 'x'.repeat(22);
    ios.warm.mock.calls.at(-1)?.[0]({
      notification: { request: { content: { data: { w: { kind: 'approval', ref } } } } },
    });
    expect(onUrl).toHaveBeenCalledWith(`whombat://push?kind=approval&ref=${ref}`);
    expect(ios.clearLast).toHaveBeenCalledOnce();
    off();
  });

  it('does not clear when there is no Whombat launch notification or on Android', async () => {
    expect(await initialNotificationUrl()).toBeNull();
    expect(ios.clearLast).not.toHaveBeenCalled();

    ios.os = 'android';
    ios.lastResponse = {
      notification: {
        request: { content: { data: { body: { ref: 'ref_launch', kind: 'message' } } }, trigger: null },
      },
    };
    expect(await initialNotificationUrl()).toBeNull();
    expect(ios.clearLast).not.toHaveBeenCalled();
  });
});
