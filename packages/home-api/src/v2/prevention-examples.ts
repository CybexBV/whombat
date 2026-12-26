const incident = '3fbf87446ccf9df3a8b80075f8f98f38';
const review = '356b3348357a6143cc4da23131a15229';
export const PREVENTION_CALL_EXAMPLES = {
  'rules.explain': {
    input: { language: 'en', subject: 'Bedroom', at: '03:00', wanted: 'on' },
    output: {
      message: 'One matching request.',
      limited: false,
      events: [
        {
          at: '2026-12-12T02:00:00Z',
          title: '03:00 · Reading lamp',
          details: ['Bedroom motion triggered “Night light”.', 'The lamp confirmed on.'],
          incident,
        },
      ],
    },
  },
  'rules.prevention': {
    input: { op: 'preview', language: 'en', incident },
    output: {
      state: 'preview',
      message: 'Keep “Night light” quiet from 02:30 to 03:30 each day.',
      from: '02:30',
      to: '03:30',
      zone: 'Europe/Amsterdam',
      days: 6,
      before: 12,
      after: 10,
      blocked: 2,
      conflicts: 0,
      unknown: 0,
      incomplete: false,
      canApply: true,
      review,
      expires: '2026-12-12T06:02:00Z',
    },
  },
  'rules.prevent': { input: { op: 'keep', review }, output: { state: 'kept' } },
} as const;
export const PREVENTION_REFUSED = [
  {
    call: 'rules.explain',
    input: { language: 'en', subject: 'desk', at: '25:00', wanted: 'on' },
    why: 'invalid wall time',
  },
  {
    call: 'rules.prevention',
    input: { op: 'preview', language: 'nl', rule: 'desk' },
    why: 'needs the selected incident',
  },
  {
    call: 'rules.prevent',
    input: { op: 'apply', review, body: {} },
    why: 'a confirmation cannot change the proposal',
  },
] as const;
