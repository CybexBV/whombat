import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { alarmNeeds259, runBefore259 } from '../src/v2/alarm-for-minor.js';
import {
  ALARM_LIVE_CALL_EXAMPLES,
  HERON_LIVE_SETUP,
  HERON_LIVE_STATUS,
} from '../src/v2/alarm-live-examples.js';
import { HERON_LIEKE_STATUS, HERON_SETUP } from '../src/v2/examples.js';
import { INCIDENT_ALERT_CALL_EXAMPLES } from '../src/v2/incident-alerts-examples.js';
import {
  ALARM_EVIDENCE_REFUSALS,
  ALARM_LIVE_REFUSALS,
  type AlarmChecks,
  AlarmProofInput,
  type AlarmSetup,
  AlarmStatusOutput,
  alarmControls,
  alarmNeeds,
  alarmProofText,
  alarmStatusFor,
  alarmStepsLeft,
  answerForMinor,
  HOME_CALLS,
  type HomeCallOutput,
  homeGuardPush,
  RunOutcome,
  readCall,
} from '../src/v2/index.js';
import { SAFETY_CALL_EXAMPLES } from '../src/v2/safety-examples.js';

const EXAMPLES = { ...ALARM_LIVE_CALL_EXAMPLES, ...SAFETY_CALL_EXAMPLES };
const CALLS = Object.keys(EXAMPLES) as (keyof typeof EXAMPLES)[];
const setup = HERON_SETUP as unknown as AlarmSetup;
const liveSetup = HERON_LIVE_SETUP as unknown as AlarmSetup;

