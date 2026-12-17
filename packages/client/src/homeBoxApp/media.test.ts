/**
 * Media players and displays in the apps (Home API 2.35), without React: who sees, acts, reviews and grants on which
 * route; a player's state said as Home last heard it, never as now when it isn't fresh; only the controls its `may`
 * lists, with “Ask me” saying so; playing together across rooms only for owners and admins, and only when chosen; what
 * came of an action, an unknown answer never said as done; an automation's review with each step at its place and a
 * grant that ended said so even before Home is read again. Larkspur Lane and its players are invented.
 */
import type {
  MediaGrantView,
  MediaGroupRow,
  MediaPlayerRow,
  MediaReviewOutput,
  RuleBody,
} from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { homeMediaNames, homeMediaWords } from '../homeBox/mediaSteps';
import {
  HOME_MEDIA_GRANT_DAYS,
  type HomeMediaAccess,
  homeMediaAccess,
  homeMediaAskText,
  homeMediaControls,
  homeMediaDaysText,
  homeMediaGrantChangeText,
  homeMediaGrantLine,
  homeMediaGroupView,
  homeMediaJoinAct,
  homeMediaJoinChoices,
  homeMediaOutcome,
  homeMediaPlayerView,
  homeMediaReviewView,
} from './media';

const W = homeMediaWords('en');
const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const NOW = Date.parse('2027-02-03T20:00:00+01:00');
const V35 = { major: 2, minor: 35 };

const SPEAKER: MediaPlayerRow = {
  player: 'lounge-speaker',
  device: 'lounge-speaker',
  name: 'Lounge speaker',
  room: 'lounge',
  kind: 'media_player',
  via: 'heos',
  private: false,
  availability: 'online',
  fresh: true,
  observed: '2027-02-03T19:58:00+01:00',
  power: 'on',
  playback: 'playing',
  appliance: 'ready',
  volume: 20,
  muted: false,
  source: null,
  radio: 'harbour-fm',
  screen: null,
  group: 'downstairs',
  lampHours: null,
  faults: [],
  manual: null,
  last: {
    by: 'rule',
    act: 'set_volume',
    outcome: 'failed',
    uncertain: true,
    why: 'timeout',
    at: '2027-02-03T19:30:00+01:00',
  },
  may: {
    permission: 'allowed',
    acts: [
      'set_volume',
      'step_volume',
      'set_mute',
      'tune_radio',
      'group_join',
      'group_leave',
      'group_volume',
    ],
    sources: [],
    presets: [{ preset: 'harbour-fm', name: 'Harbour FM', band: 'fm' }],
    keys: [],
    maxVolume: 60,
  },
};
const PORCH: MediaPlayerRow = {
  ...SPEAKER,
  player: 'porch-speaker',
  name: 'Porch speaker',
  room: 'porch',
  availability: 'offline',
  fresh: false,
  observed: '2027-02-02T21:00:00+01:00',
  playback: 'unknown',
  power: 'unknown',
  last: null,
  may: null,
};
const TV: MediaPlayerRow = {
  ...SPEAKER,
  player: 'lounge-tv',
  name: 'Lounge TV',
  kind: 'tv',
  via: 'avr_ip',
  group: null,
  radio: null,
  source: 'hdmi-2',
  power: 'standby',
  playback: 'idle',
  last: null,
  faults: ['hdmi_lost'],
  may: {
    permission: 'ask',
    acts: ['display_power', 'select_source', 'remote_action'],
    sources: [
      { source: 'hdmi-1', name: 'Console', kind: 'hdmi' },
      { source: 'hdmi-2', name: 'Box', kind: 'hdmi' },
    ],
    presets: [],
    keys: ['play', 'pause'],
    maxVolume: 0,
  },
};
const GROUP: MediaGroupRow = {
  group: 'downstairs',
  name: 'Downstairs',
  leader: 'lounge-speaker',
  members: ['lounge-speaker', 'porch-speaker'],
  rooms: ['lounge', 'porch'],
  volume: 25,
  muted: false,
  playback: 'playing',
  availability: 'degraded',
  disconnected: ['porch-speaker'],
  private: false,
};
const ROOMS: Record<string, string> = { lounge: 'Lounge', porch: 'Porch', loft: 'Loft' };
const NAMES = homeMediaNames([SPEAKER, PORCH, TV], [GROUP], (id) => ROOMS[id] ?? null);

const shown = (over: Partial<Extract<HomeMediaAccess, { view: 'shown' }>> = {}): HomeMediaAccess => ({
  view: 'shown',
  act: true,
  review: false,
  grant: false,
  connected: true,
  crossRoom: false,
  ...over,
});

