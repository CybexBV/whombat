import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decodeVictronBatteryLifeMode,
  decodeVictronBatteryState,
  decodeVictronEvcsStatus,
  decodeVictronGxBatteryBlock,
  decodeVictronGxEssModeBlock,
  decodeVictronGxEssPowerBlock,
  decodeVictronGxPowerBlock,
  decodeVictronHub4Mode,
  decodeVictronInverterMode,
  decodeVictronVebusState,
  VICTRON_GX_REGISTERS,
  VICTRON_SERVICE_MODES,
} from '@whombat/core/devices/victron';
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

describe('shared @whombat/core/devices/victron cross-check against registers.gen.ts', () => {
  it('stays a single dependency-free file with no imports or Node-only APIs', () => {
    const sharedPath = resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../../../../packages/core/src/devices/victron.ts',
    );
    const src = readFileSync(sharedPath, 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/^\s*import\s/m);
    expect(code).not.toMatch(/\brequire\s*\(/);
    expect(code).not.toMatch(/\bBuffer\b/);
    expect(code).not.toMatch(/\bprocess\b/);
    expect(code).not.toMatch(/node:/);
  });

  it('matches every common GX register address, type, size, scale, and unit in the generated table', () => {
    for (const [key, spec] of Object.entries(VICTRON_GX_REGISTERS)) {
      const match = serviceRegisters(spec.service).find(
        (r) => r.address === spec.address && r.path === spec.path,
      );
      expect(match, `${key} (${spec.service} ${spec.path} @ ${spec.address})`).toBeDefined();
      expect(match, key).toMatchObject({
        service: spec.service,
        path: spec.path,
        address: spec.address,
        type: spec.type,
        size: spec.size,
        scale: spec.scale,
        unit: spec.unit,
      });
    }
  });

  it('covers every non-reserved enum code in the generated table for shared GX states and modes', () => {
    for (const choice of reg('vebus', '/Mode').choices ?? []) {
      expect(decodeVictronInverterMode(choice.value), `vebus /Mode ${choice.value}`).not.toBeNull();
    }
    for (const choice of reg('vebus', '/State').choices ?? []) {
      expect(decodeVictronVebusState(choice.value), `vebus /State ${choice.value}`).not.toBeNull();
    }
    for (const choice of reg('system', '/Dc/Battery/State').choices ?? []) {
      expect(decodeVictronBatteryState(choice.value), `battery /State ${choice.value}`).not.toBeNull();
    }
    for (const choice of reg('settings', '/Settings/CGwacs/Hub4Mode').choices ?? []) {
      expect(decodeVictronHub4Mode(choice.value), `Hub4Mode ${choice.value}`).not.toBeNull();
    }
    for (const choice of reg('settings', '/Settings/CGwacs/BatteryLife/State').choices ?? []) {
      if (choice.value === 0) expect(decodeVictronBatteryLifeMode(0)).toBeNull();
      else expect(decodeVictronBatteryLifeMode(choice.value), `BL state ${choice.value}`).not.toBeNull();
    }
    for (const choice of reg('evcharger', '/Status').choices ?? []) {
      if (choice.label === 'Reserved') expect(decodeVictronEvcsStatus(choice.value)).toBeNull();
      else expect(decodeVictronEvcsStatus(choice.value), `evcharger /Status ${choice.value}`).not.toBeNull();
    }
    for (const [service, modes] of Object.entries(VICTRON_SERVICE_MODES)) {
      const modeReg = registersFor(service, '/Mode')[0];
      expect(modeReg, `${service} /Mode`).toBeDefined();
      const validValues = new Set((modeReg?.choices ?? []).map((c) => c.value));
      // Phoenix inverters share the `inverter` service whose CSV lists Inverter RS choices, so skip CSV choices there.
      if (service === 'inverter' || validValues.size === 0) continue;
      for (const [word, code] of Object.entries(modes)) {
        expect(validValues.has(code), `${service} /Mode ${word}=${code}`).toBe(true);
      }
    }
  });

  it('decodes GX wire blocks identically to individual generated register entries', () => {
    const decodeAt = (service: string, address: number, words: readonly number[]) => {
      const r = serviceRegisters(service).find((x) => x.address === address);
      if (!r) throw new Error(`Missing ${service}@${address}`);
      return scaledValue(r, rawOf(r, words));
    };

    const powerWords = [1100, 0, 0, 600, 500, 0, 0, 0, 0, 750, 250, 100, 0xfe70, 50, 0xffec];
    const power = decodeVictronGxPowerBlock(powerWords);
    expect(power).not.toBeNull();
    expect(power?.pvOnOutputW).toEqual([
      decodeAt('system', 808, [powerWords[0] as number]),
      decodeAt('system', 809, [powerWords[1] as number]),
      decodeAt('system', 810, [powerWords[2] as number]),
    ]);
    expect(power?.gridW).toEqual([
      decodeAt('system', 820, [powerWords[12] as number]),
      decodeAt('system', 821, [powerWords[13] as number]),
      decodeAt('system', 822, [powerWords[14] as number]),
    ]);

    const batteryWords = [531, 0xff38, 0xfbd4, 78, 2];
    const battery = decodeVictronGxBatteryBlock(batteryWords);
    expect(battery).toMatchObject({
      voltageV: decodeAt('system', 840, [batteryWords[0] as number]),
      currentA: decodeAt('system', 841, [batteryWords[1] as number]),
      powerW: decodeAt('system', 842, [batteryWords[2] as number]),
      socPct: decodeAt('system', 843, [batteryWords[3] as number]),
      stateCode: decodeAt('system', 844, [batteryWords[4] as number]),
    });

    const essPowerWords = [0xff06, 100, 100, 0xffff, 300, 50, 45];
    const essPower = decodeVictronGxEssPowerBlock(essPowerWords);
    expect(essPower).toMatchObject({
      gridSetpointW: decodeAt('settings', 2700, [essPowerWords[0] as number]),
      maxDischargeCoarseW: decodeAt('settings', 2704, [essPowerWords[4] as number]),
      maxChargeCurrentA: decodeAt('settings', 2705, [essPowerWords[5] as number]),
      maxFeedInCoarseW: decodeAt('settings', 2706, [essPowerWords[6] as number]),
    });

    const essModeWords = [250, 2];
    const essMode = decodeVictronGxEssModeBlock(essModeWords);
    expect(essMode).toMatchObject({
      minSocPct: decodeAt('settings', 2901, [essModeWords[0] as number]),
      hub4ModeCode: decodeAt('settings', 2902, [essModeWords[1] as number]),
    });
  });
});
