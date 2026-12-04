import type { HouseHelperView, HouseSequenceDefinition } from '@whombat/core';
import { HOUSE_AUTOMATIONS_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import {
  formatHouseHelperValue,
  formatHouseScheduleBlocks,
  helperDatetimeForHtmlInput,
  houseAutomationsScreensAvailable,
  houseSequenceStepLines,
  normalizeHelperDatetimeInput,
} from './automations';
import { createHouseFixtureWorld } from './fixtures';

describe('house automations helpers and sequences client helpers', () => {
  it('gates helpers and sequences screens to the owner at HOUSE_AUTOMATIONS_MINOR+', () => {
    const ok = { major: SESSION_PROTOCOL.major, minor: HOUSE_AUTOMATIONS_MINOR };
    const older = { major: SESSION_PROTOCOL.major, minor: HOUSE_AUTOMATIONS_MINOR - 1 };
    expect(houseAutomationsScreensAvailable({ protocol: ok, owner: true })).toBe(true);
    expect(houseAutomationsScreensAvailable({ protocol: ok, owner: false })).toBe(false);
    expect(houseAutomationsScreensAvailable({ protocol: older, owner: true })).toBe(false);
  });

  it('formats live values for every helper kind in EN and NL', () => {
    const cases: HouseHelperView[] = [
      {
        definition: { kind: 'mode', id: 'hhp_m', name: 'Guests', initial: false },
        state: { kind: 'mode', on: true, changedAt: 1 },
      },
      {
        definition: { kind: 'number', id: 'hhp_n', name: 'Target', min: 0, max: 30, unit: '°C', initial: 20 },
        state: { kind: 'number', value: 21.5, changedAt: 1 },
      },
      {
        definition: { kind: 'timer', id: 'hhp_t', name: 'Hall', defaultDurationSeconds: 300 },
        state: {
          kind: 'timer',
          status: 'paused',
          durationSeconds: 300,
          endsAt: null,
          remainingMs: 120_000,
          changedAt: 1,
        },
      },
      {
        definition: {
          kind: 'select',
          id: 'hhp_s',
          name: 'Mode',
          options: ['Home', 'Away', 'Night'],
          initial: 'Home',
        },
        state: { kind: 'select', option: 'Night', changedAt: 1 },
      },
      {
        definition: { kind: 'text', id: 'hhp_x', name: 'Note', minLength: 0, maxLength: 50, initial: '' },
        state: { kind: 'text', value: '', changedAt: 1 },
      },
      {
        definition: { kind: 'datetime', id: 'hhp_d', name: 'Wake', mode: 'time', initial: '07:00' },
        state: { kind: 'datetime', value: '07:15', changedAt: 1 },
      },
      {
        definition: { kind: 'schedule', id: 'hhp_sc', name: 'Heat', blocks: [] },
        state: { kind: 'schedule', on: true, changedAt: 1 },
      },
    ];

    for (const locale of ['en', 'nl']) {
      const rendered = cases.map((c) => formatHouseHelperValue(c.definition, c.state, locale));
      expect(rendered[1]).toContain(locale === 'nl' ? '21,5' : '21.5');
      expect(rendered[2]).toContain('2');
      expect(rendered[3]).toBe('Night');
      expect(rendered[5]).toBe('07:15');
      for (const line of rendered) {
        expect(line.length).toBeGreaterThan(0);
        expect(line).not.toMatch(/\{\w+\}/);
      }
    }
  });

  it('groups weekly schedule blocks Monday through Sunday in EN and NL', () => {
    const blocks = [
      { day: 0, from: '09:00', to: '11:00' },
      { day: 1, from: '17:00', to: '22:00' },
      { day: 1, from: '07:00', to: '08:30' },
    ];
    expect(formatHouseScheduleBlocks(blocks, 'en')).toEqual([
      'Mon 07:00–08:30, 17:00–22:00',
      'Sun 09:00–11:00',
    ]);
    expect(formatHouseScheduleBlocks(blocks, 'nl')).toEqual([
      'Ma 07:00–08:30, 17:00–22:00',
      'Zo 09:00–11:00',
    ]);
  });

  it('validates and converts datetime helper values cleanly', () => {
    expect(normalizeHelperDatetimeInput('time', '07:30')).toBe('07:30');
    expect(normalizeHelperDatetimeInput('time', '99:00')).toBeNull();
    expect(normalizeHelperDatetimeInput('datetime', '2026-06-15T08:30')).toBe('2026-06-15 08:30');
    expect(helperDatetimeForHtmlInput('datetime', '2026-06-15 08:30')).toBe('2026-06-15T08:30');
    expect(helperDatetimeForHtmlInput('time', '07:30:00')).toBe('07:30');
  });

  it('uses server summaries for sequence steps and falls back cleanly without exposing internal ids', () => {
    const seq: HouseSequenceDefinition = {
      id: 'hsq_night',
      name: 'Night',
      revision: 1,
      mode: 'restart',
      maxRunsPerHour: 20,
      steps: [
        {
          kind: 'capability',
          deviceId: 'hdv_living_1',
          capabilityId: 'hcp_living_1',
          command: { kind: 'turn_off' },
          onError: 'continue',
        },
        {
          kind: 'helper',
          helperId: 'hhp_guests',
          operation: { op: 'mode_off' },
          onError: 'continue',
        },
      ],
    };
    const withSummary = houseSequenceStepLines(
      seq,
      {
        triggers: [],
        conditions: [],
        steps: [
          { kind: 'capability', targetName: 'Living lamp', command: { kind: 'turn_off' } },
          { kind: 'helper', helperName: 'Guests', operation: { op: 'mode_off' } },
        ],
      },
      'en',
    );
    expect(withSummary[0]?.text).toContain('Living lamp');
    expect(withSummary[1]?.text).toContain('Guests');

    const fallback = houseSequenceStepLines(seq, undefined, 'en', {
      helpers: [
        {
          definition: { kind: 'mode', id: 'hhp_guests', name: 'Guests', initial: false },
          state: { kind: 'mode', on: false, changedAt: 1 },
        },
      ],
    });
    expect(fallback).toHaveLength(2);
    expect(fallback[0]?.text).not.toContain('hdv_');
    expect(fallback[1]?.text).toContain('Guests');

    // Notify steps with trigger_device parts render in Dutch without English placeholders on sequence screens.
    const notifySeq: HouseSequenceDefinition = {
      id: 'hsq_notify',
      name: 'Door alert',
      revision: 1,
      mode: 'ignore',
      maxRunsPerHour: 60,
      steps: [
        {
          kind: 'notify',
          severity: 'info',
          message: 'opened',
          parts: [
            { kind: 'trigger_device', field: 'name' },
            { kind: 'text', text: ' opened' },
          ],
        },
      ],
    };
    const nlLines = houseSequenceStepLines(notifySeq, undefined, 'nl');
    expect(nlLines[0]?.text).toContain('het apparaat dat dit startte');
    expect(nlLines[0]?.text).not.toContain('the device that started it');
  });

  it('serves stateful helpers and sequences in the later House fixture world', async () => {
    const world = createHouseFixtureWorld({ kind: 'later' });
    const listRes = await world.handle(
      new Request('http://fixture/api/v1/burrows/b1/house/automations/helpers'),
    );
    expect(listRes?.ok).toBe(true);
    const list = (await listRes?.json()) as { helpers: HouseHelperView[] };
    expect(list.helpers.map((h) => h.definition.kind)).toEqual([
      'mode',
      'select',
      'number',
      'timer',
      'text',
      'datetime',
      'schedule',
    ]);

    const opRes = await world.handle(
      new Request('http://fixture/api/v1/burrows/b1/house/automations/helpers', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'operate',
          helperId: 'hhp_house_mode',
          operation: { op: 'select_option', option: 'Night' },
        }),
      }),
    );
    expect(opRes?.ok).toBe(true);
    const updated = (await opRes?.json()) as { helper: HouseHelperView };
    expect(updated.helper.state).toMatchObject({ kind: 'select', option: 'Night' });

    const seqRes = await world.handle(
      new Request('http://fixture/api/v1/burrows/b1/house/automations/sequences'),
    );
    expect(seqRes?.ok).toBe(true);
    const seqBody = (await seqRes?.json()) as {
      sequences: HouseSequenceDefinition[];
      summaries?: Record<string, unknown>;
    };
    expect(seqBody.sequences.length).toBeGreaterThanOrEqual(2);
    expect(seqBody.summaries?.hsq_bedtime).toBeDefined();
  });
});
