/**
 * An automation's media steps in the editors (Home API 2.35): a rule's steps read into the form and written back
 * exactly, in order, with nothing added or dropped (no room, no position, members as they are); offered only to a Home
 * box at 2.35; what keeps a step from being drafted, beside it; and the step in Home's own words wherever it is shown,
 * a suggestion of the AI saying it acts only with a grant. Larkspur Lane and its players are invented.
 */
import type { MediaPlayerRow, Proposal, RuleBody } from '@whombat/home-api/v2';
import { PROPOSALS } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { NO_MOVE_EFFECT_NAMES } from '../homeBoxApp/homeMoveEffects';
import { homeMoveSuggestion } from '../homeBoxApp/homeMoveTakeOver';
import { homeWorkshopDoText } from '../homeBoxApp/workshop';
import {
  homeBlankMediaAct,
  homeMediaActText,
  homeMediaChoices,
  homeMediaKindsFor,
  homeMediaMoved,
  homeMediaNames,
  homeMediaPickable,
  homeMediaStepInput,
  homeMediaStepText,
  homeMediaWords,
  NO_MEDIA_NAMES,
} from './mediaSteps';
import { homeBlankDo, homeRuleFormOf, homeRuleInput, homeRuleKinds } from './ruleForm';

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
  observed: '2027-02-03T19:00:00+01:00',
  power: 'on',
  playback: 'playing',
  appliance: 'ready',
  volume: 20,
  muted: false,
  source: null,
  radio: 'harbour-fm',
  screen: null,
  group: null,
  lampHours: null,
  faults: [],
  manual: null,
  last: null,
  may: {
    permission: 'allowed',
    acts: ['set_volume', 'step_volume', 'set_mute', 'tune_radio', 'group_join'],
    sources: [],
    presets: [{ preset: 'harbour-fm', name: 'Harbour FM', band: 'fm' }],
    keys: [],
    maxVolume: 60,
  },
};
const SCREEN: MediaPlayerRow = {
  ...SPEAKER,
  player: 'loft-screen',
  device: 'loft-screen',
  name: 'Loft screen',
  room: 'loft',
  kind: 'projection_screen',
  via: 'home_device',
  volume: null,
  muted: null,
  radio: null,
  playback: 'unknown',
  screen: { state: 'up', position: 0 },
  may: {
    permission: 'ask',
    acts: ['screen_power'],
    sources: [],
    presets: [],
    keys: [],
    maxVolume: 0,
  },
};
const PORCH: MediaPlayerRow = {
  ...SPEAKER,
  player: 'porch-speaker',
  name: 'Porch speaker',
  room: 'porch',
  may: null,
};

/** Movie night in the loft: lights, then the screen down without a position, a wait, then the speaker in a pinned room. */
const MOVIE: RuleBody = {
  kind: 'steps',
  when: [{ on: 'time', at: '20:30' }],
  onlyIf: [],
  do: [
    { do: 'set', device: 'loft-lamp', control: 'on', value: false },
    { do: 'media', player: 'loft-screen', act: { kind: 'screen_power', move: 'deploy' } },
    { do: 'wait', seconds: 20 },
    { do: 'media', player: 'lounge-speaker', act: { kind: 'set_volume', percent: 15 }, room: 'lounge' },
    {
      do: 'media',
      player: 'lounge-speaker',
      act: {
        kind: 'group_join',
        leader: 'lounge-speaker',
        members: ['porch-speaker', 'loft-sub'],
        crossRoom: true,
      },
    },
  ],
  until: {
    when: { on: 'time', at: '23:00' },
    do: [
      { do: 'media', player: 'loft-screen', act: { kind: 'screen_power', move: 'retract', positionPct: 10 } },
    ],
  },
};