describe('Home API 2.59: the alarm for real, and safety sensors', () => {
  it('reads and answers every example at 2.59, and knows none of the calls before', () => {
    for (const call of CALLS) {
      const { input, output } = EXAMPLES[call];
      expect(readCall('home_box', call, input, 59, 60), call).toMatchObject({ ok: true });
      expect(() => HOME_CALLS[call].output.parse(output), call).not.toThrow();
      for (const [app, box] of [
        [58, 60],
        [60, 58],
      ] as const)
        expect(readCall('home_box', call, input, app, box), call).toMatchObject({
          ok: false,
          error: { code: 'unknown_call' },
        });
    }
  });

  it('gives no screen and no assistant any alarm or safety call that changes something', () => {
    for (const [name, spec] of Object.entries(HOME_CALLS) as [string, { [k: string]: unknown }][])
      if (/^(alarm|safety)/.test(name) && spec.changes !== 'nothing') {
        expect(spec.screens ?? false, name).toBe(false);
        expect(spec.agents ?? false, name).toBe(false);
      }
  });

  it('has connected outputs and a live alarm only together', () => {
    const live = AlarmStatusOutput.parse(HERON_LIVE_STATUS);
    if (live.status !== 'alarm') throw new Error('an alarm');
    expect([live.operation, live.outputs]).toEqual(['live', 'connected']);
    expect(AlarmStatusOutput.safeParse({ ...live, outputs: 'disconnected' }).success).toBe(false);
    expect(AlarmStatusOutput.safeParse({ ...live, operation: 'shadow' }).success).toBe(false);
  });

  it('never has an older form for a live alarm, so no app can show one as a rehearsal', () => {
    expect(alarmNeeds259('live', setup)).toBe(true);
    expect(alarmNeeds259('shadow', liveSetup)).toBe(true);
    expect(alarmNeeds259('shadow', setup)).toBe(false);
    const live = { ...HERON_LIVE_STATUS } as never;
    expect(() => answerForMinor('alarm', live, 58)).toThrow();
    const rehearsing = { ...HERON_LIEKE_STATUS } as never;
    expect(answerForMinor('alarm', rehearsing, 58)).toMatchObject({ outputs: 'disconnected' });
  });

  it('says exactly what a touch signs, and another person, session, purpose or revision signs something else', () => {
    const at = {
      box: '12D3KooWbox',
      app: '12D3KooWapp',
      session: 'c2Vzc2lvbg',
      person: 'hp_annaaaaaaaaaaaaaaaaaaa',
    };
    const off = { what: 'disarm', partition: 'house', revision: 1_204 } as const;
    const live = { what: 'live', digest: 'a'.repeat(64), revision: 1_204 } as const;
    expect(AlarmProofInput.safeParse({ for: off }).success).toBe(true);
    expect(AlarmProofInput.safeParse({ for: { what: 'disarm', partition: 'house' } }).success).toBe(false);
    const text = alarmProofText(at, off, 'nonce-1');
    expect(text).toBe(
      '["whombat-home-alarm/1","12D3KooWbox","12D3KooWapp","c2Vzc2lvbg","hp_annaaaaaaaaaaaaaaaaaaa","nonce-1","disarm","house",1204]',
    );
    // Both sides test this vector: the challenge is its SHA-256, base64url without padding.
    expect(createHash('sha256').update(text, 'utf8').digest('base64url')).toBe(
      'CXrjGGJ5g905_WtswDghgKnQpcgacUA2DWkd-wL4Rmw',
    );
    const others = [
      alarmProofText({ ...at, person: 'hp_bramaaaaaaaaaaaaaaaaaaa' }, off, 'nonce-1'),
      alarmProofText({ ...at, session: 'b3RoZXI' }, off, 'nonce-1'),
      alarmProofText({ ...at, app: '12D3KooWother' }, off, 'nonce-1'),
      alarmProofText({ ...at, box: '12D3KooWother' }, off, 'nonce-1'),
      alarmProofText(at, { ...off, revision: 1_205 }, 'nonce-1'),
      alarmProofText(at, { ...off, partition: 'garage' }, 'nonce-1'),
      alarmProofText(at, live, 'nonce-1'),
      alarmProofText(at, off, 'nonce-2'),
    ];
    expect(new Set([text, ...others]).size).toBe(others.length + 1);
  });

  it('names every reason a step or going live is refused, and no other', () => {
    const at = (why: string) => ({ status: 'refused', why, revision: 3 });
    for (const why of ALARM_EVIDENCE_REFUSALS)
      expect(HOME_CALLS['alarm.evidence'].output.safeParse(at(why)).success, why).toBe(true);
    for (const why of ALARM_LIVE_REFUSALS)
      expect(HOME_CALLS['alarm.live'].output.safeParse(at(why)).success, why).toBe(true);
    expect(HOME_CALLS['alarm.evidence'].output.safeParse(at('passkey_failed')).success).toBe(false);
    expect(HOME_CALLS['alarm.live'].output.safeParse(at('too_soon')).success).toBe(false);
  });

  it('counts the steps on the card as the list of steps does: the home’s own, without the release or the approval', () => {
    const {
      you: _you,
      needed: _needed,
      ...base
    } = HERON_LIEKE_STATUS as unknown as Extract<AlarmStatusOutput, { status: 'alarm' }>;
    const checks = ALARM_LIVE_CALL_EXAMPLES['alarm.checks'].output as unknown as AlarmChecks;
    const left = alarmStepsLeft(checks);
    const GAP = {
      setup: 'setup_check',
      walk: 'walk_test',
      alerts: 'alert_test',
      handback: 'handback_rehearsal',
      sirens: 'siren_test',
      review: 'security_review',
    } as const;
    const missing = [
      ...left.map((s) => GAP[s]),
      'owner_enable',
      'release_not_cleared',
      'outputs_disconnected',
    ];
    const s = alarmStatusFor(
      {
        ...base,
        reach: { link: true, people: 1, of: 1 },
        gaps: {
          digest: 'a'.repeat(64),
          engine: 'local-alarm/2',
          missing,
          walkTestPending: [],
          peopleGone: [],
        },
      } as never,
      [],
      { person: 'hp_annaaaaaaaaaaaaaaaaaaa', role: 'owner' } as never,
    );
    expect(s.needed.filter((n) => n.need === 'steps')).toEqual(
      left.length > 0 ? [expect.objectContaining({ need: 'steps', left: left.length })] : [],
    );
  });

  it('gives an older app a refusal, a problem and an opened alert in the words it has', () => {
    const refused: HomeCallOutput<'alarm.arm'> & { status: 'refused' } = {
      status: 'refused',
      why: 'not_ready',
      items: [
        { kind: 'zone', id: 'hall', problem: 'unconfirmed' },
        { kind: 'door', id: 'front-lock', problem: 'not_secured' },
      ],
      revision: 7,
    };
    expect(answerForMinor('alarm.arm', refused, 58)).toEqual({
      ...refused,
      items: [{ kind: 'zone', id: 'hall', problem: 'stale' }],
    });
    expect(answerForMinor('alarm.arm', refused, 59)).toEqual(refused);
    const opened = INCIDENT_ALERT_CALL_EXAMPLES['notify.alert.open'].output as never as {
      status: 'alert';
      alert: object;
    };
    const about = { ...opened, alert: { ...opened.alert, about: 'safety' } } as never;
    expect(answerForMinor('notify.alert.open', about, 59)).toEqual(about);
    expect(answerForMinor('notify.alert.open', about, 58)).toEqual({
      ...opened,
      alert: Object.fromEntries(Object.entries(opened.alert).filter(([k]) => k !== 'about')),
    });
  });

  it('knows the alarm’s and the detectors’ messages from a routine’s and from the home’s other notices', () => {
    expect(homeGuardPush({ kind: 'security', urgent: true })).toBe(true);
    expect(homeGuardPush({ kind: 'security', urgent: false })).toBe(false);
    expect(homeGuardPush({ kind: 'run', urgent: true })).toBe(false);
  });

  it('asks for leaving a zone out what it asks for disarming, and offers it nowhere else', () => {
    const status = AlarmStatusOutput.parse(HERON_LIVE_STATUS);
    if (status.status !== 'alarm') throw new Error('no alarm');
    const now = Date.parse(status.checked) + 1_000;
    const shown = (route: 'home_network' | 'whombat', remoteDisarm: boolean) =>
      alarmControls(
        {
          ...status,
          partitions: status.partitions.map((p) => ({
            ...p,
            remoteDisarm,
            phase: 'disarmed' as const,
            mode: null,
            deadline: null,
            sirenUntil: null,
            audible: false,
            bypassed: [],
          })),
          you: { ...status.you, disarm: status.partitions.map((p) => p.id) },
          zones: status.zones.map((z) => (z.type === 'day24' ? z : { ...z, bypassable: true })),
        },
        { role: 'owner', route },
        now,
      ).partitions.flatMap((p) => p.bypass).length > 0;
    expect(shown('home_network', false)).toBe(true);
    expect(shown('whombat', true)).toBe(true);
    expect(shown('whombat', false)).toBe(false);
  });

  it('acknowledges on a shared device with a code, which an older app can’t send', () => {
    const proof = { by: 'code', person: 'hp_aaaaaaaaaaaaaaaa', code: '481516' };
    for (const call of ['alarm.acknowledge', 'alarm.reset'] as const) {
      const input = { revision: 3, partition: 'house', proof };
      expect(readCall('home_box', call, input, 59, 60), call).toMatchObject({ ok: true });
      expect(readCall('home_box', call, input, 58, 60), call).toMatchObject({ ok: false });
      expect(readCall('home_box', call, { revision: 3, partition: 'house' }, 58, 60), call).toMatchObject({
        ok: true,
      });
    }
  });

  it('releases a lock or gate on a shared device with a code, which an older app can’t send', () => {
    const proof = { by: 'code', person: 'hp_aaaaaaaaaaaaaaaa', code: '481516' };
    for (const call of ['alarm.access.release', 'alarm.access.secure'] as const) {
      const plain = { revision: 3, access: 'front_lock' };
      expect(readCall('home_box', call, { ...plain, proof }, 59, 60), call).toMatchObject({ ok: true });
      expect(readCall('home_box', call, { ...plain, proof }, 58, 60), call).toMatchObject({ ok: false });
      expect(readCall('home_box', call, plain, 58, 60), call).toMatchObject({ ok: true });
    }
  });

  it('tells the owner of a live alarm that something it was checked with changed', () => {
    const live = AlarmStatusOutput.parse(HERON_LIVE_STATUS);
    if (live.status !== 'alarm' || !live.gaps) throw new Error('no live alarm');
    const steps = (missing: string[]) =>
      alarmNeeds({ ...live, gaps: { ...live.gaps, missing } } as never, 'owner').filter(
        (n) => n.need === 'steps',
      );
    expect(steps(['alert_test'])).toEqual([{ need: 'steps', left: 1 }]);
    expect(steps([])).toEqual([]);
  });

  it('says a routine didn’t run because the alarm rehearses, and to an older app that it wasn’t met', () => {
    const run = {
      run: 'rr_aaaaaaaaaaaaaaaa',
      at: '2026-12-22T21:00:00+01:00',
      because: {
        by: 'when',
        part: 'do',
        when: { on: 'alarm', partition: 'house', to: 'armed' },
        reading: null,
      },
      outcome: 'rehearsal',
      notMet: null,
    };
    expect(RunOutcome.safeParse('rehearsal').success).toBe(true);
    expect(runBefore259(run)).toMatchObject({
      outcome: 'not_met',
      because: { by: 'program', reason: 'alarm', figures: [] },
    });
    expect(
      runBefore259({ at: run.at, part: 'do', because: null, skip: { why: 'alarm_rehearsal' } }),
    ).toMatchObject({
      skip: { why: 'not_met', index: 0, reading: null },
    });
    const other = { ...run, because: { by: 'program', reason: 'sun', figures: [] }, outcome: 'done' };
    expect(runBefore259(other)).toBe(other);
  });
});