describe('who sees, acts, reviews and grants', () => {
  it('shows nothing below 2.35 and grants only on the home network or the box’s own Link', () => {
    expect(
      homeMediaAccess({ major: 2, minor: 34 }, { role: 'owner', route: 'home_network', connected: true }),
    ).toEqual({
      view: 'older',
    });
    expect(homeMediaAccess(null, { role: 'owner', route: 'home_network', connected: true }).view).toBe(
      'older',
    );
    const member = homeMediaAccess(V35, { role: 'member', route: 'home_network', connected: true });
    expect(member).toMatchObject({ view: 'shown', act: true, review: false, grant: false, crossRoom: false });
    const home = homeMediaAccess(V35, { role: 'admin', route: 'own_link', connected: true });
    expect(home).toMatchObject({ review: true, grant: true, crossRoom: true });
    const away = homeMediaAccess(V35, { role: 'owner', route: 'whombat', connected: true });
    expect(away).toMatchObject({ review: true, grant: false });
    // A role not known yet is a member's, and a session that isn't open grants and acts nothing.
    expect(homeMediaAccess(V35, { role: null, route: 'home_network', connected: true })).toMatchObject({
      review: false,
    });
    expect(homeMediaAccess(V35, { role: 'owner', route: 'home_network', connected: false })).toMatchObject({
      act: false,
      grant: false,
    });
  });
});

describe('a player’s row', () => {
  it('says its state now, its group and the last action, with “may have acted” for an unknown result', () => {
    const v = homeMediaPlayerView(SPEAKER, { access: shown(), groups: [GROUP], names: NAMES, now: NOW }, O);
    expect(v.line).toContain(W.power.on);
    expect(v.line).toContain(W.playback.playing);
    expect(v.line).toContain('Harbour FM');
    expect(v.line).toContain('20%');
    expect(v.stale).toBeNull();
    expect(v.notes.join(' ')).toContain('Porch speaker');
    expect(v.last).toContain(W.last.outcome.uncertain);
    expect(v.last).toContain(W.last.by.rule);
    expect(v.roomName).toBe('Lounge');
    expect(v.blocked).toBeNull();
  });

  it('says a state that isn’t fresh as it was, with when Home heard it, and offers nothing for an offline player', () => {
    const v = homeMediaPlayerView(PORCH, { access: shown(), groups: [GROUP], names: NAMES, now: NOW }, O);
    expect(v.fresh).toBe(false);
    expect(v.stale).toContain('2 February');
    expect(v.line).toContain(W.availability.offline);
    // It offers this person nothing: they see it, and no control shows.
    expect(v.controls).toBeNull();
    expect(v.blocked).toBe('look');
    const offline = homeMediaPlayerView(
      { ...SPEAKER, availability: 'offline' },
      { access: shown(), groups: null, names: NAMES, now: NOW },
      O,
    );
    expect(offline.blocked).toBe('offline');
    const never = homeMediaPlayerView(
      { ...PORCH, observed: null },
      { access: shown(), groups: null, names: NAMES, now: NOW },
      O,
    );
    expect(never.stale).toBe(W.row.never);
    const away = homeMediaPlayerView(
      SPEAKER,
      { access: shown({ act: false }), groups: null, names: NAMES, now: NOW },
      O,
    );
    expect(away.blocked).toBe('away');
  });

  it('offers only what `may` lists, and says “Ask me” where the player asks first', () => {
    const tv = homeMediaControls(TV, null);
    expect(tv).toMatchObject({
      ask: true,
      volume: null,
      mute: null,
      presets: null,
      join: false,
      leave: false,
    });
    expect(tv?.power).toEqual({ on: false });
    expect(tv?.sources?.find((s) => s.on)?.name).toBe('Box');
    expect(tv?.keys).toEqual(['play', 'pause']);
    const speaker = homeMediaControls(SPEAKER, [GROUP]);
    expect(speaker?.volume).toEqual({ now: 20, max: 60, set: true, step: true });
    expect(speaker?.leave).toBe(true);
    expect(speaker?.groupVolume).toEqual({ group: 'downstairs', name: 'Downstairs', now: 25 });
    expect(homeMediaControls({ ...SPEAKER, group: null }, [GROUP])?.leave).toBe(false);
    expect(homeMediaControls({ ...TV, power: 'unknown' }, null)?.power).toEqual({ on: null });
    const ask = homeMediaAskText('lounge-tv', { kind: 'display_power', on: true }, NAMES, O);
    expect(ask).toContain('Lounge TV');
  });

  it('lets only owners and admins join other rooms, and only when they choose to', () => {
    const member = shown();
    const owner = shown({ crossRoom: true });
    const loft = { ...TV, player: 'loft-amp', name: 'Loft amp', room: 'loft', kind: 'av_receiver' as const };
    const rows = [SPEAKER, PORCH, TV, loft];
    expect(homeMediaJoinChoices(SPEAKER, rows, member).map((c) => c.player)).toEqual(['lounge-tv']);
    const all = homeMediaJoinChoices(SPEAKER, rows, owner, NAMES);
    expect(all.filter((c) => c.otherRoom).map((c) => c.player)).toEqual(['porch-speaker', 'loft-amp']);
    expect(homeMediaJoinAct(SPEAKER, [{ player: 'porch-speaker', room: 'porch' }], false, owner)).toBeNull();
    expect(homeMediaJoinAct(SPEAKER, [{ player: 'porch-speaker', room: 'porch' }], true, member)).toBeNull();
    expect(homeMediaJoinAct(SPEAKER, [{ player: 'porch-speaker', room: 'porch' }], true, owner)).toEqual({
      kind: 'group_join',
      leader: 'lounge-speaker',
      members: ['porch-speaker'],
      crossRoom: true,
    });
    // Same room: never marked across rooms, whatever was ticked.
    expect(
      homeMediaJoinAct(SPEAKER, [{ player: 'lounge-tv', room: 'lounge' }], false, member)?.crossRoom,
    ).toBe(false);
    expect(homeMediaJoinAct(SPEAKER, [], false, owner)).toBeNull();
    const many = Array.from({ length: 16 }, (_, i) => ({ player: `p-${i}`, room: 'lounge' }));
    expect(homeMediaJoinAct(SPEAKER, many, false, owner)).toBeNull();
  });

  it('never shows a group missing a member as whole', () => {
    const g = homeMediaGroupView(GROUP, NAMES, O);
    expect(g.missing).toContain('Porch speaker');
    expect(g.line).toContain(W.availability.degraded);
    expect(g.line).toContain('Lounge');
  });
});

