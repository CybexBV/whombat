// @vitest-environment jsdom
/**
 * Client helpers and React hooks for moving a device off Home Assistant (`@whombat/client/house-moving` and
 * `@whombat/client/house-moving/react`).
 */
import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  HOUSE_ERROR_CODES,
  HOUSE_MOVE_AUTOMATION_REFUSAL_CODES,
  HOUSE_MOVE_BLOCK_CODES,
  HOUSE_MOVE_STAYING_REASONS,
  type HouseMoveMatchItem,
  type HouseMoveRecord,
  type HouseMoveStayingEntity,
} from '@whombat/core';
import { HOUSE_MOVING_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { ApiError, NetworkError } from '../http/errors';
import { WhombatClientProvider } from '../react/context';
import { OutcomeUnknownError } from '../session/types';
import { fakeClient } from '../test/session';
import { createHouseMovingFixtureWorld } from './fixtures';
import {
  HOUSE_MOVE_STAYING_ORDER,
  houseMoveAnswersLine,
  houseMoveAsks,
  houseMoveAskText,
  houseMoveBlockText,
  houseMoveHandoffRefusalText,
  houseMoveNext,
  houseMoveOutcomeUnknown,
  houseMoveProofText,
  houseMoveRefusal,
  houseMoveRefusalText,
  houseMoveRewriteText,
  houseMoveSourceView,
  houseMoveStateWord,
  houseMoveStayingGroups,
  houseMoveSteps,
  houseMovingAvailable,
  houseMovingWords,
} from './index';
import { useHouseMovePreview, useSwitchHouseMove } from './react';

const BURROW = 'maple';
const MOVE_ID = 'hmv_move000001';

const record = (over: Partial<HouseMoveRecord> = {}): HouseMoveRecord => ({
  id: MOVE_ID,
  houseId: 'hse_home000001',
  scope: 'device',
  state: 'prepared',
  haSourceId: 'hsr_homeassist01',
  nativeSourceId: 'hsr_nativehue01',
  nativeIntegration: 'hue',
  sharing: 'shared',
  deviceIds: ['hdv_lamp000001'],
  devices: [],
  dependants: {
    haAccessDenied: false,
    haAutomations: [],
    haScripts: [],
    haScenes: [],
    haGroups: [],
    haAreas: [],
    appleHomeBridges: [],
    whombatScenes: [],
    whombatForYouCount: 0,
    whombatScreens: [],
    whombatAutomations: [],
  },
  checkResult: null,
  haAutomationHandoffs: [],
  rewrittenAutomationIds: [],
  canRollback: true,
  createdById: 'prn_mara',
  createdAt: '2026-12-04T08:00:00.000Z',
  updatedAt: '2026-12-04T08:00:00.000Z',
  switchedAt: null,
  checkedAt: null,
  confirmedAt: null,
  rolledBackAt: null,
  ...over,
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function wrap(fetch: Parameters<typeof fakeClient>[0]) {
  const client = fakeClient(fetch);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <WhombatClientProvider client={client} queryClient={queryClient}>
      {children}
    </WhombatClientProvider>
  );
  return wrapper;
}

describe('house moving helpers', () => {
  it('is offered to the owner on a box that knows it', () => {
    expect(houseMovingAvailable({ protocol: SESSION_PROTOCOL, owner: true })).toBe(
      SESSION_PROTOCOL.minor >= HOUSE_MOVING_MINOR,
    );
    expect(houseMovingAvailable({ protocol: { major: 5, minor: HOUSE_MOVING_MINOR }, owner: false })).toBe(
      false,
    );
    expect(houseMovingAvailable({ protocol: { major: 5, minor: HOUSE_MOVING_MINOR - 1 }, owner: true })).toBe(
      false,
    );
    expect(houseMovingAvailable({ protocol: null, owner: true })).toBe(false);
  });

  it('reads the declared refusal of a move op, and nothing else', () => {
    const refusal = (code: string) =>
      new ApiError(
        409,
        'conflict',
        'x',
        { error: { code: 'conflict', details: { code } } },
        'house.move.switch',
      );
    expect(houseMoveRefusal(refusal('native_device_missing'))).toBe('native_device_missing');
    expect(houseMoveRefusal(refusal('made_up'))).toBeNull();
    expect(houseMoveRefusal(new Error('x'))).toBeNull();
  });

  it('shows the steps behind a move done, the next one current, and a move moved back undone', () => {
    expect(houseMoveSteps(record()).map((s) => s.state)).toEqual(['done', 'current', 'waiting', 'waiting']);
    const switched = record({ state: 'switched', switchedAt: '2026-12-04T08:05:00.000Z' });
    expect(houseMoveSteps(switched).map((s) => s.state)).toEqual(['done', 'done', 'current', 'waiting']);
    expect(houseMoveSteps(switched)[1]?.at).toBe('2026-12-04T08:05:00.000Z');
    expect(houseMoveSteps(record({ state: 'confirmed' })).every((s) => s.state === 'done')).toBe(true);
    const movedBack = record({ state: 'rolled_back', switchedAt: '2026-12-04T08:05:00.000Z' });
    expect(houseMoveSteps(movedBack).every((s) => s.state === 'undone')).toBe(true);
    expect(houseMoveStateWord(movedBack, 'en')).toBe('Moved back');
    // Cancelled before it switched: nothing moved, so nothing was moved back.
    const cancelled = record({ state: 'rolled_back', switchedAt: null });
    expect(houseMoveSteps(cancelled).map((s) => s.state)).toEqual([
      'done',
      'cancelled',
      'cancelled',
      'cancelled',
    ]);
    expect(houseMoveStateWord(cancelled, 'en')).toBe('Cancelled');
    expect(houseMoveNext(record())).toEqual({ next: 'switch', moveBack: true });
    expect(houseMoveNext(record({ state: 'checked' }))).toEqual({ next: 'confirm', moveBack: true });
    expect(houseMoveNext(record({ state: 'confirmed', canRollback: false }))).toEqual({
      next: null,
      moveBack: false,
    });
  });

  it('says a checked device answers, splits readings and settings when both are present, and notes partial answers', () => {
    const w = houseMovingWords('en').move;
    const line = (available: boolean, live: number, total: number) =>
      houseMoveAnswersLine({ available, liveCapabilities: live, totalCapabilities: total }, 'en');
    expect(line(true, 1, 1)).toEqual({ text: w.answers, answers: true });
    const split = houseMoveAnswersLine(
      {
        available: true,
        liveCapabilities: 5,
        totalCapabilities: 5,
        liveReadings: 3,
        totalReadings: 3,
        liveSettings: 2,
        totalSettings: 2,
      },
      'en',
    );
    expect(split.answers).toBe(true);
    expect(split.text).toContain('3/3');
    expect(split.text).toContain('2/2');
    const partly = line(true, 1, 2);
    expect(partly.answers).toBe(true);
    expect(partly.text).toContain('1');
    expect(partly.text).toContain('2');
    expect(line(true, 0, 2)).toEqual({ text: w.silent, answers: false });
    expect(line(false, 1, 1)).toEqual({ text: w.silent, answers: false });
  });
});

describe('parts that stay with Home Assistant', () => {
  const part = (name: string, reason: HouseMoveStayingEntity['reason']): HouseMoveStayingEntity => ({
    deviceId: `hdv_${name}`,
    capabilityId: `hcp_${name}`,
    name,
    entityId: `light.example_${name}`,
    kind: 'light',
    reason,
  });

  it('groups them by why, in a fixed order, each group by name', () => {
    const groups = houseMoveStayingGroups({
      staying: [
        part('porch', 'not_in_project'),
        part('hall', 'made_in_ha_ui'),
        part('attic', 'not_in_project'),
      ],
    });
    expect(groups.map((g) => [g.reason, g.entities.map((e) => e.name)])).toEqual([
      ['made_in_ha_ui', ['hall']],
      ['not_in_project', ['attic', 'porch']],
    ]);
    expect(houseMoveStayingGroups({ staying: [] })).toEqual([]);
  });

  it('shows a part that stays with its device right after the thermostat that keeps it, and every reason once', () => {
    expect([...HOUSE_MOVE_STAYING_ORDER].sort()).toEqual([...HOUSE_MOVE_STAYING_REASONS].sort());
    const groups = houseMoveStayingGroups({
      staying: [
        part('connected', 'ha_connection'),
        part('bedroom_temperature', 'with_its_device'),
        part('lamp', 'made_in_ha_ui'),
        part('bedroom_thermostat', 'setpoint_shift'),
      ],
    });
    expect(groups.map((g) => g.reason)).toEqual([
      'made_in_ha_ui',
      'setpoint_shift',
      'with_its_device',
      'ha_connection',
    ]);
  });

  it('says Home Assistant keeps running a network for the parts that stay, in English and Dutch', () => {
    for (const locale of ['en', 'nl']) {
      const w = houseMovingWords(locale);
      for (const line of [
        w.preview.leadNetworkStaying(7, { integration: 'KNX' }),
        w.preview.haKeepsNetworkStaying(7, { integration: 'KNX' }),
      ]) {
        expect(line).toContain('7');
        expect(line).toContain('KNX');
        expect(line).not.toMatch(/\{\w+\}/);
      }
      expect(w.preview.leadNetworkStaying(1, { integration: 'KNX' })).not.toContain('{count}');
    }
  });
});

describe('house moving hooks', () => {
  it('waits for the move sheet before it previews', async () => {
    const calls: string[] = [];
    const wrapper = wrap(async (url) => {
      calls.push(new URL(url, 'http://box').pathname);
      throw new Error('unexpected');
    });
    const { result } = renderHook(() => useHouseMovePreview(BURROW, null), { wrapper });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(result.current.fetchStatus).toBe('idle');
    expect(calls).toEqual([]);
  });

  it('switches a move by its id', async () => {
    const calls: { method: string; path: string }[] = [];
    const wrapper = wrap(async (url, init) => {
      const path = new URL(url, 'http://box').pathname;
      calls.push({ method: init?.method ?? 'GET', path });
      return json({ move: record({ state: 'switched' }) });
    });
    const { result } = renderHook(() => useSwitchHouseMove(BURROW), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ moveId: MOVE_ID });
    });
    await waitFor(() => expect(result.current.data?.move.state).toBe('switched'));
    expect(calls).toContainEqual({
      method: 'POST',
      path: `/api/v1/burrows/${BURROW}/house/moves/${MOVE_ID}/switch`,
    });
  });
});

