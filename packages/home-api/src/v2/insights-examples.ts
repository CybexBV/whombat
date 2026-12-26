/** Linden Lane's checks, charging plan and one local voice request. */
const at = '2026-12-12T14:00:00+01:00';
const since = '2026-12-12T12:00:00+01:00';
const id = 'iKAv2r6ve3HEYJp4_Mn-Bw';

export const INSIGHTS_CALL_EXAMPLES = {
  'health.doctor': {
    input: { language: 'en' },
    output: {
      checkedAt: at,
      stale: false,
      truncated: false,
      incidents: [
        {
          id: '874adf907741b39ccdc37c8232420b86',
          status: 'open',
          title: 'The weather station stopped reporting',
          explanation: 'It may have lost power or its connection.',
          since,
          lastSeen: at,
          occurrences: 1,
          evidence: ['No reading for two hours.'],
          affected: ['Garden weather station'],
          steps: ['Check the power and the connection.'],
          verification: 'Look for a new temperature reading.',
        },
      ],
    },
  },
  'energy.warmup': {
    input: { language: 'en', room: 'living room', targetC: 21, by: '07:00' },
    output: {
      state: 'planned',
      message: 'Living room, 21 °C by 07:00. Start around 05:45. This is an estimate. Nothing changed.',
    },
  },
  'energy.plan': {
    input: { language: 'en' },
    output: {
      asOf: at,
      dispatch: { enabled: false, revision: '1.0' },
      until: '2026-12-13T14:00:00+01:00',
      state: 'ready',
      baselineEur: 5.2,
      plannedEur: 4.1,
      reasons: ['The car can wait until electricity costs less.'],
      periods: [
        {
          start: '2026-12-13T02:00:00+01:00',
          end: '2026-12-13T04:00:00+01:00',
          kind: 'ev',
          action: 'charge',
          powerW: 3600,
          reason: 'These hours cost the least before departure.',
        },
      ],
    },
  },
  'energy.plan.use': {
    input: { enabled: true, revision: '1.0' },
    output: { enabled: true, revision: '1.1' },
  },
  'voice.listen': { input: { op: 'status' }, output: { state: 'ready' } },
} as const;

export const VOICE_LISTEN_EXAMPLES = {
  status: INSIGHTS_CALL_EXAMPLES['voice.listen'],
  begin: { input: { op: 'begin', language: 'nl' }, output: { state: 'recording', id, next: 0 } },
  // Two silent samples stand in for the audio.
  chunk: {
    input: { op: 'chunk', id, index: 0, data: 'AAAAAA==' },
    output: { state: 'recording', id, next: 1 },
  },
  finish: { input: { op: 'finish', id }, output: { state: 'working', id } },
  poll: { input: { op: 'poll', id }, output: { state: 'heard', text: 'Welke lampen staan aan?' } },
  cancel: { input: { op: 'cancel', id }, output: { state: 'cancelled' } },
} as const;

export const INSIGHTS_REFUSED = [
  { call: 'health.doctor', input: { language: 'en', role: 'owner' }, why: 'the session decides the role' },
  { call: 'energy.plan.use', input: { enabled: true }, why: 'needs a current setup revision' },
  { call: 'energy.plan', input: { language: 'nl', apply: true }, why: 'a plan is read only' },
  {
    call: 'voice.listen',
    input: { op: 'chunk', id, index: 0, data: 'AA==' },
    why: 'a sample takes two bytes',
  },
] as const;
