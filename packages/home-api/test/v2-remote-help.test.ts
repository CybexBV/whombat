/** Home API 2.7: remote help on the Home box (`remote-help.ts`). Needs nothing but this package. */
import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  REMOTE_HELP_ERRORS,
  REMOTE_HELP_LIVE,
  REMOTE_HELP_NO_PASSKEY,
  REMOTE_HELP_STATES,
  REMOTE_HELP_VISIT,
} from '../src/v2/examples.js';
import {
  askerRefusal,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_DISCOVERY_MINOR,
  HOME_REMOTE_HELP_LIMITS,
  HOME_REMOTE_HELP_MINOR,
  HOME_REMOTE_HELP_TRANSCRIPT_SLICE_BYTES,
  HOME_REMOTE_HELP_VISITS_MAX,
  HomeError,
  HomeLiveMessage,
  HomeRemoteHelpConfirmBeginOutput,
  HomeRemoteHelpState,
  HomeRemoteHelpTranscriptSlice,
  HomeRemoteHelpVisit,
  HomeRemoteHelpVisits,
  homeRemoteHelpStateValid,
  homeRemoteHelpStepValid,
  liveForMinor,
  readCall,
} from '../src/v2/index.js';

const REMOTE_HELP_CALLS = [
  'remoteHelp',
  'remoteHelp.confirmBegin',
  'remoteHelp.start',
  'remoteHelp.stop',
  'remoteHelp.transcript',
  'remoteHelp.visits',
] as const;

const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;

