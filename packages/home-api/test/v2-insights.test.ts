import { describe, expect, it } from 'vitest';
import {
  INSIGHTS_CALL_EXAMPLES,
  PREVENTION_CALL_EXAMPLES,
  VOICE_LISTEN_EXAMPLES as voice,
} from '../src/v2/examples.js';
import {
  AppFrame,
  askerRefusal,
  HOME_API,
  HOME_CALLS,
  HOME_INSIGHTS_MINOR,
  HOME_LINK_FRAME_MAX_BYTES,
  HOME_VOICE_CHUNK_BYTES,
  HOME_VOICE_MAX_BYTES,
  HOME_VOICE_MAX_CHUNKS,
  HOME_VOICE_MAX_SECONDS,
  HOME_WARMUP_MINOR,
  HomeDoctorReport,
  HomeEnergyPlan,
  HomeVoiceListenInput,
  HomeVoiceListenResult,
  homeJsonBytes,
  readCall,
  voiceListenRouteAllowed,
} from '../src/v2/index.js';
import { expectHomeCallAt, expectOwnerOnly } from './v2-call-checks.js';

const doctor = INSIGHTS_CALL_EXAMPLES['health.doctor'].output;
const incident = doctor.incidents[0];
const plan = INSIGHTS_CALL_EXAMPLES['energy.plan'].output;
const period = plan.periods[0];

