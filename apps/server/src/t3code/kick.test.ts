import { describe, expect, it } from 'vitest';
import { type CommandScope, currentCommandScope, runInCommandScope } from '../commit/scope';
import { currentDispatchScope, runInDispatchScope } from '../runtime/dispatch-scope';
import type { Services } from '../services';
import { kickPass, OnePass, takeKicks } from './kick';

/** Lets a pass that was asked for begin, end, and start the one after it. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

/** A pass that ends when the test says so. */
function passes() {
  const ends: (() => void)[] = [];
  let started = 0;
  const one = new OnePass(
    () =>
      new Promise<void>((resolve) => {
        started++;
        ends.push(resolve);
      }),
  );
  const endOne = async () => {
    ends.shift()?.();
    await settle();
  };
  return { one, endOne, started: () => started };
}

describe('a pass asked for at once', () => {
  it('starts a pass now when none runs', async () => {
    const p = passes();
    p.one.kick();
    expect(p.one.running).toBe(true);
    await settle();
    expect(p.started()).toBe(1);
    await p.endOne();
    expect(p.one.running).toBe(false);
  });

  it('runs one more right after the running pass, once however many kicks came', async () => {
    const p = passes();
    void p.one.run();
    p.one.kick();
    p.one.kick();
    p.one.kick();
    await settle();
    expect(p.started()).toBe(1);
    await p.endOne();
    expect(p.started()).toBe(2);
    await p.endOne();
    expect(p.started()).toBe(2);
    expect(p.one.running).toBe(false);
  });

  it('answers a tick during a pass with that pass, and adds none after it', async () => {
    const p = passes();
    const first = p.one.run();
    expect(p.one.run()).toBe(first);
    await settle();
    await p.endOne();
    expect(p.started()).toBe(1);
  });

  it('forgets a pass asked for once the watcher stops', async () => {
    const p = passes();
    void p.one.run();
    p.one.kick();
    p.one.forget();
    await settle();
    await p.endOne();
    expect(p.started()).toBe(1);
  });

  it('never runs two passes at once when a pass asks for another as it begins', async () => {
    let running = 0;
    let most = 0;
    let started = 0;
    const one: OnePass = new OnePass(async () => {
      started++;
      running++;
      most = Math.max(most, running);
      if (started === 1) one.kick();
      await Promise.resolve();
      running--;
    });
    await one.run();
    await settle();
    expect(most).toBe(1);
    expect(started).toBe(2);
  });

  it('reaches only the running watcher, and nothing once it let the kicks go', () => {
    const services = {} as Services;
    let kicked = 0;
    kickPass(services);
    const letGo = takeKicks(services, () => kicked++);
    kickPass(services);
    letGo();
    kickPass(services);
    expect(kicked).toBe(1);
  });

  it('runs the pass outside the turn or request that asked for it', async () => {
    const services = {} as Services;
    const seen: unknown[] = [];
    const letGo = takeKicks(services, () => seen.push(currentDispatchScope(), currentCommandScope()));
    const turn = { dispatchId: 'dsp_1', agentId: 'agt_1', onBehalfOfAccountId: null };
    const command: CommandScope = {
      active: true,
      accepted: false,
      beforeCommit: async () => {},
      afterCommit: () => {},
    };
    await runInDispatchScope(turn, () => runInCommandScope(command, async () => kickPass(services)));
    letGo();
    expect(seen).toEqual([null, null]);
  });
});
