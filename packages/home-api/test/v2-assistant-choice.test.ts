import { describe, expect, it } from 'vitest';
import {
  ASSISTANT_CHOICE_EXAMPLES,
  ASSISTANT_CHOICE_REFS,
  ASSISTANT_CHOICE_REFUSED,
  CALL_EXAMPLES,
} from '../src/v2/examples.js';
import { answerForMinor } from '../src/v2/for-minor.js';
import {
  ASSISTANT_CHOICE_CALL_NAMES,
  ASSISTANT_CHOICE_ROLES,
  ASSISTANT_HOST_CALL_NAMES,
  AssistantChoiceInput,
  AssistantChoiceOutput,
  type AssistantChoiceSetInput,
  AssistantPin,
  askerRefusal,
  assistantChoiceAnswers,
  assistantChoiceKept,
  assistantChoiceSetCheck,
  assistantChoiceSettled,
  assistantChoiceWhere,
  HOME_API,
  HOME_ASSISTANT_CHOICE_MINOR,
  HOME_CALL_NAMES,
  HOME_CALLS,
  homeAnswerOutput,
  readCall,
  sameAssistantChoice,
} from '../src/v2/index.js';

const CALL = 'assistant.choice';
const AT = HOME_ASSISTANT_CHOICE_MINOR;
const BEFORE = AT - 1;
const examples = Object.values(ASSISTANT_CHOICE_EXAMPLES);
const PICK = ASSISTANT_CHOICE_EXAMPLES.pick;