describe('Home API 2.63', () => {
  it('only answers in a personal Home session at 2.63 or above on both ends', () => {
    expect(HOME_INSIGHTS_MINOR).toBe(63);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_INSIGHTS_MINOR);
    for (const call of ['health.doctor', 'energy.plan', 'energy.plan.use', 'voice.listen'] as const) {
      expectHomeCallAt(
        call,
        HOME_INSIGHTS_MINOR,
        call === 'voice.listen' ? voice : { read: INSIGHTS_CALL_EXAMPLES[call] },
      );
      expect(HOME_CALLS[call].since).toBe(HOME_INSIGHTS_MINOR);
    }
    expectOwnerOnly('health.doctor');
    expectOwnerOnly('energy.plan.use');
    expect(HOME_CALLS['energy.plan.use'].changes).toBe('home_records');
    for (const revision of [undefined, '', 'extra field', 'x'.repeat(97)]) {
      expect(HOME_CALLS['energy.plan.use'].input.safeParse({ enabled: true, revision }).success).toBe(false);
    }
    for (const call of ['energy.plan', 'energy.warmup', 'voice.listen'] as const) {
      for (const role of ['owner', 'admin', 'member'] as const)
        expect(askerRefusal(call, { who: 'person', role })).toBeNull();
      const refused = { code: 'not_allowed', need: 'member' };
      expect(askerRefusal(call, { who: 'agent', role: 'owner', jobs: ['agents'] })).toEqual(refused);
      expect(askerRefusal(call, { who: 'screen', jobs: ['screens'] })).toEqual(refused);
    }
    expect(HOME_CALLS['voice.listen'].changes).toBe('app_session');
    expect(voiceListenRouteAllowed('home_network')).toBe(true);
    expect(voiceListenRouteAllowed('whombat')).toBe(false);
    expect(voiceListenRouteAllowed('own_link')).toBe(false);
  });

  it('estimates one bounded goal in local time without accepting a change or a transcript', () => {
    const call = 'energy.warmup';
    const example = INSIGHTS_CALL_EXAMPLES[call];
    expectHomeCallAt(call, HOME_WARMUP_MINOR, { example });
    const spec = HOME_CALLS[call];
    expect(spec.changes).toBe('nothing');
    expect(spec.output.parse(example.output)).toEqual(example.output);
    for (const delta of [
      { room: '  ' },
      { room: 'a'.repeat(129) },
      { room: 'a\nb' },
      { by: '24:00' },
      { by: '9:00' },
      { by: '11:60' },
      { targetC: 9 },
      { targetC: 29 },
      { save: true },
      { raw: 'words' },
    ])
      expect(spec.input.safeParse({ ...example.input, ...delta }).success).toBe(false);
  });

  it('requires the language and refuses extra fields on reads and nested results', () => {
    for (const call of ['health.doctor', 'energy.plan'] as const) {
      for (const input of [{}, { language: 'fr' }, { language: 'nl', secret: 'private' }])
        expect(HOME_CALLS[call].input.safeParse(input).success).toBe(false);
      expect(HOME_CALLS[call].input.safeParse({ language: 'nl' }).success).toBe(true);
      expect(
        HOME_CALLS[call].output.safeParse({ ...INSIGHTS_CALL_EXAMPLES[call].output, raw: {} }).success,
      ).toBe(false);
    }
    expect(HomeDoctorReport.safeParse({ ...doctor, incidents: [{ ...incident, raw: {} }] }).success).toBe(
      false,
    );
    expect(HomeEnergyPlan.safeParse({ ...plan, periods: [{ ...period, send: true }] }).success).toBe(false);
  });

  it('bounds reports by incident, list and total encoded size, including multibyte text', () => {
    const fits = (incidents: unknown[]) => HomeDoctorReport.safeParse({ ...doctor, incidents }).success;
    expect(fits(Array(24).fill(incident))).toBe(true);
    expect(fits(Array(25).fill(incident))).toBe(false);
    expect(fits(Array(24).fill({ ...incident, explanation: '界'.repeat(1024) }))).toBe(false);
    for (const change of [
      { title: ' ' },
      { since: 'yesterday' },
      { occurrences: 0 },
      { occurrences: 1.5 },
      { evidence: Array(9).fill('a') },
      { steps: ['a'.repeat(321)] },
      { affected: Array(17).fill('a') },
    ])
      expect(fits([{ ...incident, ...change }])).toBe(false);
    expect(
      HomeDoctorReport.safeParse({ ...doctor, checkedAt: null, stale: true, incidents: [] }).success,
    ).toBe(true);
  });

  it('allows a full day of quarter hours, negative estimates and unknown costs, with bounded periods', () => {
    const fits = (change: object) => HomeEnergyPlan.safeParse({ ...plan, ...change }).success;
    const periods = Array.from({ length: 96 }, (_, i) => ({
      ...period,
      start: new Date(i * 900_000).toISOString(),
      end: new Date((i + 1) * 900_000).toISOString(),
    }));
    expect(fits({ periods, baselineEur: -1, plannedEur: null })).toBe(true);
    expect(fits({ periods: [...periods, period] })).toBe(false);
    expect(fits({ periods: periods.map((p) => ({ ...p, reason: '界'.repeat(320) })) })).toBe(false);
    expect(fits({ reasons: Array(17).fill('a') })).toBe(false);
    expect(fits({ plannedEur: Infinity })).toBe(false);
    for (const change of [{ end: period.start }, { kind: 'any' }, { powerW: 1_000_001 }, { action: 'open' }])
      expect(fits({ periods: [{ ...period, ...change }] })).toBe(false);
  });

  it('fits a complete voice chunk in one frame and only accepts whole, padded PCM samples', () => {
    expect([HOME_VOICE_MAX_SECONDS, HOME_VOICE_MAX_BYTES, HOME_VOICE_MAX_CHUNKS]).toEqual([15, 480_000, 15]);
    const maximum = Buffer.alloc(HOME_VOICE_CHUNK_BYTES).toString('base64');
    const input = { ...voice.chunk.input, data: maximum, index: 14 };
    expect(HomeVoiceListenInput.safeParse(input).success).toBe(true);
    const frame = AppFrame.parse({ t: 'call', id: 'a'.repeat(64), call: 'voice.listen', input });
    expect(homeJsonBytes(frame)).toBeLessThan(HOME_LINK_FRAME_MAX_BYTES);
    for (const data of ['', 'AA==', 'AAA', 'AAB=', 'AAAA', '____', Buffer.alloc(32_770).toString('base64')]) {
      const refused = readCall('home_box', 'voice.listen', { ...input, data }, 63, 63);
      if (refused.ok || refused.error.code !== 'invalid_input') throw new Error('expected invalid audio');
      // Both the encoding and sample length may fail. Neither error may echo the data.
      expect(new Set(refused.error.paths)).toEqual(new Set(['data']));
      expect(Object.keys(refused.error).sort()).toEqual(['code', 'paths']);
    }
  });

  it('keeps the op, id, index and response fields specific to each voice step', () => {
    for (const { input, output } of Object.values(voice)) {
      expect(HomeVoiceListenResult.parse(output)).toEqual(output);
      expect(HomeVoiceListenInput.safeParse({ ...input, route: 'home_network' }).success).toBe(false);
      expect(HomeVoiceListenResult.safeParse({ ...output, data: 'AAA=' }).success).toBe(false);
    }
    for (const change of [
      { index: -1 },
      { index: 15 },
      { index: 0.1 },
      { id: 'a'.repeat(21) },
      { id: '/'.repeat(22) },
    ])
      expect(HomeVoiceListenInput.safeParse({ ...voice.chunk.input, ...change }).success).toBe(false);
    for (const state of ['unavailable', 'busy', 'expired', 'invalid', 'failed'])
      expect(HomeVoiceListenResult.safeParse({ state }).success).toBe(true);
    expect(HomeVoiceListenResult.safeParse({ ...voice.begin.output, next: 16 }).success).toBe(false);
    expect(HomeVoiceListenResult.safeParse({ state: 'heard', text: 'a'.repeat(512) }).success).toBe(true);
    for (const text of [' ', 'a'.repeat(513)])
      expect(HomeVoiceListenResult.safeParse({ state: 'heard', text }).success).toBe(false);
  });
});

describe('Home API 2.67 personal explanations', () => {
  it('reserves simulation, keeping, removing and applying for the owner', () => {
    for (const call of ['rules.explain', 'rules.prevention', 'rules.prevent'] as const) {
      expectHomeCallAt(call, 67, { example: PREVENTION_CALL_EXAMPLES[call] });
      if (call !== 'rules.explain') expectOwnerOnly(call);
      expect(askerRefusal(call, { who: 'screen', jobs: ['screens'] })).not.toBeNull();
      expect(askerRefusal(call, { who: 'agent', role: 'owner', jobs: ['agents'] })).not.toBeNull();
    }
    expect(askerRefusal('rules.explain', { who: 'person', role: 'member' })).toBeNull();
    const confirm = HOME_CALLS['rules.prevent'];
    expect(confirm.changes).toBe('rules');
    const { review } = PREVENTION_CALL_EXAMPLES['rules.prevent'].input;
    expect(confirm.input.safeParse({ op: 'apply', review, rule: 'another' }).success).toBe(false);
    expect(confirm.input.safeParse({ op: 'apply', id: review }).success).toBe(false);
  });
});