describe('what came of an action', () => {
  const act = { kind: 'set_volume', percent: 30 } as const;
  const base = { request: 'wAAAAAAAAAAAA', player: 'lounge-speaker', again: false };
  it('says done only when Home answered it, and an unknown answer as unknown', () => {
    const ok = homeMediaOutcome(
      { status: 'answered', player: 'lounge-speaker', act, out: { ...base, status: 'confirmed' } },
      NAMES,
      O,
    );
    expect(ok).toMatchObject({ tone: 'ok', urgent: false });
    expect(ok?.text).toContain('Lounge speaker');
    const sent = homeMediaOutcome(
      { status: 'answered', player: 'lounge-speaker', act, out: { ...base, status: 'sent' } },
      NAMES,
      O,
    );
    expect(sent?.text).not.toBe(ok?.text);
    const refused = homeMediaOutcome(
      {
        status: 'answered',
        player: 'lounge-speaker',
        act,
        out: { ...base, status: 'refused', why: 'needs_confirm' },
      },
      NAMES,
      O,
    );
    expect(refused).toMatchObject({ tone: 'bad', urgent: true });
    expect(refused?.text).toContain(W.refused.needs_confirm);
    const maybe = homeMediaOutcome(
      {
        status: 'answered',
        player: 'lounge-speaker',
        act,
        out: { ...base, status: 'failed', why: 'timeout', uncertain: true },
      },
      NAMES,
      O,
    );
    expect(maybe?.tone).toBe('warn');
    expect(maybe?.text).toContain(W.refused.timeout);
    const lost = homeMediaOutcome(
      { status: 'lost', player: 'lounge-speaker', act, request: 'wAAAAAAAAAAAA' },
      NAMES,
      O,
    );
    expect(lost).toMatchObject({ tone: 'warn', urgent: true });
    expect(lost?.text).not.toContain(W.outcome.confirmed.slice(0, 4));
    expect(
      homeMediaOutcome({ status: 'sending', player: 'x', act, request: 'wAAAAAAAAAAAA' }, NAMES, O),
    ).toBeNull();
  });
});