const match = (over: Partial<HouseMoveMatchItem>): HouseMoveMatchItem => ({
  deviceId: 'hdv_lamp000001',
  deviceName: 'Leeslamp',
  haSourceId: 'hsr_homeassist01',
  haDeviceId: null,
  haIntegrationDomain: 'hue',
  nativeSourceId: 'hsr_nativehue01',
  nativeIntegration: 'hue',
  sharing: 'shared',
  scope: 'device',
  status: 'matched',
  nativeDeviceKey: 'hue-1',
  nativeDeviceName: 'Leeslamp',
  proofs: [{ kind: 'hue_id', value: '00:17:88' }],
  candidateKeys: [],
  activeMoveId: null,
  ...over,
});

const conflict = (code: string, details: Record<string, unknown> = {}) =>
  new ApiError(
    409,
    'conflict',
    'x',
    { error: { code: 'conflict', details: { code, ...details } } },
    'house.move.switch',
  );

describe('house moving words', () => {
  it('says every block and what to do, with its names, in English and Dutch', () => {
    for (const locale of ['en', 'nl']) {
      for (const code of HOUSE_MOVE_BLOCK_CODES) {
        const out = houseMoveBlockText(
          { code, deviceName: 'Leeslamp', automationName: 'Spots at dinner', capabilityName: 'Relay 2' },
          locale,
        );
        expect(out.text, code).not.toMatch(/[{}]|houseMoving/);
        expect(out.fix ?? '', code).not.toMatch(/[{}]|houseMoving/);
      }
      for (const code of HOUSE_MOVE_AUTOMATION_REFUSAL_CODES) {
        expect(houseMoveRewriteText(code, locale), code).not.toContain('houseMoving');
      }
    }
    const en = houseMoveBlockText({
      code: 'move_unmatched_control',
      deviceName: 'Garage',
      capabilityName: 'Relay 2',
    });
    expect(en.text).toContain('Relay 2');
    expect(en.fix).toBeTruthy();
    expect(
      houseMoveBlockText(
        {
          code: 'automation_cannot_rewrite',
          automationName: 'Spots at dinner',
          refusalCode: 'ha_template_reference',
        },
        'en',
      ),
    ).toMatchObject({ reason: houseMoveRewriteText('ha_template_reference', 'en') });
    expect(houseMoveBlockText({ code: 'device_already_moved', deviceName: 'Bank' }, 'nl').text).not.toBe(
      houseMoveBlockText({ code: 'device_already_moved', deviceName: 'Bank' }, 'en').text,
    );
  });

  it('phrases every refusal a move op can send, and says when the answer was lost', () => {
    for (const code of HOUSE_ERROR_CODES) {
      expect(houseMoveRefusalText(conflict(code), 'en'), code).not.toMatch(/[{}]|houseMoving/);
    }
    expect(houseMoveRefusalText(conflict('move_check_failed'), 'nl')).toBe(
      houseMovingWords('nl').errors.move_check_failed,
    );
    expect(
      houseMoveRefusalText(conflict('automation_cannot_rewrite', { refusalCode: 'names_native_copy' })),
    ).toContain(houseMoveRewriteText('names_native_copy', 'en'));
    // NibeGW rollback refusal reuses the existing “point NibeGW back to {target}” words.
    expect(
      houseMoveRefusalText(
        conflict('ha_not_answering_for_device', {
          nibeGatewayStillOnWhombat: true,
          previousTarget: '10.100.0.10',
        }),
        'en',
      ),
    ).toContain('10.100.0.10');
    expect(
      houseMoveRefusalText(
        conflict('ha_not_answering_for_device', {
          nibeGatewayStillOnWhombat: true,
          previousTarget: null,
        }),
        'nl',
      ),
    ).toBe(houseMovingWords('nl').move.moveBackGatewayUnknown);
    for (const locale of ['en', 'nl']) {
      expect(houseMovingWords(locale).preview.stayingDeviceReason.needs_attention).toBeTruthy();
    }
    expect(houseMoveOutcomeUnknown(new OutcomeUnknownError('house.move.switch', 'req_1'))).toBe(true);
    expect(houseMoveOutcomeUnknown(conflict('move_invalid_state'))).toBe(false);
    expect(houseMoveOutcomeUnknown(conflict('a_code_this_build_does_not_know'))).toBe(false);
    expect(houseMoveOutcomeUnknown(new NetworkError('house.move.switch', new TypeError('offline')))).toBe(
      false,
    );
  });

  it('says what to do next after a refusal', () => {
    for (const locale of ['en', 'nl']) {
      const w = houseMovingWords(locale);
      expect(houseMoveRefusalText(conflict('move_plan_stale'), locale)).toContain(w.next.move_plan_stale);
      expect(houseMoveRefusalText(conflict('native_device_missing'), locale)).toContain(
        w.next.native_device_missing,
      );
      expect(houseMoveRefusalText(conflict('source_unavailable'), locale)).toContain(
        w.next.source_unavailable,
      );
      expect(houseMoveRefusalText(conflict('release_gate_closed'), locale)).toContain(
        w.fixes.release_gate_closed,
      );
    }
    // A refused “Get it ready” names what stops it, with its fix.
    const refused = conflict('no_devices_to_move', {
      blocks: [{ code: 'apple_home_bridge_required', deviceName: 'Leeslamp' }],
    });
    expect(houseMoveRefusalText(refused, 'en')).toContain('Leeslamp');
    expect(houseMoveRefusalText(refused, 'en')).toContain(
      houseMovingWords('en').fixes.apple_home_bridge_required,
    );
    expect(houseMoveOutcomeUnknown(refused)).toBe(false);
    expect(
      houseMoveBlockText({ code: 'native_source_not_answering' }, 'nl', { integration: 'Hue' }).text,
    ).toContain('Hue');
  });

  it('phrases a refused switch-off of a Home Assistant automation a move holds', () => {
    for (const code of [
      'replacement_not_ready',
      'move_invalid_state',
      'source_unavailable',
      'ha_read_only',
    ]) {
      expect(houseMoveHandoffRefusalText(conflict(code), 'en'), code).not.toBe(
        houseMoveRefusalText(conflict('a_code_this_build_does_not_know'), 'en'),
      );
      expect(houseMoveHandoffRefusalText(conflict(code), 'nl'), code).not.toMatch(/[{}]|house/);
    }
    expect(houseMoveHandoffRefusalText(conflict('replacement_not_ready'), 'nl')).toBe(
      houseMovingWords('nl').handoff.errors.replacement_not_ready,
    );
  });

  it('names how Whombat knows two devices are one', () => {
    expect(houseMoveProofText([{ kind: 'mac' }, { kind: 'serial' }, { kind: 'mac' }], 'en')).toBe(
      'Same device: its network address and its serial number',
    );
    expect(houseMoveProofText([], 'en')).toBeNull();
  });
});