describe('Home API 2.47: the assistant each owner and admin chose', () => {
  it('carries Home’s automation safety check only to an app that knows it', () => {
    const page = CALL_EXAMPLES.device.output;
    const checked = homeAnswerOutput('device', {
      ...page,
      device: { ...page.device, kind: 'blind' },
      assistantRule: true,
    });
    expect(answerForMinor('device', checked, AT).assistantRule).toBe(true);
    expect(answerForMinor('device', checked, BEFORE)).not.toHaveProperty('assistantRule');
    expect(homeAnswerOutput('device', page)).not.toHaveProperty('assistantRule');
  });

  it('is 2.47, beside the assistant on the Home box, and an owner’s or admin’s own', () => {
    expect(AT).toBe(47);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(AT);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === AT).sort()).toEqual(
      [
        ...ASSISTANT_CHOICE_CALL_NAMES,
        ...ASSISTANT_HOST_CALL_NAMES,
        'knx.mapping',
        'presence.live',
        'presence.location',
        'connectors.directory',
        'connectors.guide',
      ].sort(),
    );
    expect(CALL_EXAMPLES[CALL]).toBe(ASSISTANT_CHOICE_EXAMPLES.read);
    expect(HOME_CALLS[CALL]).toMatchObject({
      answeredBy: 'home_box',
      need: 'admin',
      screens: false,
      agents: false,
      whombatOwner: false,
      changes: 'people',
    });
    const read = { action: 'read' } as const;
    expect(askerRefusal(CALL, { who: 'person', role: 'member' }, read)).toEqual({
      code: 'not_allowed',
      need: 'admin',
    });
    for (const role of ASSISTANT_CHOICE_ROLES)
      expect(askerRefusal(CALL, { who: 'person', role }, PICK.input)).toBeNull();
    // Never a linked Whombat's assistant or screen, whoever's link it is.
    expect(askerRefusal(CALL, { who: 'agent', role: 'owner', jobs: ['agents'] }, read)).not.toBeNull();
    expect(askerRefusal(CALL, { who: 'screen', jobs: ['screens'] }, read)).not.toBeNull();
  });

  it('is unknown to an older app, an older Home box and a Whombat', () => {
    for (const { input } of examples) {
      expect(readCall('home_box', CALL, input, BEFORE, AT)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: CALL },
      });
      expect(readCall('home_box', CALL, input, AT, BEFORE).ok).toBe(false);
      expect(readCall('whombat', CALL, input, AT, AT).ok).toBe(false);
      expect(readCall('home_box', CALL, input, AT, AT).ok).toBe(true);
    }
  });

  it('keeps the choice on the Home box from 2.47 for owners and admins, and on the device otherwise', () => {
    expect(assistantChoiceWhere(AT, 'owner')).toBe('home');
    expect(assistantChoiceWhere(AT + 3, 'admin')).toBe('home');
    expect(assistantChoiceWhere(AT, 'member')).toBe('device');
    expect(assistantChoiceWhere(BEFORE, 'owner')).toBe('device');
    expect(assistantChoiceWhere(Number.NaN, 'owner')).toBe('device');
  });

  it('answers every example as the contract says, each to its own input', () => {
    for (const { input, output } of examples) {
      const parsedIn = AssistantChoiceInput.parse(input);
      const parsedOut = homeAnswerOutput(CALL, output);
      expect(parsedOut).toEqual(output);
      expect(assistantChoiceAnswers(parsedIn, parsedOut)).toBe(true);
    }
    const pick = AssistantChoiceInput.parse(PICK.input) as AssistantChoiceSetInput;
    const stale = AssistantChoiceOutput.parse(ASSISTANT_CHOICE_EXAMPLES.stale.output);
    // A read is answered with the choice, never `stale`; a write with the choice it sent, under a new revision.
    expect(assistantChoiceAnswers({ action: 'read' }, stale)).toBe(false);
    expect(
      assistantChoiceAnswers(pick, AssistantChoiceOutput.parse(ASSISTANT_CHOICE_EXAMPLES.off.output)),
    ).toBe(false);
    expect(
      assistantChoiceAnswers(pick, { status: 'choice', revision: null, choice: { kind: 'unset' } }),
    ).toBe(false);
    expect(assistantChoiceAnswers({ ...pick, revision: ASSISTANT_CHOICE_REFS.off }, stale)).toBe(false);
  });

  it('refuses every input the examples refuse', () => {
    for (const { input, why } of ASSISTANT_CHOICE_REFUSED) {
      const read = readCall('home_box', CALL, input, AT, AT);
      expect(read.ok, why).toBe(false);
      if (!read.ok) expect(read.error.code, why).toBe('invalid_input');
    }
  });

  it('has a revision for everything written, and only nothing written goes without', () => {
    const chosen = ASSISTANT_CHOICE_EXAMPLES.read.output;
    expect(AssistantChoiceOutput.safeParse({ ...chosen, revision: null }).success).toBe(false);
    expect(
      AssistantChoiceOutput.safeParse({ status: 'choice', revision: null, choice: { kind: 'off', at: null } })
        .success,
    ).toBe(false);
    expect(AssistantChoiceOutput.safeParse(ASSISTANT_CHOICE_EXAMPLES.nothing.output).success).toBe(true);
    expect(AssistantChoiceOutput.safeParse(ASSISTANT_CHOICE_EXAMPLES.manual.output).success).toBe(true);
  });

  it('writes only over the revision the app read, and knows a lost answer’s write when it reads it back', () => {
    expect(assistantChoiceSetCheck({ revision: null }, null)).toBe('write');
    expect(
      assistantChoiceSetCheck({ revision: ASSISTANT_CHOICE_REFS.picked }, ASSISTANT_CHOICE_REFS.picked),
    ).toBe('write');
    expect(assistantChoiceSetCheck({ revision: null }, ASSISTANT_CHOICE_REFS.picked)).toBe('stale');
    expect(assistantChoiceSetCheck({ revision: ASSISTANT_CHOICE_REFS.picked }, null)).toBe('stale');

    const pick = AssistantChoiceInput.parse(PICK.input) as AssistantChoiceSetInput;
    const kept = assistantChoiceKept(pick.choice, '2026-12-19T10:00:00+01:00');
    expect(kept).toEqual(PICK.output.choice);
    expect(assistantChoiceKept({ kind: 'unset' }, '2026-12-19T10:00:00+01:00')).toEqual({ kind: 'unset' });
    // Sent again after its answer was lost: the Home box holds it already, under the revision it made then.
    const again = { status: 'stale', revision: ASSISTANT_CHOICE_REFS.picked, choice: kept } as const;
    expect(assistantChoiceSettled(pick, again)).toBe(true);
    expect(
      assistantChoiceSettled(pick, AssistantChoiceOutput.parse(ASSISTANT_CHOICE_EXAMPLES.stale.output)),
    ).toBe(false);
    // Another assistant at the same Whombat, or other rights, is another choice.
    expect(
      sameAssistantChoice(kept, {
        kind: 'chosen',
        pin: { ...PICK.input.choice.pin, assistant: 'prn_other' },
        rights: PICK.input.choice.rights,
      }),
    ).toBe(false);
    expect(
      sameAssistantChoice(kept, {
        kind: 'chosen',
        pin: PICK.input.choice.pin,
        rights: { read: true, suggest: false, control: false },
      }),
    ).toBe(false);
  });

  it('pins a Whombat by ids and names only', () => {
    expect(Object.keys(AssistantPin.shape).sort()).toEqual(
      ['account', 'appliance', 'assistant', 'assistantName', 'device', 'name'].sort(),
    );
    const pin = PICK.input.choice.pin;
    expect(AssistantPin.safeParse({ ...pin, assistantName: null }).success).toBe(true);
    expect(AssistantPin.safeParse({ ...pin, account: 'prn_dusty' }).success).toBe(false);
    expect(AssistantPin.safeParse({ ...pin, assistant: 'acc_mara' }).success).toBe(false);
    expect(AssistantPin.safeParse({ ...pin, name: 'x'.repeat(81) }).success).toBe(false);
    expect(AssistantPin.safeParse({ ...pin, name: 'Office · upstairs' }).success).toBe(true);
  });
});
