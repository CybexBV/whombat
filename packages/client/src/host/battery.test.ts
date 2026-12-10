import { BATTERY_CARE_MINOR, type HostPower, SESSION_PROTOCOL } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { BATTERY_SETTLE_MS, type BatteryApi, batteryView, createBatteryModel } from './battery';

const now = { major: SESSION_PROTOCOL.major, minor: BATTERY_CARE_MINOR };
const before = { major: SESSION_PROTOCOL.major, minor: BATTERY_CARE_MINOR - 1 };

const plugged = (p: Partial<HostPower> = {}): HostPower => ({
  source: 'ac',
  percent: 80,
  charging: false,
  minutesLeft: null,
  chargeLimit: 80,
  since: null,
  chargeControl: { takes: 'level', choice: 80 },
  ...p,
});

describe('BATTERY (battery-care.md)', () => {
  it('shows only where the box keeps a choice and the runtime takes one', () => {
    expect(batteryView(null, now)).toBeNull();
    expect(batteryView(plugged({ chargeControl: undefined }), now)).toBeNull();
    expect(batteryView(plugged(), before)).toBeNull();
    expect(batteryView(plugged(), null)).toBeNull();
  });

  it('offers 60, 80 and 100, and a level the assistant set besides', () => {
    const v = batteryView(plugged(), now);
    expect(v?.mode).toBe('level');
    expect(v?.levels.map((l) => l.value)).toEqual([60, 80, 100]);
    expect(v?.choice).toBe(80);
    expect(v?.note).toBeNull();
    const seventy = batteryView(
      plugged({ chargeLimit: 70, chargeControl: { takes: 'level', choice: 70 } }),
      now,
    );
    expect(seventy?.levels.map((l) => l.value)).toEqual([60, 70, 80, 100]);
    expect(seventy?.hint).toContain('70');
  });

  it('says when the battery is above the level now, and when the machine stops at another', () => {
    // Home: charged to 99 % before; the firmware holds it there while plugged in.
    const above = batteryView(plugged({ percent: 99 }), now);
    expect(above?.note).toContain('99');
    expect(above?.note).toContain('80');
    expect(batteryView(plugged({ percent: 82 }), now)?.note).toBeNull();
    expect(batteryView(plugged({ percent: 99, charging: true }), now)?.note).toBeNull();
    expect(batteryView(plugged({ percent: 99, source: 'battery' }), now)?.note).toBeNull();
    // LG takes 80 or 100 only: 60 picked, 80 held.
    const lg = plugged({ percent: 78, chargeControl: { takes: 'level', choice: 60 } });
    expect(batteryView(lg, now)?.note).toContain('80');
    // Not compared while the change isn't measured yet.
    expect(batteryView({ ...lg, percent: 58 }, now, undefined, true)?.note).toBeNull();
    // Just picked 60 at 99 %: the note names the new level before the machine is measured again.
    expect(batteryView({ ...lg, percent: 99 }, now, undefined, true)?.note).toContain('60');
    // The machine holds no limit right now (it forgot or refused): it charges to full until the box gives it again.
    const forgot = batteryView(plugged({ percent: 99, chargeLimit: null }), now);
    expect(forgot?.note).not.toBeNull();
    expect(forgot?.note).not.toContain('99');
    expect(batteryView(plugged({ chargeLimit: null }), now, undefined, true)?.note).toBeNull();
    // No limit picked, but the machine still holds 80 (it refused): it says so, not that it charges only to 80.
    const stuck = batteryView(plugged({ percent: 99, chargeControl: { takes: 'level', choice: 100 } }), now);
    expect(stuck?.note).toContain('80');
    expect(stuck?.note).not.toContain('99');
    // No limit: nothing above it.
    expect(
      batteryView(
        plugged({ percent: 100, chargeLimit: null, chargeControl: { takes: 'level', choice: 100 } }),
        now,
      )?.note,
    ).toBeNull();
  });

  it('is a switch where the machine has only its own care, and a line where it has none', () => {
    const own = batteryView(plugged({ chargeLimit: null, chargeControl: { takes: 'own', choice: 80 } }), now);
    expect(own).toMatchObject({ mode: 'own', on: true, levels: [] });
    const off = batteryView(
      plugged({ chargeLimit: null, chargeControl: { takes: 'own', choice: 100 } }),
      now,
    );
    expect(off?.on).toBe(false);
    const none = batteryView(
      plugged({ chargeLimit: null, chargeControl: { takes: 'none', choice: 80 } }),
      now,
    );
    expect(none).toMatchObject({ mode: 'none', levels: [], note: null });
  });

  it('speaks Dutch', () => {
    expect(batteryView(plugged(), now, 'nl')?.title).not.toBe(batteryView(plugged(), now)?.title);
  });
});

