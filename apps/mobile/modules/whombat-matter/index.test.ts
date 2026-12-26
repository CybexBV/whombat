import { beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (window: Record<string, unknown>) => void;
const phone = vi.hoisted(() => ({
  matter: null as Record<string, unknown> | null,
  services: [] as unknown[],
}));
vi.mock('expo', () => ({ requireOptionalNativeModule: () => phone.matter }));
vi.mock('../whombat-lan', () => ({ browseServices: async () => phone.services }));
vi.mock('react-native', () => ({
  AppRegistry: { registerHeadlessTask: vi.fn() },
  Platform: { OS: 'android' },
}));

import { phoneMatterStatus, setUpWithPhone } from './index';

const LOOK = { times: 2, forMs: 0 };

/** The native side: `run` is what the system does with its screens open, `answers` what it was told. */
function system(
  run: (offer: (window: object) => void, answered: () => Promise<boolean>) => Promise<unknown>,
) {
  let listener: Listener = () => {};
  const answers: boolean[] = [];
  let told: ((added: boolean) => void) | null = null;
  phone.matter = {
    status: async () => 'ready',
    addListener: (_: string, l: Listener) => {
      listener = l;
      return { remove: () => (listener = () => {}) };
    },
    start: (attempt: string) =>
      run(
        (window) => listener({ attempt, ...window }),
        () => new Promise((resolve) => (told = resolve)),
      ),
    answer: async (_: string, added: boolean) => {
      answers.push(added);
      told?.(added);
    },
    cancel: async () => {},
  };
  return answers;
}

describe('setting a device up with the phone', () => {
  beforeEach(() => {
    phone.matter = null;
    phone.services = [];
  });

  it('is unavailable without the native module', async () => {
    expect(await phoneMatterStatus()).toBe('unavailable');
    expect(await setUpWithPhone({ home: 'Home', add: async () => true })).toEqual({ end: 'unavailable' });
  });

  it('gives the iPhone’s code to the Home box and tells the system it is in', async () => {
    const answers = system(async (offer, answered) => {
      const answer = answered();
      offer({ code: 'MT:Y.K9042C00KA0648G00' });
      return { done: await answer, status: null, name: ' Lamp ' };
    });
    const add = vi.fn(async () => true);
    expect(await setUpWithPhone({ home: 'Home', add })).toEqual({ end: 'added', name: 'Lamp' });
    expect(add).toHaveBeenCalledExactlyOnceWith('MT:Y.K9042C00KA0648G00');
    expect(answers).toEqual([true]);
  });

  const window = { passcode: 34567890, address: 'fd00::1', port: 5540, vendorId: 4874, productId: 77 };

  it('makes Android’s code from what the device says on the network', async () => {
    phone.services = [{ addresses: ['fd00::1'], port: 5540, txt: { D: '2976', CM: '2', VP: '4874+77' } }];
    system(async (offer, answered) => {
      const answer = answered();
      offer(window);
      return { done: await answer, status: null, name: null };
    });
    const add = vi.fn(async () => true);
    expect(await setUpWithPhone({ home: 'Home', add, look: LOOK })).toEqual({ end: 'added', name: null });
    expect(add).toHaveBeenCalledExactlyOnceWith('MT:U1ZA3EQM00CMVH7SR00');
  });

  it('refuses the device when it can’t be found on the network, without asking the Home box', async () => {
    const answers = system(async (offer, answered) => {
      const answer = answered();
      offer(window);
      return { done: await answer, status: 8, name: null };
    });
    const add = vi.fn(async () => true);
    expect(await setUpWithPhone({ home: 'Home', add, look: LOOK })).toEqual({ end: 'not_shared' });
    expect(add).not.toHaveBeenCalled();
    expect(answers).toEqual([false]);
  });

  it('says refused when the Home box can’t add it, and takes a second try the system makes', async () => {
    const run = (tries: number) =>
      system(async (offer, answered) => {
        for (let n = 0; n < tries; n++) {
          const answer = answered();
          offer({ code: `code-${n}` });
          await answer;
        }
        return { done: true, status: null, name: null };
      });
    run(1);
    expect(await setUpWithPhone({ home: 'Home', add: () => Promise.reject(new Error('no')) })).toEqual({
      end: 'refused',
    });
    const answers = run(2);
    const add = vi.fn(async (code: string) => code === 'code-1');
    expect(await setUpWithPhone({ home: 'Home', add })).toEqual({ end: 'added', name: null });
    expect(answers).toEqual([false, true]);
  });

  it('waits for the Home box when the person closes the system’s screens early', async () => {
    let finish: (added: boolean) => void = () => {};
    system(async (offer) => {
      offer({ code: 'code' });
      return { done: false, status: 16, name: null };
    });
    const result = setUpWithPhone({ home: 'Home', add: () => new Promise((resolve) => (finish = resolve)) });
    await new Promise((resolve) => setTimeout(resolve));
    finish(true);
    expect(await result).toEqual({ end: 'added', name: null });
  });

  it('says why it stopped before there was a code', async () => {
    const add = vi.fn(async () => true);
    system(async () => ({ done: false, status: 49224, name: null }));
    expect(await setUpWithPhone({ home: 'Home', add })).toEqual({ end: 'stopped', why: 'thread' });
    // The iPhone's sheet closed as if done, with no device passed on.
    system(async () => ({ done: true, status: null, name: null }));
    expect(await setUpWithPhone({ home: 'Home', add })).toEqual({ end: 'stopped', why: 'cancelled' });
    system(async () => Promise.reject(Object.assign(new Error('busy'), { code: 'busy' })));
    expect(await setUpWithPhone({ home: 'Home', add })).toEqual({ end: 'unavailable' });
    expect(add).not.toHaveBeenCalled();
  });
});
