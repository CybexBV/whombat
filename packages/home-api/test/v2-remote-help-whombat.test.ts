/**
 * Home API 2.7's remote help against Whombat's own: the words and limits the Home API copies are `@whombat/core/domain`'s,
 * and its shapes read as `@whombat/protocol/session`'s, so the apps map them one to one. Whombat's only: the Home box's
 * copy of this package has neither.
 */
import {
  displayTextRe,
  HELP_CODE_RE,
  REMOTE_HELP_DURATIONS,
  REMOTE_HELP_LEVELS,
  REMOTE_HELP_LIMITS,
  REMOTE_HELP_LOOK_COMMANDS,
  REMOTE_HELP_REFUSALS,
  REMOTE_HELP_STEP_KINDS,
  REMOTE_HELP_UNIT_RE,
  REMOTE_HELP_WORDS,
} from '@whombat/core/domain';
import {
  PASSKEY_REMOTE_HELP_PURPOSE,
  passkeyRemoteHelpChallengeBase64url,
  REMOTE_HELP_CONFIRM_TTL_S,
  REMOTE_HELP_STEP_SECONDS_MAX,
  RemoteHelpConfirmBeginOutput,
  RemoteHelpStartInput,
  RemoteHelpState,
  RemoteHelpVisit,
} from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, HOME_BOX, REMOTE_HELP_STATES, REMOTE_HELP_TOUCH } from '../src/v2/examples.js';
import {
  HOME_REMOTE_HELP_CODE_RE,
  HOME_REMOTE_HELP_CONFIRM_TTL_S,
  HOME_REMOTE_HELP_DURATIONS,
  HOME_REMOTE_HELP_LEVELS,
  HOME_REMOTE_HELP_LIMITS,
  HOME_REMOTE_HELP_LOOK_COMMANDS,
  HOME_REMOTE_HELP_PROBLEMS,
  HOME_REMOTE_HELP_REFUSALS,
  HOME_REMOTE_HELP_STEP_KINDS,
  HOME_REMOTE_HELP_STEP_SECONDS_MAX,
  HOME_REMOTE_HELP_UNIT_RE,
  HomeRemoteHelpWho,
} from '../src/v2/index.js';

describe('Home API 2.7’s remote help is Whombat’s', () => {
  it('copies Whombat’s words and limits exactly', () => {
    expect(HOME_REMOTE_HELP_LEVELS).toEqual(REMOTE_HELP_LEVELS);
    expect(HOME_REMOTE_HELP_DURATIONS).toEqual(REMOTE_HELP_DURATIONS);
    expect(HOME_REMOTE_HELP_LOOK_COMMANDS).toEqual(REMOTE_HELP_LOOK_COMMANDS);
    expect(HOME_REMOTE_HELP_STEP_KINDS).toEqual(REMOTE_HELP_STEP_KINDS);
    expect(HOME_REMOTE_HELP_REFUSALS).toEqual(REMOTE_HELP_REFUSALS);
    expect(HOME_REMOTE_HELP_LIMITS).toEqual(REMOTE_HELP_LIMITS);
    expect(HOME_REMOTE_HELP_CODE_RE.source).toBe(HELP_CODE_RE.source);
    expect(HOME_REMOTE_HELP_UNIT_RE.source).toBe(REMOTE_HELP_UNIT_RE.source);
    expect(HOME_REMOTE_HELP_STEP_SECONDS_MAX).toBe(REMOTE_HELP_STEP_SECONDS_MAX);
    expect(HOME_REMOTE_HELP_CONFIRM_TTL_S).toBe(REMOTE_HELP_CONFIRM_TTL_S);
    const who = displayTextRe(1, REMOTE_HELP_LIMITS.nameChars);
    for (const name of ['Whombat support', 'Ünïcødé 支持', '', 'a'.repeat(41), 'two\nlines', 'tab\there'])
      expect(HomeRemoteHelpWho.safeParse(name).success, name).toBe(who.test(name));
  });

  it('refuses with every word Whombat’s apps say of a refusal, and its own for the Link', () => {
    for (const code of Object.keys(REMOTE_HELP_WORDS.refusals))
      expect(HOME_REMOTE_HELP_PROBLEMS, code).toContain(code);
    expect(HOME_REMOTE_HELP_PROBLEMS).toContain('passkey_required');
    expect(HOME_REMOTE_HELP_PROBLEMS).toContain('link_off');
  });

  it('asks for a touch over Whombat’s remote help challenge, naming the Home box', () => {
    expect(PASSKEY_REMOTE_HELP_PURPOSE).toBe('whombat-remote-help/1');
    expect(REMOTE_HELP_TOUCH.endpoint).toBe(HOME_BOX.key);
    const { challenge, ...input } = REMOTE_HELP_TOUCH;
    expect(passkeyRemoteHelpChallengeBase64url(input)).toBe(challenge);
    const begin = CALL_EXAMPLES['remoteHelp.confirmBegin'];
    expect(begin.output.nonce).toBe(REMOTE_HELP_TOUCH.nonce);
    expect(begin.output.options.challenge).toBe(challenge);
    expect(begin.input).toMatchObject({ level: input.level, duration: input.duration });
  });

  it('reads as Whombat’s shapes, but for who granted it and the own Link', () => {
    expect(RemoteHelpConfirmBeginOutput.parse(CALL_EXAMPLES['remoteHelp.confirmBegin'].output)).toEqual(
      CALL_EXAMPLES['remoteHelp.confirmBegin'].output,
    );
    const { rpId: _rpId, ...begin } = CALL_EXAMPLES['remoteHelp.confirmBegin'].input;
    expect(
      RemoteHelpStartInput.safeParse({ ...begin, passkey: CALL_EXAMPLES['remoteHelp.start'].input.passkey })
        .success,
    ).toBe(true);
    for (const visit of CALL_EXAMPLES['remoteHelp.visits'].output.visits)
      expect(RemoteHelpVisit.parse(visit)).toEqual(visit);
    for (const [name, { link: _link, ...state }] of Object.entries(REMOTE_HELP_STATES)) {
      const grant = state.grant && {
        ...state.grant,
        grantedBy: { accountId: 'acc_mara', name: state.grant.grantedBy.name },
      };
      expect(RemoteHelpState.safeParse({ ...state, grant }).success, name).toBe(true);
    }
  });
});
