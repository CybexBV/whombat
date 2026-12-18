import type { AppStateStatus } from 'react-native';
import { describe, expect, it } from 'vitest';
import { type HomeWebOpener, openHomeWeb } from './questionHostWeb';

const PAGE = 'https://app.example.com/homebox/x/migrate';

/** A browser and an app state a test moves by hand. */
function phone(input: {
  platform: 'ios' | 'android';
  browser?: 'fails' | 'opened' | 'waits';
  system?: 'fails';
}) {
  const listeners = new Set<(state: AppStateStatus) => void>();
  const opened: string[] = [];
  let close: () => void = () => {};
  const opener: HomeWebOpener = {
    platform: input.platform,
    browser: (url) => {
      opened.push(`in-app ${url}`);
      if (input.browser === 'fails') return Promise.reject(new Error('no in-app browser'));
      if (input.browser === 'opened') return Promise.resolve({ type: 'opened' });
      return new Promise((resolve) => {
        close = () => resolve({ type: 'cancel' });
      });
    },
    system: (url) => {
      opened.push(`system ${url}`);
      return input.system === 'fails' ? Promise.reject(new Error('no browser')) : Promise.resolve(true);
    },
    watch: (listener) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
  };
  const app = (state: AppStateStatus) => {
    for (const l of [...listeners]) l(state);
  };
  return { opener, opened, app, close: () => close(), listeners };
}

/** Whether the promise settled by now. */
async function settled(p: Promise<unknown>) {
  let done = false;
  void p.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  await new Promise((r) => setTimeout(r, 0));
  return done;
}

describe('opening the website for a hand-off', () => {
  it('on iOS waits until the person closes the browser, not for a passkey’s moment away', async () => {
    const p = phone({ platform: 'ios' });
    const back = openHomeWeb(PAGE, p.opener);
    expect(p.opened).toEqual([`in-app ${PAGE}`]);
    expect(p.listeners.size).toBe(0);
    expect(await settled(back)).toBe(false);
    p.close();
    await expect(back).resolves.toBeUndefined();
  });

  it('on Android waits for the app to come back after the browser sent it to the background', async () => {
    const p = phone({ platform: 'android', browser: 'opened' });
    const back = openHomeWeb(PAGE, p.opener);
    p.app('inactive');
    p.app('active');
    expect(await settled(back)).toBe(false);
    p.app('background');
    expect(await settled(back)).toBe(false);
    p.app('active');
    await expect(back).resolves.toBeUndefined();
    expect(p.listeners.size).toBe(0);
  });

  it('reports a missing Android browser without sending the verified link back to Home', async () => {
    const p = phone({ platform: 'android', browser: 'fails' });
    const back = openHomeWeb(PAGE, p.opener);
    expect(await settled(back)).toBe(true);
    await expect(back).rejects.toThrow('no in-app browser');
    expect(p.opened).toEqual([`in-app ${PAGE}`]);
    expect(p.listeners.size).toBe(0);
  });

  it('on iOS opens the system browser where the in-app one can’t, and says so when none opens', async () => {
    const p = phone({ platform: 'ios', browser: 'fails' });
    const back = openHomeWeb(PAGE, p.opener);
    await new Promise((r) => setTimeout(r, 0));
    expect(p.opened).toEqual([`in-app ${PAGE}`, `system ${PAGE}`]);
    p.app('background');
    p.app('active');
    await expect(back).resolves.toBeUndefined();

    const none = phone({ platform: 'ios', browser: 'fails', system: 'fails' });
    await expect(openHomeWeb(PAGE, none.opener)).rejects.toThrow();
    expect(none.listeners.size).toBe(0);
  });
});
