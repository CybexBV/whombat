/** Home API 2.8: home modes (`mode.ts`) and opt-in home/away presence (`presence.ts`). */
import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, MODE_STATES, PEOPLE_2_8_LIVE, PRESENCE_STATES } from '../src/v2/examples.js';
import {
  askerRefusal,
  HOME_CALLS,
  HOME_MODE_MINOR,
  HOME_PRESENCE_MINOR,
  HomeLiveMessage,
  liveForMinor,
  PLACE_MODES,
  PlaceModeState,
  PRESENCE_STATES as PRESENCE_STATE_WORDS,
  PRESENCE_VIAS,
  PresenceReportInput,
  PresenceReportOutput,
  PresenceShareSetOutput,
  readCall,
} from '../src/v2/index.js';

const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;

describe('Home API 2.8: home modes', () => {
  const CALLS = ['mode', 'mode.set'] as const;

  it('lets everyone read and set mode, screens and agents read only, and gates at 2.8', () => {
    expect(HOME_MODE_MINOR).toBe(8);
    expect(PLACE_MODES).toEqual(['home', 'away', 'night', 'holiday']);
    for (const name of CALLS) {
      expect(HOME_CALLS[name].since, name).toBe(HOME_MODE_MINOR);
      expect(HOME_CALLS[name].answeredBy, name).toBe('home_box');
      expect(askerRefusal(name, person('member')), name).toBeNull();
      expect(askerRefusal(name, person('admin')), name).toBeNull();
      expect(askerRefusal(name, person('owner')), name).toBeNull();
      expect(readCall('home_box', name, CALL_EXAMPLES[name].input, 7, 8)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: name },
      });
      expect(readCall('home_box', name, CALL_EXAMPLES[name].input, 8, 8).ok, name).toBe(true);
    }
    expect(askerRefusal('mode', { who: 'screen', jobs: ['screens'] })?.code).toBe('not_allowed');
    expect(askerRefusal('mode', { who: 'agent', role: 'member', jobs: ['agents'] })).toBeNull();
    expect(askerRefusal('mode.set', { who: 'screen', jobs: ['screens'] })?.code).toBe('not_allowed');
    expect(askerRefusal('mode.set', { who: 'agent', role: 'owner', jobs: ['agents'] })?.code).toBe(
      'not_allowed',
    );
  });

  it('records who set the mode (person, rule, presence, or initial default) and guests', () => {
    for (const [label, state] of Object.entries(MODE_STATES)) {
      expect(PlaceModeState.parse(state), label).toEqual(state);
    }
    // Setting only guests or only mode works.
    expect(readCall('home_box', 'mode.set', { guests: true }, 8, 8).ok).toBe(true);
    expect(readCall('home_box', 'mode.set', { mode: 'holiday' }, 8, 8).ok).toBe(true);
  });

  it('sends changed with mode at 2.8 and hides it from askers below 2.8', () => {
    const msg = HomeLiveMessage.parse(PEOPLE_2_8_LIVE.mode);
    expect(liveForMinor(msg, 8)).toEqual(msg);
    expect(liveForMinor(msg, 7)).toBeNull();
    const both = HomeLiveMessage.parse({ kind: 'changed', what: ['mode', 'rooms'] });
    expect(liveForMinor(both, 7)).toEqual({ kind: 'changed', what: ['rooms'] });
  });
});

describe('Home API 2.8: opt-in home/away presence', () => {
  const CALLS = ['presence', 'presence.report', 'presence.share.set'] as const;

  it('lets everyone read presence, only a person report or toggle their own, and gates at 2.8', () => {
    expect(HOME_PRESENCE_MINOR).toBe(8);
    expect(PRESENCE_STATE_WORDS).toEqual(['home', 'away', 'unknown']);
    expect(PRESENCE_VIAS).toEqual(['geofence', 'wifi', 'manual']);
    for (const name of CALLS) {
      expect(HOME_CALLS[name].since, name).toBe(HOME_PRESENCE_MINOR);
      expect(askerRefusal(name, person('member')), name).toBeNull();
      expect(readCall('home_box', name, CALL_EXAMPLES[name].input, 7, 8)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: name },
      });
      expect(readCall('home_box', name, CALL_EXAMPLES[name].input, 8, 8).ok, name).toBe(true);
    }
    expect(askerRefusal('presence', { who: 'screen', jobs: ['screens'] })?.code).toBe('not_allowed');
    expect(askerRefusal('presence', { who: 'agent', role: 'member', jobs: ['agents'] })).toBeNull();
    for (const write of ['presence.report', 'presence.share.set'] as const) {
      expect(askerRefusal(write, { who: 'screen', jobs: ['screens'] })?.code, write).toBe('not_allowed');
      expect(askerRefusal(write, { who: 'agent', role: 'owner', jobs: ['agents'] })?.code, write).toBe(
        'not_allowed',
      );
    }
  });

  it('accepts home/away via geofence, wifi or manual, never coordinates, and ignores reports while opted out', () => {
    for (const at of ['home', 'away'] as const) {
      for (const via of PRESENCE_VIAS) {
        expect(PresenceReportInput.parse({ at, via })).toEqual({ at, via });
      }
    }
    expect(PresenceReportOutput.parse(PRESENCE_STATES.notSharingReport)).toEqual({
      sharing: false,
      state: 'unknown',
      since: null,
    });
    expect(PresenceShareSetOutput.parse(PRESENCE_STATES.optedOut)).toEqual({
      sharing: false,
      state: 'unknown',
      since: null,
    });
  });

  it('sends changed with presence at 2.8 and hides it from askers below 2.8', () => {
    const msg = HomeLiveMessage.parse(PEOPLE_2_8_LIVE.presence);
    expect(liveForMinor(msg, 8)).toEqual(msg);
    expect(liveForMinor(msg, 7)).toBeNull();
  });
});