describe('the battery model', () => {
  const api = (power: HostPower, set: BatteryApi['set'] = async (n) => n) => ({
    power: vi.fn(async () => power),
    set: vi.fn(set),
  });
  const manual = () => {
    const pending: { fn: () => void; ms: number }[] = [];
    return {
      pending,
      timers: {
        setTimeout: (fn: () => void, ms: number) => pending.push({ fn, ms }),
        clearTimeout: () => {},
      },
    };
  };

  it('keeps a level, shows it at once and reads the battery again once it is measured', async () => {
    const a = api(plugged());
    const t = manual();
    const m = createBatteryModel(a, t.timers);
    await m.refresh();
    expect(m.getState().power?.chargeControl?.choice).toBe(80);
    expect(await m.choose(60)).toBe(true);
    expect(a.set).toHaveBeenCalledWith(60);
    expect(m.getState()).toMatchObject({ saving: null, settling: true });
    expect(m.getState().power?.chargeControl?.choice).toBe(60);
    expect(t.pending.map((p) => p.ms)).toEqual([BATTERY_SETTLE_MS]);
    t.pending[0]?.fn();
    // Still settling until the new reading lands, so the old one is never compared with the new choice.
    expect(m.getState().settling).toBe(true);
    await vi.waitFor(() => expect(m.getState().settling).toBe(false));
    expect(a.power).toHaveBeenCalledTimes(2);
  });

  it('doesn’t put the old choice back when a reading asked for before the change lands after it', async () => {
    let answer: (p: HostPower) => void = () => {};
    const a = api(plugged());
    const m = createBatteryModel(a, manual().timers);
    await m.refresh();
    a.power.mockImplementationOnce(() => new Promise<HostPower>((resolve) => (answer = resolve)));
    const late = m.refresh();
    expect(await m.choose(60)).toBe(true);
    answer(plugged());
    await late;
    expect(m.getState().power?.chargeControl?.choice).toBe(60);
  });

  it('keeps settling for a second change while the first one’s reading is on its way', async () => {
    let answer: (p: HostPower) => void = () => {};
    const a = api(plugged());
    const t = manual();
    const m = createBatteryModel(a, t.timers);
    await m.refresh();
    expect(await m.choose(60)).toBe(true);
    a.power.mockImplementationOnce(() => new Promise<HostPower>((resolve) => (answer = resolve)));
    t.pending[0]?.fn();
    expect(await m.choose(100)).toBe(true);
    answer(plugged());
    await vi.waitFor(() => expect(a.power).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(m.getState().settling).toBe(true);
    expect(m.getState().power?.chargeControl?.choice).toBe(100);
  });

  it('asks again when the reading after a change fails, and settles only once one lands', async () => {
    const a = api(plugged());
    const t = manual();
    const m = createBatteryModel(a, t.timers);
    await m.refresh();
    expect(await m.choose(60)).toBe(true);
    a.power.mockRejectedValueOnce(new Error('offline'));
    t.pending[0]?.fn();
    await vi.waitFor(() => expect(t.pending).toHaveLength(2));
    expect(m.getState().settling).toBe(true);
    t.pending[1]?.fn();
    await vi.waitFor(() => expect(m.getState().settling).toBe(false));
  });

  it('asks for nothing more once the section is gone before the box answered', async () => {
    let answer: (n: number) => void = () => {};
    const a = api(plugged(), () => new Promise<number>((resolve) => (answer = resolve)));
    const t = manual();
    const m = createBatteryModel(a, t.timers);
    await m.refresh();
    const chosen = m.choose(60);
    m.dispose();
    answer(60);
    await chosen;
    expect(t.pending).toHaveLength(0);
  });

  it('goes back to the choice it had when the box refuses', async () => {
    const a = api(plugged(), async () => {
      throw new Error('conflict');
    });
    const m = createBatteryModel(a, manual().timers);
    await m.refresh();
    expect(await m.choose(60)).toBe(false);
    expect(m.getState()).toMatchObject({ saving: null, settling: false });
    expect(m.getState().power?.chargeControl?.choice).toBe(80);
  });

  it('changes nothing before the battery is read', async () => {
    const a = api(plugged());
    const m = createBatteryModel(a, manual().timers);
    expect(await m.choose(60)).toBe(false);
    expect(a.set).not.toHaveBeenCalled();
  });
});