describe('Home API 2.7: remote help', () => {
  it('is 2.7, after discovery, and its six calls are the owner’s on the Home box', () => {
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_REMOTE_HELP_MINOR);
    expect(HOME_REMOTE_HELP_MINOR).toBe(HOME_DISCOVERY_MINOR + 1);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_REMOTE_HELP_MINOR).sort()).toEqual([
      ...REMOTE_HELP_CALLS,
    ]);
    for (const name of REMOTE_HELP_CALLS) {
      expect(HOME_CALLS[name].answeredBy, name).toBe('home_box');
      expect(HOME_CALLS[name].screens || HOME_CALLS[name].agents, name).toBe(false);
      expect(askerRefusal(name, person('owner')), name).toBeNull();
      expect(askerRefusal(name, person('admin')), name).toEqual({ code: 'not_allowed', need: 'owner' });
      expect(askerRefusal(name, { who: 'agent', role: 'owner', jobs: ['agents'] })?.code, name).toBe(
        'not_allowed',
      );
    }
    const changing = REMOTE_HELP_CALLS.filter((n) => HOME_CALLS[n].changes !== 'nothing');
    expect(changing).toEqual(['remoteHelp.start', 'remoteHelp.stop']);
  });

  it('is unknown to an asker or a Home box below 2.7', () => {
    const older = HOME_REMOTE_HELP_MINOR - 1;
    for (const name of REMOTE_HELP_CALLS) {
      const input = CALL_EXAMPLES[name].input;
      expect(readCall('home_box', name, input, older, HOME_REMOTE_HELP_MINOR)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: name },
      });
      expect(readCall('home_box', name, input, HOME_REMOTE_HELP_MINOR, older).ok, name).toBe(false);
      expect(readCall('home_box', name, input, HOME_REMOTE_HELP_MINOR, HOME_REMOTE_HELP_MINOR).ok, name).toBe(
        true,
      );
    }
  });

  it('says whether the own Link is on, and keeps Whombat’s rules of a state', () => {
    for (const [name, state] of Object.entries(REMOTE_HELP_STATES)) {
      const parsed = HomeRemoteHelpState.parse(state);
      expect(homeRemoteHelpStateValid(parsed), name).toBe(true);
    }
    expect(HomeRemoteHelpState.parse(REMOTE_HELP_STATES.linkOff).link).toBe(false);
    const { link: _link, ...withoutLink } = REMOTE_HELP_STATES.off;
    expect(HomeRemoteHelpState.safeParse(withoutLink).success).toBe(false);
    // A grant names the Home box's person, never a Whombat account.
    const grant = REMOTE_HELP_STATES.on.grant;
    expect(
      HomeRemoteHelpState.safeParse({
        ...REMOTE_HELP_STATES.on,
        grant: { ...grant, grantedBy: { accountId: 'acc_x', name: grant.grantedBy.name } },
      }).success,
    ).toBe(false);
    const on = HomeRemoteHelpState.parse(REMOTE_HELP_STATES.on);
    expect(homeRemoteHelpStateValid({ ...on, helpCodeRequired: false })).toBe(false);
    if (on.grant)
      expect(homeRemoteHelpStateValid({ ...on, grant: { ...on.grant, until: null } })).toBe(false);
    expect(homeRemoteHelpStateValid({ ...on, available: false })).toBe(false);
    const off = HomeRemoteHelpState.parse(REMOTE_HELP_STATES.off);
    const someone = HomeRemoteHelpState.parse(REMOTE_HELP_STATES.connected).connected;
    expect(homeRemoteHelpStateValid({ ...off, connected: someone })).toBe(false);
  });

  it('gives a nonce only with its options, and nulls for a dialog', () => {
    expect(HomeRemoteHelpConfirmBeginOutput.safeParse(REMOTE_HELP_NO_PASSKEY).success).toBe(true);
    const begin = CALL_EXAMPLES['remoteHelp.confirmBegin'].output;
    expect(HomeRemoteHelpConfirmBeginOutput.safeParse(begin).success).toBe(true);
    expect(HomeRemoteHelpConfirmBeginOutput.safeParse({ ...begin, options: null }).success).toBe(false);
    expect(HomeRemoteHelpConfirmBeginOutput.safeParse({ ...begin, nonce: null }).success).toBe(false);
  });

  it('keeps the steps Whombat keeps, and an answer of visits within its bounds', () => {
    const visit = HomeRemoteHelpVisit.parse(REMOTE_HELP_VISIT);
    for (const step of visit.steps) expect(homeRemoteHelpStepValid(step), step.kind).toBe(true);
    expect(homeRemoteHelpStepValid({ at: visit.startedAt, kind: 'restart', units: [] })).toBe(false);
    expect(
      homeRemoteHelpStepValid({ at: visit.startedAt, kind: 'look', command: 'status', units: ['a'] }),
    ).toBe(false);
    expect(homeRemoteHelpStepValid({ at: visit.startedAt, kind: 'shell', seconds: 9, bytes: 1 })).toBe(false);
    const step = { at: visit.startedAt, kind: 'connected' } as const;
    const steps = (n: number) => Array.from({ length: n }, () => step);
    expect(
      HomeRemoteHelpVisit.safeParse({ ...visit, steps: steps(HOME_REMOTE_HELP_LIMITS.stepsShown) }).success,
    ).toBe(true);
    expect(
      HomeRemoteHelpVisit.safeParse({ ...visit, steps: steps(HOME_REMOTE_HELP_LIMITS.stepsShown + 1) })
        .success,
    ).toBe(false);
    const visits = (n: number) => ({ visits: Array.from({ length: n }, () => visit) });
    expect(HomeRemoteHelpVisits.safeParse(visits(HOME_REMOTE_HELP_VISITS_MAX)).success).toBe(true);
    expect(HomeRemoteHelpVisits.safeParse(visits(HOME_REMOTE_HELP_VISITS_MAX + 1)).success).toBe(false);
    // Who visits is a name on one line, never more than Whombat shows.
    expect(HomeRemoteHelpVisit.safeParse({ ...visit, who: 'a'.repeat(41) }).success).toBe(false);
    expect(HomeRemoteHelpVisit.safeParse({ ...visit, who: 'Support\nsomeone' }).success).toBe(false);
  });

  it('reads a command line in slices of at most 16 KiB of UTF-8, each saying where the next starts', () => {
    const max = HOME_REMOTE_HELP_TRANSCRIPT_SLICE_BYTES;
    const slice = (text: string, from: number, next: number | null, size: number) =>
      HomeRemoteHelpTranscriptSlice.safeParse({ text, from, next, size }).success;
    expect(slice('a'.repeat(max), 0, max, 3 * max)).toBe(true);
    // Counted in bytes, not characters: 'é' is two.
    expect(slice('é'.repeat(max / 2), 0, max, 3 * max)).toBe(true);
    expect(slice('é'.repeat(max / 2 + 1), 0, max + 2, 3 * max)).toBe(false);
    expect(slice('the end', 3 * max - 7, null, 3 * max)).toBe(true);
    expect(slice('a', 10, 10, 20)).toBe(false);
    expect(slice('a', 10, 21, 20)).toBe(false);
    expect(slice('a', 21, null, 20)).toBe(false);
  });

  it('tells owners from 2.7 that remote help changed, and older askers nothing of it', () => {
    const message = HomeLiveMessage.parse(REMOTE_HELP_LIVE.changed);
    expect(liveForMinor(message, HOME_REMOTE_HELP_MINOR)).toEqual(message);
    expect(liveForMinor(message, HOME_REMOTE_HELP_MINOR - 1)).toBeNull();
    const both = HomeLiveMessage.parse({ kind: 'changed', what: ['remote_help', 'settings'] });
    expect(liveForMinor(both, HOME_REMOTE_HELP_MINOR - 1)).toEqual({ kind: 'changed', what: ['settings'] });
    expect(liveForMinor(both, 0)).toEqual({ kind: 'changed', what: ['settings'] });
  });

  it('refuses in its own words, and a visit without a command line is not found', () => {
    for (const error of Object.values(REMOTE_HELP_ERRORS)) expect(HomeError.parse(error)).toEqual(error);
    expect(HomeError.safeParse({ code: 'remote_help', problem: 'not_owner' }).success).toBe(false);
  });
});
