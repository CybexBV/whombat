import type { HomeCallInput } from './calls.js';
import type { IncidentCheck } from './prevention.js';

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

/** One local example in the app pilot and demo box. A session can spend a preview only once. */
export function createPreventionExample() {
  let ticket: { session: symbol | object; due: number; review: boolean } | undefined;
  let check: IncidentCheck | undefined;
  const event = PREVENTION_CALL_EXAMPLES['rules.explain'].output.events[0];
  return {
    explain(input: HomeCallInput<'rules.explain'>, session: symbol | object, owner: boolean, now: number) {
      const nl = input.language === 'nl';
      if (
        !/^(?:reading lamp|bedroom(?: lights?)?|licht in de slaapkamer|slaapkamer(?:lamp)?)$/i.test(
          input.subject,
        ) ||
        (input.at && input.at !== '03:00') ||
        input.wanted === 'off'
      )
        return {
          limited: false,
          message: nl ? 'Geen passend verzoek gevonden.' : 'No matching request.',
          events: [],
        };
      if (owner) ticket = { session, due: now + 120_000, review: false };
      return {
        limited: false,
        message: nl ? 'Eén passend verzoek.' : 'One matching request.',
        events: [
          {
            at: event.at,
            title: event.title,
            details: nl
              ? ['De bewegingsmelder startte de routine ‘Nachtlicht’.', 'De lamp bevestigde dat hij aanging.']
              : [...event.details],
            ...(owner ? { incident } : {}),
          },
        ],
      };
    },
    preview(input: HomeCallInput<'rules.prevention'>, session: symbol | object, now: number) {
      if (input.op === 'checks') return { state: 'checks', checks: check ? [check] : [] };
      if (
        !ticket ||
        ticket.session !== session ||
        ticket.due <= now ||
        ticket.review ||
        input.incident !== incident
      )
        return null;
      ticket = { session, due: now + 120_000, review: true };
      const out = PREVENTION_CALL_EXAMPLES['rules.prevention'].output;
      return {
        ...out,
        expires: new Date(ticket.due).toISOString(),
        message:
          input.language === 'nl'
            ? 'Laat ‘Nachtlicht’ elke dag tussen 02:30 en 03:30 niet starten.'
            : out.message,
      };
    },
    save(input: HomeCallInput<'rules.prevent'>, session: symbol | object, now: number) {
      if ('id' in input) {
        if (!check || input.id !== check.id) return null;
        if (input.op === 'recheck') return { state: 'checked', status: check.status };
        check = undefined;
        return { state: 'removed' };
      }
      if (
        !ticket ||
        ticket.session !== session ||
        ticket.due <= now ||
        !ticket.review ||
        input.review !== review
      )
        return null;
      ticket = undefined;
      const apply = input.op === 'apply';
      check = { id: incident, at: event.at, title: event.title, status: apply ? 'quiet' : 'recurs' };
      return { state: apply ? 'applied' : 'kept' };
    },
  };
}