describe('an automation’s review and grant', () => {
  const BODY: RuleBody = {
    kind: 'steps',
    when: [{ on: 'time', at: '20:30' }],
    onlyIf: [],
    do: [
      { do: 'wait', seconds: 5 },
      { do: 'media', player: 'lounge-tv', act: { kind: 'display_power', on: true } },
    ],
    until: {
      when: { on: 'time', at: '23:00' },
      do: [{ do: 'media', player: 'lounge-tv', act: { kind: 'display_power', on: false } }],
    },
  };
  const GRANT: MediaGrantView = {
    state: 'active',
    by: 'admin',
    from: '2027-01-10T09:00:00+01:00',
    until: '2027-04-10T09:00:00+02:00',
    operations: ['display_power'],
    players: [{ player: 'lounge-tv', room: 'lounge', maxVolume: 0, crossRoom: false }],
    covers: true,
  };
  const REVIEW: Extract<MediaReviewOutput, { status: 'review' }> = {
    status: 'review',
    subject: { rule: 'hr_movienightlarkspu' },
    review: 'a'.repeat(32),
    family: 1,
    fanOut: 1,
    steps: [
      {
        index: 0,
        path: 'actions[1]',
        player: 'lounge-tv',
        room: 'lounge',
        act: { kind: 'display_power', on: true },
        crossRoom: false,
        reaches: ['lounge-tv'],
        problem: null,
      },
      {
        index: 1,
        path: 'actions[2]',
        player: 'lounge-tv',
        room: 'lounge',
        act: { kind: 'display_power', on: false },
        crossRoom: false,
        reaches: ['lounge-tv'],
        problem: null,
      },
    ],
    blocks: false,
    grant: GRANT,
  };
  const manager = shown({ review: true, grant: true, crossRoom: true });

  it('says each step at its place among the rule’s steps, and only in order when the rule changed', () => {
    const v = homeMediaReviewView(REVIEW, { access: manager, names: NAMES, now: NOW, body: BODY }, O);
    expect(v.steps.map((s) => s.place)).toEqual(['Step 2', 'Undo step 1']);
    expect(v.steps[0]?.text).toContain('Lounge TV');
    expect(v.steps[0]?.roomName).toBe('Lounge');
    expect(v.canGrant).toBe(true);
    expect(v.grant).toMatchObject({ state: 'active', covers: true, tone: 'ok', revocable: true });
    expect(v.grant.text).toContain(W.review.by.admin);
    expect(v.grant.pinned).toEqual(['Lounge TV in Lounge']);
    const changed = homeMediaReviewView(
      REVIEW,
      { access: manager, names: NAMES, now: NOW, body: { ...BODY, until: null } },
      O,
    );
    expect(changed.steps.map((s) => s.place)).toEqual(['Player step 1', 'Player step 2']);
  });

  it('blocks a grant for a step’s problem, and says the route where granting waits for it', () => {
    const blocked = homeMediaReviewView(
      {
        ...REVIEW,
        blocks: true,
        steps: [
          { ...(REVIEW.steps[0] as (typeof REVIEW.steps)[number]), problem: 'room_changed', reaches: [] },
        ],
      },
      { access: manager, names: NAMES, now: NOW, body: BODY },
      O,
    );
    expect(blocked.canGrant).toBe(false);
    expect(blocked.steps[0]?.problem).toBe(W.refused.room_changed);
    const away = homeMediaReviewView(REVIEW, { access: shown({ review: true }), names: NAMES, now: NOW }, O);
    expect(away).toMatchObject({ canGrant: false, routeNote: true });
    const member = homeMediaReviewView(REVIEW, { access: shown(), names: NAMES, now: NOW }, O);
    expect(member).toMatchObject({ canGrant: false, routeNote: false });
    const over = homeMediaReviewView(
      { ...REVIEW, fanOut: 17, blocks: true },
      { access: manager, names: NAMES, now: NOW },
      O,
    );
    expect(over.fanOut).toContain('17');
    expect(over.canGrant).toBe(false);
  });

  it('says a grant that ended as ended, even before Home is read again', () => {
    const after = Date.parse('2027-05-01T09:00:00+02:00');
    expect(homeMediaGrantLine(GRANT, NAMES, after, O)).toMatchObject({
      state: 'expired',
      covers: false,
      revocable: false,
    });
    expect(homeMediaGrantLine({ ...GRANT, state: 'stale', covers: false }, NAMES, NOW, O)).toMatchObject({
      state: 'stale',
      revocable: true,
    });
    expect(homeMediaGrantLine({ ...GRANT, state: 'revoked', covers: false }, NAMES, NOW, O).state).toBe(
      'revoked',
    );
    expect(homeMediaGrantLine({ state: 'unreadable' }, NAMES, NOW, O).state).toBe('unreadable');
    expect(homeMediaGrantLine(null, NAMES, NOW, O)).toMatchObject({ state: 'none', revocable: false });
    expect(homeMediaGrantLine({ ...GRANT, covers: false }, NAMES, NOW, O).text).toBe(W.review.notCovers);
    expect(homeMediaGrantLine({ ...GRANT, until: null }, NAMES, NOW, O).text).toContain(W.review.by.admin);
  });

  it('offers every length from a day to until revoked, and says a stale review as stale', () => {
    expect(HOME_MEDIA_GRANT_DAYS).toContain(null);
    expect(homeMediaDaysText(null, O)).toBe(W.review.forever);
    expect(homeMediaDaysText(365, { locale: 'nl' })).toBe(homeMediaWords('nl').review.d365);
    expect(homeMediaGrantChangeText({ status: 'refused', kind: 'grant', why: 'stale' }, O)?.text).toBe(
      W.review.grantRefused.stale,
    );
    expect(homeMediaGrantChangeText({ status: 'lost', kind: 'grant' }, O)?.tone).toBe('warn');
    expect(homeMediaGrantChangeText({ status: 'idle' }, O)).toBeNull();
  });
});