describe('what a Home Assistant source can move', () => {
  it('groups clear matches by integration and keeps ambiguous and held ones apart', () => {
    const view = houseMoveSourceView([
      match({ deviceId: 'hdv_a', deviceName: 'Eettafel' }),
      match({ deviceId: 'hdv_b', deviceName: 'Bank' }),
      match({ deviceId: 'hdv_c', activeMoveId: 'hmv_x' }),
      match({
        deviceId: 'hdv_d',
        deviceName: 'Klep tuin',
        nativeSourceId: 'hsr_zwave',
        nativeIntegration: 'zwave',
        sharing: 'takeover',
        scope: 'integration',
      }),
      match({
        deviceId: 'hdv_p',
        deviceName: 'Front Doorbell',
        nativeSourceId: 'hsr_protect',
        nativeIntegration: 'unifi_protect',
        sharing: 'shared',
        scope: 'device',
      }),
      match({ deviceId: 'hdv_e', status: 'ambiguous', nativeSourceId: null, nativeIntegration: null }),
      match({ deviceId: 'hdv_f', status: 'unmatched', nativeSourceId: null, nativeIntegration: null }),
    ]);
    expect(
      view.groups.map((g) => [g.integration, g.name, g.scope, g.devices.map((d) => d.deviceName)]),
    ).toEqual([
      ['hue', 'Philips Hue', 'device', ['Bank', 'Eettafel']],
      ['unifi_protect', 'UniFi Protect', 'device', ['Front Doorbell']],
      ['zwave', 'Z-Wave', 'integration', ['Klep tuin']],
    ]);
    expect(view.ambiguous.map((m) => m.deviceId)).toEqual(['hdv_e']);
    expect(view.unmatchedCount).toBe(1);
    expect(view.movableCount).toBe(4);
  });

  it('asks the owner for the next step of a move and for Home Assistant’s automations to go off', () => {
    const handoff = {
      moveId: MOVE_ID,
      haSourceId: 'hsr_homeassist01',
      haAutomationEntityId: 'automation.reading_lamp_off',
      haAutomationName: 'Reading lamp off',
      replacementAutomationId: 'aut_reading',
      replacementOn: true,
      status: 'offer_turn_off' as const,
      haContextId: null,
      turnedOffAt: null,
      updatedAt: '2026-12-04T08:00:00.000Z',
    };
    const plan = {
      deviceId: 'hdv_lamp000001',
      deviceName: 'Leeslamp',
      haDeviceId: null,
      haExternalId: 'x',
      haEntityIds: [],
      nativeSourceId: 'hsr_nativehue01',
      nativeIntegration: 'hue' as const,
      nativeDeviceKey: 'hue-1',
      nativeDeviceName: 'Leeslamp',
      proofs: [],
      matchedCapabilities: [],
      unmatchedHaCapabilities: [],
      unmatchedNativeCapabilities: [],
      exposedToAppleHome: false,
    };
    const asks = houseMoveAsks([
      record({ state: 'prepared', devices: [plan] }),
      record({ id: 'hmv_two', state: 'switched', devices: [plan], haAutomationHandoffs: [handoff] }),
      record({ id: 'hmv_three', state: 'checked', devices: [plan] }),
      record({ id: 'hmv_four', state: 'rolled_back', devices: [plan], haAutomationHandoffs: [handoff] }),
      record({
        id: 'hmv_five',
        state: 'confirmed',
        devices: [plan],
        haAutomationHandoffs: [{ ...handoff, status: 'turning_off' }],
      }),
    ]);
    expect(asks.map((a) => [a.moveId, a.kind])).toEqual([
      ['hmv_two', 'check'],
      ['hmv_two', 'switch_off'],
      ['hmv_three', 'confirm'],
      ['hmv_five', 'turning_off'],
    ]);
    expect(houseMoveAskText(asks[3] as (typeof asks)[number], 'en')).toContain('Reading lamp off');
    expect(houseMoveAskText(asks[0] as (typeof asks)[number], 'en')).toContain('Leeslamp');
    expect(houseMoveAskText(asks[1] as (typeof asks)[number], 'nl')).toContain('Reading lamp off');
  });
});

describe('the made-up moving world', () => {
  it('walks a move from ready to done and keeps Move back until then', async () => {
    const world = createHouseMovingFixtureWorld({ kind: 'seeded' });
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await world.handle(
        new Request(`http://box/api/v1/burrows/${BURROW}${path}`, {
          method,
          ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
        }),
      );
      return (await res?.json()) as { move: HouseMoveRecord };
    };
    const prepared = await call('POST', '/house/move/prepare', {
      scope: 'device',
      nativeSourceId: 'hsr_fx_hue',
      deviceId: 'hdv_ha_eettafel',
    });
    expect(prepared.move.state).toBe('prepared');
    const id = prepared.move.id;
    expect((await call('POST', `/house/moves/${id}/switch`, {})).move.state).toBe('switched');
    const checked = await call('POST', `/house/moves/${id}/check`, {});
    expect(checked.move.checkResult?.devices.every((d) => d.available)).toBe(true);
    const done = await call('POST', `/house/moves/${id}/confirm`, {});
    expect(done.move).toMatchObject({ state: 'confirmed', canRollback: false });
  });
});
