import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generated, TARGET } from '../../../../scripts/victron/registers';
import { VICTRON_KINDS } from './devices';
import {
  probeRegister,
  rawOf,
  registersFor,
  SPAN_MAX,
  scaledValue,
  serviceRegisters,
  spansOf,
  VICTRON_SERVICES,
  VictronValueError,
  wordsFor,
} from './map';
import { VICTRON_REGISTER_ROWS } from './registers.gen';

const reg = (service: string, path: string) => {
  const r = registersFor(service, path)[0];
  if (!r) throw new Error(`${service} ${path}`);
  return r;
};

describe('the register list', () => {
  it('is generated from the pinned CSV', () => {
    expect(readFileSync(TARGET, 'utf8')).toBe(generated());
  });

  it('gives every address to one kind only', () => {
    const owner = new Map<number, string>();
    for (const [service, , address, , size] of VICTRON_REGISTER_ROWS)
      for (let a = address; a < address + size; a++) {
        expect(owner.get(a) ?? service, `address ${a}`).toBe(service);
        owner.set(a, service);
      }
  });

  it('knows every kind the list has, and lists no kind it lacks', () => {
    const known = VICTRON_KINDS.map((k) => k.service);
    expect(VICTRON_SERVICES.filter((s) => !known.includes(s))).toEqual([]);
    expect(known.filter((s) => !VICTRON_SERVICES.includes(s))).toEqual([]);
    for (const k of VICTRON_KINDS)
      for (const path of k.keys)
        expect(registersFor(k.service, path).length, `${k.service} ${path}`).toBeGreaterThan(0);
  });

  it('reads units and coded values', () => {
    expect(reg('vebus', '/Ac/ActiveIn/CurrentLimit')).toMatchObject({
      address: 22,
      scale: 10,
      unit: 'A',
      writable: true,
    });
    expect(reg('vebus', '/Mode').choices).toContainEqual({ value: 4, label: 'Off' });
    expect(reg('system', '/Serial')).toMatchObject({ type: 'string', size: 6 });
    expect(probeRegister('system')?.address).toBe(800);
  });

  it('puts the widest register of a value first', () => {
    expect(registersFor('settings', '/Settings/CGwacs/MaxFeedInPower').map((r) => r.type)).toEqual([
      'int32',
      'int16',
    ]);
    expect(registersFor('system', '/Ac/Grid/L1/Power').map((r) => r.address)).toEqual([908, 820]);
  });
});

describe('values', () => {
  it('reads signed, scaled, wide and text registers', () => {
    expect(
      scaledValue(
        reg('system', '/Dc/Battery/Current'),
        rawOf(reg('system', '/Dc/Battery/Current'), [0xfff6]),
      ),
    ).toBe(-1);
    expect(scaledValue(reg('vebus', '/Ac/ActiveIn/CurrentLimit'), 165)).toBe(16.5);
    expect(rawOf(registersFor('system', '/Ac/Grid/L1/Power')[0] as never, [0xffff, 0xfc18])).toBe(-1000);
    // Consumed amp hours are stored negative: a scale of −10.
    expect(scaledValue(reg('system', '/Dc/Battery/ConsumedAmphours'), 125)).toBe(-12.5);
    expect(rawOf(reg('system', '/Serial'), [0x6330, 0x3631, 0x3961, 0x6231, 0x6432, 0x6533])).toBe(
      'c0619ab1d2e3',
    );
    expect(rawOf(reg('system', '/Serial'), [0x6162, 0, 0, 0, 0, 0])).toBe('ab');
  });

  it('writes values the scale can say exactly and refuses the rest', () => {
    expect(wordsFor(reg('vebus', '/Ac/ActiveIn/CurrentLimit'), 16.5)).toEqual([165]);
    expect(() => wordsFor(reg('vebus', '/Ac/ActiveIn/CurrentLimit'), 16.55)).toThrow(VictronValueError);
    // A tiny limit never rounds onto 0 A, which a VE.Bus inverter/charger takes as passthrough.
    expect(() => wordsFor(reg('vebus', '/Ac/ActiveIn/CurrentLimit'), 0.00000005)).toThrow(VictronValueError);
    expect(wordsFor(reg('vebus', '/Ac/ActiveIn/CurrentLimit'), 0.3)).toEqual([3]);
    expect(wordsFor(reg('settings', '/Settings/CGwacs/AcPowerSetPoint'), -500)).toEqual([0x10000 - 500]);
    expect(wordsFor(registersFor('settings', '/Settings/CGwacs/MaxFeedInPower')[0] as never, -1)).toEqual([
      0xffff, 0xffff,
    ]);
    expect(wordsFor(registersFor('settings', '/Settings/CGwacs/MaxFeedInPower')[0] as never, 70000)).toEqual([
      1, 4464,
    ]);
    expect(() => wordsFor(reg('vebus', '/Mode'), 70000)).toThrow(VictronValueError);
    expect(() => wordsFor(reg('vebus', '/CustomName'), 1)).toThrow(VictronValueError);
  });
});

describe('spans', () => {
  it('reads runs of one kind in one request, across reserved fillers but never a gap', () => {
    const spans = spansOf('system', null);
    for (const span of spans) {
      expect(span.reduce((n, r) => n + r.size, 0)).toBeLessThanOrEqual(SPAN_MAX);
      for (let i = 1; i < span.length; i++)
        expect(span[i]?.address).toBe((span[i - 1]?.address ?? 0) + (span[i - 1]?.size ?? 0));
      expect(span[0]?.type).not.toBe('reserved');
      expect(span[span.length - 1]?.type).not.toBe('reserved');
    }
    const all = spans.flat().filter((r) => r.type !== 'reserved').length;
    expect(all).toBe(serviceRegisters('system').filter((r) => r.type !== 'reserved').length);
  });

  it('reads only what is wanted', () => {
    const want = new Set([reg('vebus', '/Mode'), reg('vebus', '/State')]);
    expect(spansOf('vebus', want).map((s) => s.map((r) => r.address))).toEqual([[31], [33]]);
  });
});

describe('Victron’s slips in its list', () => {
  it('gives a path listed twice its first register’s unit', () => {
    expect(registersFor('evcharger', '/Session/Energy').map((r) => r.unit)).toEqual(['kWh', 'kWh']);
  });
});
