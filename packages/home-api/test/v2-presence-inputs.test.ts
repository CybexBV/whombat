import { describe, expect, it } from 'vitest';
import {
  ALERT_PEOPLE,
  CALL_EXAMPLES,
  INCIDENT_ALERT_ANSWERS,
  PRESENCE_INPUT_REFS,
} from '../src/v2/examples.js';
import {
  HOME_PRESENCE_INPUTS_MINOR,
  PRESENCE_INPUTS_PER_PERSON_MAX,
  PresenceInputRef,
  PresenceInputRow,
  type PresenceInputsBox,
  PresenceInputsOutput,
  PresenceInputsSetInput,
  PresenceInputsSetOutput,
  presenceInputCounts,
  presenceInputsSetCheck,
} from '../src/v2/index.js';

const listed = CALL_EXAMPLES['presence.inputs'].output;
const [keypad, tracker] = listed.inputs;

const box = (over: Partial<PresenceInputsBox> = {}): PresenceInputsBox => ({
  revision: 3,
  sharing: true,
  inputs: [
    { ref: PRESENCE_INPUT_REFS.keypad, consent: 'given' },
    { ref: PRESENCE_INPUT_REFS.tracker, consent: 'pending' },
  ],
  ...over,
});
const set = (ref: string, consent: boolean, revision = 3) =>
  PresenceInputsSetInput.parse({ revision, ref, consent });

describe('Home API 2.30: consent to presence inputs', () => {
  it('comes with incident alerts', () => {
    expect(HOME_PRESENCE_INPUTS_MINOR).toBe(30);
  });

  it('names each input by an opaque ref, never its topic, path or secret', () => {
    expect(PresenceInputRef.safeParse(PRESENCE_INPUT_REFS.keypad).success).toBe(true);
    for (const forged of [
      'net/tracker/phone-a',
      '/api/webhook/door_keypad_b',
      'A'.repeat(43),
      'pi_short',
      `pi_${'a'.repeat(23)}`,
      `pi_${'a'.repeat(21)}=`,
    ])
      expect(PresenceInputRef.safeParse(forged).success, forged).toBe(false);
    for (const extra of [
      { topic: 'net/tracker/phone-a' },
      { path: '/api/webhook/door_keypad_b' },
      { secret: 'x'.repeat(43) },
      { person: ALERT_PEOPLE.joris },
      { payload: 'home' },
    ])
      expect(PresenceInputRow.safeParse({ ...keypad, ...extra }).success, JSON.stringify(extra)).toBe(false);
  });

  it('counts an input only with the person’s own yes while they share, and starts pending', () => {
    expect(PresenceInputsOutput.safeParse(listed).success).toBe(true);
    expect(PresenceInputRow.safeParse({ ...tracker, since: '2026-12-17T21:40:00+01:00' }).success).toBe(
      false,
    );
    expect(PresenceInputRow.safeParse({ ...keypad, since: null }).success).toBe(false);
    expect(PresenceInputRow.safeParse({ ...tracker, counts: true }).success).toBe(false);
    // Not sharing: nothing counts, not even a given input.
    expect(PresenceInputsOutput.safeParse({ ...listed, sharing: false }).success).toBe(false);
    expect(
      PresenceInputsOutput.safeParse({
        ...listed,
        sharing: false,
        inputs: [{ ...keypad, counts: false }, tracker],
      }).success,
    ).toBe(true);
    expect(PresenceInputsOutput.safeParse({ ...listed, inputs: [keypad, keypad] }).success).toBe(false);
    const many = Array.from({ length: PRESENCE_INPUTS_PER_PERSON_MAX + 1 }, (_, i) => ({
      ...tracker,
      ref: `pi_${String(i).padStart(22, 'a')}`,
    }));
    expect(PresenceInputsOutput.safeParse({ ...listed, inputs: many }).success).toBe(false);
    expect(presenceInputCounts({ consent: 'given' }, true)).toBe(true);
    for (const [row, sharing] of [
      [{ consent: 'given' }, false],
      [{ consent: 'pending' }, true],
      [{ consent: 'revoked' }, true],
      [null, true],
    ] as const)
      expect(presenceInputCounts(row, sharing), JSON.stringify(row)).toBe(false);
  });

  it('refuses a stale revision first, so an old or replayed change does nothing', () => {
    // Whatever the ref, even one that isn't theirs: the answer says only that the view is old.
    expect(presenceInputsSetCheck(set(PRESENCE_INPUT_REFS.tracker, false, 2), box())).toEqual({
      do: 'refuse',
      why: 'stale',
    });
    expect(presenceInputsSetCheck(set(`pi_${'z'.repeat(22)}`, true, 4), box())).toEqual({
      do: 'refuse',
      why: 'stale',
    });
    // The same change again after a lost answer names the old revision: stale, nothing changes twice.
    const first = presenceInputsSetCheck(set(PRESENCE_INPUT_REFS.tracker, false), box());
    expect(first).toEqual({ do: 'change', to: 'revoked' });
    const after = box({
      revision: 4,
      inputs: [
        { ref: PRESENCE_INPUT_REFS.keypad, consent: 'given' },
        { ref: PRESENCE_INPUT_REFS.tracker, consent: 'revoked' },
      ],
    });
    expect(presenceInputsSetCheck(set(PRESENCE_INPUT_REFS.tracker, false), after)).toEqual({
      do: 'refuse',
      why: 'stale',
    });
    expect(PresenceInputsSetOutput.parse(INCIDENT_ALERT_ANSWERS.stale)).toEqual({
      status: 'refused',
      why: 'stale',
      revision: 5,
    });
  });

  it('answers the same for a ref that is gone, never was or is someone else’s', () => {
    const someoneElses = `pi_${'b'.repeat(22)}`;
    expect(presenceInputsSetCheck(set(someoneElses, true), box())).toEqual({
      do: 'refuse',
      why: 'unknown_ref',
    });
    expect(presenceInputsSetCheck(set(PRESENCE_INPUT_REFS.tracker, true), box({ inputs: [] }))).toEqual({
      do: 'refuse',
      why: 'unknown_ref',
    });
  });

  it('takes a yes only while they share, and a no always', () => {
    expect(presenceInputsSetCheck(set(PRESENCE_INPUT_REFS.tracker, true), box({ sharing: false }))).toEqual({
      do: 'refuse',
      why: 'not_sharing',
    });
    expect(presenceInputsSetCheck(set(PRESENCE_INPUT_REFS.keypad, false), box({ sharing: false }))).toEqual({
      do: 'change',
      to: 'revoked',
    });
    expect(presenceInputsSetCheck(set(PRESENCE_INPUT_REFS.tracker, true), box())).toEqual({
      do: 'change',
      to: 'given',
    });
    expect(presenceInputsSetCheck(set(PRESENCE_INPUT_REFS.keypad, true), box())).toEqual({ do: 'keep' });
  });

  it('takes no answer for someone else, and no binding detail in', () => {
    const input = CALL_EXAMPLES['presence.inputs.set'].input;
    for (const extra of [
      { person: ALERT_PEOPLE.joris },
      { topic: 'net/tracker/phone-a' },
      { freshSeconds: 60 },
    ])
      expect(PresenceInputsSetInput.safeParse({ ...input, ...extra }).success, JSON.stringify(extra)).toBe(
        false,
      );
    expect(PresenceInputsSetOutput.safeParse(CALL_EXAMPLES['presence.inputs.set'].output).success).toBe(true);
  });
});