describe('media steps in the automation form', () => {
  it('reads every media step and writes it back exactly, in order', () => {
    const form = homeRuleFormOf({ name: 'Movie night', body: MOVIE, takesOver: [] });
    expect(form).not.toBeNull();
    const out = homeRuleInput(form as NonNullable<typeof form>, { minor: 35 });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    // Nothing added (no room where there was none, no position where there was none), nothing dropped or reordered.
    expect(out.input.body).toEqual(MOVIE);
    const step = (out.input.body as Extract<RuleBody, { kind: 'steps' }>).do[1] as Record<string, unknown>;
    expect('room' in step).toBe(false);
    expect('positionPct' in (step.act as object)).toBe(false);
  });

  it('offers a media step only to a Home box at 2.35, and an older one refuses it beside the step', () => {
    expect(homeRuleKinds(34).do).not.toContain('media');
    expect(homeRuleKinds(35).do).toContain('media');
    expect(homeRuleKinds(null).do).not.toContain('media');
    const form = homeRuleFormOf({ name: 'Movie night', body: MOVIE, takesOver: [] });
    const older = homeRuleInput(form as NonNullable<typeof form>, { minor: 34 });
    expect(older.ok).toBe(false);
    if (older.ok) return;
    expect(older.problems).toContainEqual({ at: 'do.1', why: 'newer_home' });
    expect(older.problems).toContainEqual({ at: 'until.do.0', why: 'newer_home' });
  });

  it('says what keeps a new step from being drafted, never filling anything in', () => {
    const choices = homeMediaChoices([SPEAKER, SCREEN, PORCH], null);
    expect(homeBlankDo('media')).toEqual({ do: 'media', player: null, act: null, room: null });
    expect(homeMediaStepInput({ do: 'media', player: null, act: null, room: null })).toEqual({
      why: 'pick_player',
    });
    expect(homeMediaStepInput({ do: 'media', player: 'lounge-speaker', act: null, room: null })).toEqual({
      why: 'media_act',
    });
    // A station is never chosen for the person; an input it doesn't list isn't taken.
    const tune = homeBlankMediaAct('tune_radio', choices.player('lounge-speaker'));
    expect(tune).toEqual({ kind: 'tune_radio', preset: null });
    expect(homeMediaStepInput({ do: 'media', player: 'lounge-speaker', act: tune, room: null })).toEqual({
      why: 'media_act',
    });
    const bad = (act: unknown) =>
      homeMediaStepInput(
        { do: 'media', player: 'lounge-speaker', act: act as never, room: null },
        { choices },
      );
    expect(bad({ kind: 'tune_radio', preset: 'sea-dab' })).toEqual({ why: 'media_not_offered' });
    expect(bad({ kind: 'display_power', on: true })).toEqual({ why: 'media_not_offered' });
    expect(bad({ kind: 'set_volume', percent: 61 })).toEqual({ why: 'out_of_range' });
    expect(bad({ kind: 'set_volume', percent: 101 })).toEqual({ why: 'out_of_range' });
    expect(bad({ kind: 'step_volume', direction: 'up', stepPct: 11 })).toEqual({ why: 'out_of_range' });
    expect(bad({ kind: 'set_volume', percent: 60 })).toEqual({
      step: { do: 'media', player: 'lounge-speaker', act: { kind: 'set_volume', percent: 60 } },
    });
    // A screen stops where it is: a position goes only with a move.
    expect(
      homeMediaStepInput({
        do: 'media',
        player: 'loft-screen',
        act: { kind: 'screen_power', move: 'stop', positionPct: 40 },
        room: null,
      }),
    ).toEqual({ why: 'media_act' });
    // A player Home doesn't list now, or one that offers nothing, is kept for the Home box's review to judge.
    expect(
      'step' in
        homeMediaStepInput(
          { do: 'media', player: 'porch-speaker', act: { kind: 'set_mute', muted: true }, room: null },
          { choices },
        ),
    ).toBe(true);
    expect(
      'step' in
        homeMediaStepInput(
          { do: 'media', player: 'gone-player', act: { kind: 'set_mute', muted: true }, room: 'lounge' },
          { choices },
        ),
    ).toBe(true);
  });

  it('puts a problem at the step’s own place in the whole form', () => {
    const form = homeRuleFormOf({ name: 'Movie night', body: MOVIE, takesOver: [] });
    if (!form) throw new Error('no form');
    form.do[3] = {
      do: 'media',
      player: 'lounge-speaker',
      act: { kind: 'set_volume', percent: 80 },
      room: 'lounge',
    };
    const out = homeRuleInput(form, {
      minor: 35,
      choices: { ...emptyChoices(), media: homeMediaChoices([SPEAKER, SCREEN], null) },
    });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.problems).toEqual([{ at: 'do.3', why: 'out_of_range' }]);
  });

  it('offers the players that offer the person something, keeping the one a step names', () => {
    const choices = homeMediaChoices([SPEAKER, SCREEN, PORCH], null);
    expect(homeMediaPickable(choices, null).map((p) => p.player)).toEqual(['lounge-speaker', 'loft-screen']);
    expect(homeMediaPickable(choices, 'porch-speaker').map((p) => p.player)).toContain('porch-speaker');
    expect(homeMediaKindsFor(choices.player('loft-screen'), null)).toEqual(['screen_power']);
    // A step's own kind is always kept, even where the player doesn't offer it now.
    expect(homeMediaKindsFor(choices.player('loft-screen'), 'set_mute')).toEqual([
      'screen_power',
      'set_mute',
    ]);
    expect(homeMediaKindsFor(null, 'tune_radio')).toEqual(['tune_radio']);
  });

  it('says when a player moved away from the room a step expects it in', () => {
    const choices = homeMediaChoices([{ ...SPEAKER, room: 'porch' }], null);
    expect(homeMediaMoved({ player: 'lounge-speaker', room: 'lounge' }, choices)).toEqual({
      now: 'porch',
      expected: 'lounge',
    });
    expect(homeMediaMoved({ player: 'lounge-speaker', room: null }, choices)).toBeNull();
    expect(homeMediaMoved({ player: 'lounge-speaker', room: 'porch' }, choices)).toBeNull();
  });
});

