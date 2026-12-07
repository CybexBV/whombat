import { describe, expect, it } from 'vitest';
import { BOX_ASK_EXAMPLES, HA_SUMMARY_EXAMPLE, LINK_EXAMPLES, RECOVERY_CODE } from '../src/examples.js';
import {
  BOX_ASKS,
  HA_STATE_ATTRIBUTES,
  HA_SUMMARY_MAX_BYTES,
  HOME_ERROR_CODES,
  HomeAssistantSummary,
  HomeError,
  homeJsonBytes,
  ImportPreviewInput,
  LinkFrame,
  READ_EVERY_FLOOR,
  RecoveryCode,
  SourceSettings,
} from '../src/index.js';

describe('setting a Home box up from Whombat', () => {
  it('sums Home Assistant up the same way whatever Whombat read', () => {
    const summary = HomeAssistantSummary.parse(HA_SUMMARY_EXAMPLE);
    for (const from of ['home_assistant', 'github', 'upload'] as const) {
      expect(HomeAssistantSummary.safeParse({ ...summary, from }).success).toBe(true);
    }
    expect(homeJsonBytes(summary)).toBeLessThan(HA_SUMMARY_MAX_BYTES);
  });

  it('carries no token in the summary', () => {
    const keys = Object.keys(HomeAssistantSummary.shape);
    expect(keys.some((k) => /token|secret|password|url/i.test(k))).toBe(false);
  });

  it('brings in from Home Assistant when no source is named', () => {
    expect(ImportPreviewInput.parse({})).toEqual({ from: { kind: 'home_assistant' } });
  });

  it('attaches the summary to the Bring in ask as chunks', () => {
    const ask = LINK_EXAMPLES.find((f) => f.t === 'ask' && f.call === 'import.preview');
    expect(LinkFrame.parse(ask)).toMatchObject({ attached: { kind: 'home_assistant_summary' } });
    const chunk = LINK_EXAMPLES.find((f) => f.t === 'chunk' && f.id === ask?.id);
    expect(chunk).toBeDefined();
  });

  it('passes only the attributes Compare reads', () => {
    const states = BOX_ASKS['ha.states'].output;
    const reading = BOX_ASK_EXAMPLES['ha.states'].output.states[0];
    expect(states.safeParse({ states: [reading], readAt: reading.updatedAt }).success).toBe(true);
    const leaky = { ...reading, attributes: { ...reading.attributes, access_token: 'x' } };
    expect(states.safeParse({ states: [leaky], readAt: reading.updatedAt }).success).toBe(false);
    expect(HA_STATE_ATTRIBUTES).toContain('unit_of_measurement');
  });

  it('sets sources by address and pace only, never faster than each floor', () => {
    const base = SourceSettings.parse({
      knx: { on: true, interface: '10.100.20.2' },
      victron: { on: true, address: '10.100.20.112', every: READ_EVERY_FLOOR.victron },
      charger: { on: false, address: null, every: READ_EVERY_FLOOR.charger },
      menerga: { on: true, address: '192.168.1.15', every: READ_EVERY_FLOOR.menerga },
      shelly: { on: true, devices: [{ address: '172.16.0.4', generation: 1, sleeps: false }] },
    });
    expect(
      SourceSettings.safeParse({ ...base, victron: { ...base.victron, every: READ_EVERY_FLOOR.victron - 1 } })
        .success,
    ).toBe(false);
    expect(SourceSettings.safeParse({ ...base, knx: { ...base.knx, interface: '8.8.8.8' } }).success).toBe(
      false,
    );
    expect(SourceSettings.safeParse({ ...base, knx: { ...base.knx, send: true } }).success).toBe(false);
    expect(SourceSettings.safeParse({ ...base, writes: true }).success).toBe(false);
  });

  it('makes a recovery code of seven groups of four, without letters that look alike', () => {
    expect(RecoveryCode.safeParse(RECOVERY_CODE).success).toBe(true);
    expect(RecoveryCode.safeParse(RECOVERY_CODE.toLowerCase()).success).toBe(false);
    expect(RecoveryCode.safeParse(RECOVERY_CODE.replace('K', 'O')).success).toBe(false);
    expect(RecoveryCode.safeParse(RECOVERY_CODE.replace('7', '1')).success).toBe(false);
  });

  it('says why Bring in could not read its source', () => {
    expect(HOME_ERROR_CODES).toContain('import_source');
    expect(HomeError.safeParse({ code: 'home_assistant', problem: 'not_admin' }).success).toBe(true);
    expect(HomeError.safeParse({ code: 'import_source', source: 'upload', problem: 'too_big' }).success).toBe(
      true,
    );
  });
});
