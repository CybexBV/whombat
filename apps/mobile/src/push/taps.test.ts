import { beforeEach, describe, expect, it, vi } from 'vitest';

const ios = vi.hoisted(() => ({
  os: 'ios' as 'ios' | 'android',
  lastResponse: null as unknown,
  clearLast: vi.fn(async () => {}),
}));

vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return ios.os;
    },
  },
}));

vi.mock('expo-notifications', () => ({
  getLastNotificationResponseAsync: vi.fn(async () => ios.lastResponse),
  clearLastNotificationResponseAsync: ios.clearLast,
  addNotificationResponseReceivedListener: vi.fn(() => ({ remove() {} })),
}));

const { initialNotificationUrl } = await import('./taps');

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