describe('a media step in words', () => {
  const names = homeMediaNames([SPEAKER, SCREEN], [{ group: 'lounge-group', name: 'Lounge group' }], (id) =>
    id === 'lounge' ? 'Lounge' : null,
  );

  it('names the operator’s player, station and room, and keys verbatim where Home doesn’t list them', () => {
    const tune = homeMediaStepText(
      { player: 'lounge-speaker', act: { kind: 'tune_radio', preset: 'harbour-fm' }, room: 'lounge' },
      names,
      { locale: 'en' },
    );
    expect(tune).toContain('Lounge speaker');
    expect(tune).toContain('Harbour FM');
    expect(tune).toContain('Lounge');
    const unknown = homeMediaStepText({
      player: 'attic-amp',
      act: { kind: 'select_source', source: 'aux-2' },
    });
    expect(unknown).toContain('attic-amp');
    expect(unknown).toContain('aux-2');
    const key = homeMediaStepText(
      { player: 'loft-screen', act: { kind: 'remote_action', key: 'av_mute_on' } },
      names,
      { locale: 'nl' },
    );
    expect(key).toContain(homeMediaWords('nl').keys.av_mute_on);
    expect(key).toContain('Loft screen');
    const move = homeMediaStepText(
      { player: 'loft-screen', act: { kind: 'screen_power', move: 'deploy', positionPct: 70 } },
      names,
    );
    expect(move).toContain('70');
  });

  it('says a suggestion of the AI acts only with an owner’s or admin’s grant, and the workshop says the step', () => {
    const rule = PROPOSALS.rule as unknown as Extract<Proposal, { kind: 'rule' }>;
    const proposal = { ...rule, payload: { ...rule.payload, body: MOVIE } } as Proposal;
    // What both apps show of the suggestion: the AI's sentence, then every media step as Home would send it.
    const s = homeMoveSuggestion(proposal, 'owner', null, {
      locale: 'en',
      names: { ...NO_MOVE_EFFECT_NAMES, media: names },
    });
    expect(s.says.startsWith(rule.says)).toBe(true);
    const then = s.does ?? '';
    expect(then).toContain('Loft screen');
    expect(then).toContain('15%');
    expect(then).toContain('Lounge');
    // Members as the step has them: one Home lists by name, one it doesn't by the operator's key.
    expect(then).toContain('porch-speaker');
    expect(then).toContain('loft-sub');
    // The undo's position, exactly.
    expect(then).toContain(
      homeMediaActText('loft-screen', { kind: 'screen_power', move: 'retract', positionPct: 10 }, names),
    );
    const grant = homeMediaWords('en').step.grant.replace('{text}', '').trim();
    // Each of the four media steps (three, and one in the undo) says it needs a grant; none says one was given.
    expect(then.split(grant).length - 1).toBe(4);
    expect(then).not.toMatch(/\bgranted\b/i);
    expect(s.says).toContain(then);
    // Without the players' names, each step names the operator's keys, still with its grant.
    const plain = homeMoveSuggestion(proposal, 'admin', 'Mara Okafor', { locale: 'nl' }).does ?? '';
    expect(plain).toContain('loft-screen');
    expect(plain).toContain('lounge-speaker');
    expect(plain).not.toContain('Loft screen');
    expect(plain).toContain(homeMediaWords('nl').step.grant.replace('{text}', '').trim());
    const said = homeWorkshopDoText(MOVIE.kind === 'steps' ? (MOVIE.do[3] as never) : (null as never), {
      locale: 'en',
      media: names,
    });
    expect(said).toContain('Lounge speaker');
    expect(said).toContain('15%');
    expect(homeWorkshopDoText(MOVIE.kind === 'steps' ? (MOVIE.do[1] as never) : (null as never))).toContain(
      'loft-screen',
    );
    expect(
      homeMediaStepText({ player: 'x-y', act: { kind: 'set_mute', muted: false } }, NO_MEDIA_NAMES),
    ).toContain('x-y');
  });
});

function emptyChoices() {
  return {
    rooms: [],
    scenes: [],
    people: [],
    person: () => null,
    device: () => null,
    value: () => null,
  };
}
