import { HomeLiveMessage, homeAnswerOutput } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { createFakeHomeBox } from './fake';
import { createFakeDeviceSetup } from './fakeDeviceSetup';

/** Keeps the made-up Home box's 2.8 setup and voice answers to the contract, as the apps read them. */
describe('the made-up Home box’s device setup and voice answers', () => {
  const setUp = () => {
    const made = createFakeHomeBox({ world: 'paired' });
    const home = made.homeState;
    if (!home) throw new Error('no made-up home');
    const said: HomeLiveMessage[] = [];
    const waiting: { done: (m: HomeLiveMessage) => boolean }[] = [];
    /** Resolves once the messages said so far pass `test`. */
    const until = (test: (all: HomeLiveMessage[]) => boolean) =>
      new Promise<void>((resolve) => {
        if (test(said)) resolve();
        else
          waiting.push({
            done: () => {
              if (!test(said)) return false;
              resolve();
              return true;
            },
          });
      });
    const setup = createFakeDeviceSetup({
      home,
      now: () => new Date(),
      emit: (m) => {
        said.push(HomeLiveMessage.parse(m));
        for (const w of [...waiting]) if (w.done(m)) waiting.splice(waiting.indexOf(w), 1);
      },
      timing: { joinEveryMs: 5, matterStepMs: 1 },
    });
    const ask = async <N extends Parameters<typeof homeAnswerOutput>[0]>(call: N, input: object) => {
      const res = await setup.answer(call, input as Record<string, unknown>);
      if (!res) throw new Error(`no answer to ${call}`);
      if (!res.ok) return { error: res.error };
      return { output: homeAnswerOutput(call, res.output) };
    };
    return { home, said, setup, ask, until };
  };

  it('lets Zigbee devices join while the window is open, then nameable into a room', async () => {
    const { home, said, setup, ask, until } = setUp();
    const opened = await ask('zigbee.permitJoin', { seconds: 254 });
    expect(opened.output?.permitJoinUntil).not.toBeNull();
    await until((all) => all.filter((m) => m.kind === 'zigbee_joined').length === 3);
    const joined = said.filter((m) => m.kind === 'zigbee_joined');
    expect(joined.length).toBe(3);
    const first = joined[0];
    if (first?.kind !== 'zigbee_joined') throw new Error('none joined');
    const room = home.rooms[0]?.id as string;
    const named = await ask('devices.update', { device: first.device, name: 'Hall bulb', room });
    expect(named.output?.device).toMatchObject({ name: 'Hall bulb', room });
    const closed = await ask('zigbee.permitJoin', { seconds: 0 });
    expect(closed.output?.permitJoinUntil).toBeNull();
    setup.stop();
  });

  it('asks for the Hue button until it is pressed, then gives the lights', async () => {
    const { ask, setup } = setUp();
    const input = { address: '10.100.20.40' };
    expect((await ask('hue.pair', input)).output?.state).toBe('press_button');
    expect((await ask('hue.pair', input)).output?.state).toBe('press_button');
    const paired = await ask('hue.pair', input);
    expect(paired.output?.state).toBe('paired');
    setup.stop();
  });

  it('adds a Matter device step by step, and refuses a Bluetooth-only one', async () => {
    const { ask, said, setup } = setUp();
    const added = await ask('matter.commission', { code: '3497-011-2332' });
    expect(added.output?.device.maker).toBe('matter');
    expect(said.filter((m) => m.kind === 'matter_commissioning').map((m) => 'step' in m && m.step)).toEqual([
      'validating_code',
      'discovering',
      'connecting',
      'commissioning',
      'reading_device',
      'done',
    ]);
    const refused = await ask('matter.commission', { code: '11111111111' });
    expect(refused.error).toEqual({ code: 'matter', problem: 'ble_only' });
    setup.stop();
  });

  it('opens voice pairing only for the bridge that is on, and keeps a device’s own switch', async () => {
    const { ask, home, setup } = setUp();
    const on = await ask('voice.set', { on: true, openPairing: true });
    expect(on.output?.pairing?.qrPayload).toMatch(/^MT:/);
    const lamp = home.devices.find((d) => d.kind === 'light');
    if (!lamp) throw new Error('no light');
    const off = await ask('devices.update', { device: lamp.id, voice: false });
    expect(off.output?.device.voice).toBe(false);
    expect((await ask('voice', {})).output?.exposedDevices).toBeGreaterThan(0);
    setup.stop();
  });
});
