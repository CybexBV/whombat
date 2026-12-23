import { describe, expect, it } from 'vitest';
import { ASSISTANT_CHOICE_EXAMPLES } from '../src/v2/assistant-choice-examples.js';
import { BRING_EXAMPLES, BRING_VECTOR, CONNECTION_LOCK_EXAMPLES } from '../src/v2/bring-along-examples.js';
import {
  type AssistantChoiceSet,
  answerForMinor,
  assistantChoiceAnswers,
  assistantChoiceKept,
  assistantChoiceWithBring,
  ConnectionLogin,
  ConnectionsSetupInput,
  ConnectionsSetupOutput,
  ConnectorFamily,
  connectionLockText,
  DiscoveryList,
  HOME_CALLS,
  type HomeCallOutput,
  sameAssistantChoice,
  TypedLogin,
} from '../src/v2/index.js';

const BELOW = 61;
const { lock, sealed, login } = BRING_VECTOR;

describe('a login sealed to a draft', () => {
  it('fits signIn, and holds a login a person could have typed', () => {
    expect(ConnectionsSetupInput.parse(CONNECTION_LOCK_EXAMPLES.lock.input).action).toBe('lock');
    expect(ConnectionsSetupOutput.parse(CONNECTION_LOCK_EXAMPLES.lock.output).status).toBe('lock');
    expect(ConnectionsSetupInput.parse(CONNECTION_LOCK_EXAMPLES.signIn).action).toBe('signIn');
    expect(TypedLogin.safeParse(login).success).toBe(true);
    // A seal never holds another seal, nor the word that keeps the login a box already has.
    expect(TypedLogin.safeParse(sealed).success).toBe(false);
    expect(ConnectionLogin.safeParse({ kind: 'keep' }).success).toBe(true);
    expect(TypedLogin.safeParse({ kind: 'keep' }).success).toBe(false);
  });

  it('signs every field, each on a line of its own', () => {
    const text = connectionLockText(lock);
    expect(text.split('\n')).toEqual([
      'whombat-home-lock/1',
      lock.lock,
      lock.box,
      lock.family,
      lock.address,
      lock.certificate,
      lock.key,
      lock.until,
    ]);
    expect(connectionLockText({ ...lock, certificate: null })).not.toBe(text);
  });

  it('is the Whombat’s own to hand over, for its owner', () => {
    for (const call of ['bring.candidates', 'bring.begin', 'bring.handOver'] as const)
      expect(HOME_CALLS[call]).toMatchObject({ answeredBy: 'whombat', whombatOwner: true, since: 62 });
  });
});

describe('the yes to it', () => {
  it('always asks for a touch', () => {
    const begun = BRING_EXAMPLES.begin.output;
    expect(HOME_CALLS['bring.begin'].output.safeParse(begun).success).toBe(true);
    expect(HOME_CALLS['bring.begin'].output.safeParse({ ...begun, passkey: null }).success).toBe(false);
  });
});

describe('what an app below 2.62 hears', () => {
  it('loses only the new fields', () => {
    const item = {
      id: 'unifi:1c0b8b000001',
      category: 'unsupported',
      maker: null,
      brand: 'unifi',
      name: 'Gateway',
      model: null,
      address: '192.168.20.1',
      port: null,
      via: 'dhcp',
      hardwareId: null,
      state: 'new',
      deviceKind: null,
      needs: null,
      sleeps: false,
      generation: null,
      seenAt: '2026-12-22T15:00:00+01:00',
      existingDevice: null,
      support: 'none',
    } as const;
    const list = DiscoveryList.parse({
      scanning: false,
      lastScanAt: null,
      shellyPushUrl: null,
      items: [{ ...item, family: 'c-unifi-protect', fit: 'maybe' }],
      next: null,
      networks: ['192.168.20.0/24'],
    }) as HomeCallOutput<'discovery'>;
    expect(answerForMinor('discovery', list, 62)).toEqual(list);
    const { networks: _networks, ...rest } = list;
    expect(answerForMinor('discovery', list, BELOW)).toEqual({ ...rest, items: [item] });

    const chosen = ASSISTANT_CHOICE_EXAMPLES.pick.output as HomeCallOutput<'assistant.choice'>;
    if (chosen.choice.kind !== 'chosen') throw new Error('expected a chosen Whombat');
    const withBring = {
      ...chosen,
      choice: { ...chosen.choice, bring: { on: true, handled: ['con_victron'] } },
    };
    expect(HOME_CALLS['assistant.choice'].output.safeParse(withBring).success).toBe(true);
    expect(answerForMinor('assistant.choice', withBring, BELOW)).toEqual(chosen);
    expect(ConnectorFamily.shape.tried.safeParse('real').success).toBe(true);
  });
});

describe('what a choice remembers', () => {
  const { pin, rights } = (ASSISTANT_CHOICE_EXAMPLES.pick.input as { choice: AssistantChoiceSet })
    .choice as Extract<AssistantChoiceSet, { kind: 'chosen' }>;
  const sent: AssistantChoiceSet = { kind: 'chosen', pin, rights };
  const bring = { on: true, handled: ['con_unifi-protect', 'con_victron'] };
  const held = assistantChoiceKept({ ...sent, bring }, '2026-12-22T15:00:00+01:00');

  it('keeps what came along when an app that doesn’t know it writes the same Whombat', () => {
    expect(assistantChoiceWithBring(sent, held)).toEqual({ ...sent, bring });
    const other = { ...sent, pin: { ...pin, account: 'acc_somebody-else' } };
    expect(assistantChoiceWithBring(other, held)).toEqual(other);
    expect(assistantChoiceWithBring({ ...sent, bring: { on: false, handled: [] } }, held)).toMatchObject({
      bring: { on: false },
    });
    expect(assistantChoiceWithBring({ kind: 'off' }, held)).toEqual({ kind: 'off' });
  });

  it('answers such a write with what it kept', () => {
    expect(sameAssistantChoice(sent, held)).toBe(true);
    expect(sameAssistantChoice({ ...sent, bring: { on: true, handled: [] } }, held)).toBe(false);
    expect(
      assistantChoiceAnswers(
        { action: 'set', revision: null, choice: sent },
        { status: 'choice', revision: 'a'.repeat(32), choice: held },
      ),
    ).toBe(true);
  });
});
