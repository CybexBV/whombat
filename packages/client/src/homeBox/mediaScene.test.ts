/**
 * Players and screens in scenes (Home API 2.40) in the apps: who sees and edits the steps, the form that keeps them
 * exactly, what a room's scene may pick, what keeps steps from being drafted, when a press asks first and sends its yes,
 * and how each step of a press is told. Juniper Court and its players are the contract's invented examples.
 */
import type { MediaPlayerRow, SceneMediaStep } from '@whombat/home-api/v2';
import {
  FILM_NIGHT_SCENE,
  FILM_NIGHT_STEPS,
  FILM_NIGHT_WITHOUT_YES,
  MEDIA_PAGE,
  MORNING_RADIO_NOT_GRANTED,
  MORNING_RADIO_SCENE,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  type HomeSceneMediaStepForm,
  homeBlankSceneMediaStep,
  homeSceneApplyInput,
  homeSceneAskView,
  homeSceneJoinChoices,
  homeSceneMediaAccess,
  homeSceneMediaBadge,
  homeSceneMediaFormOf,
  homeSceneMediaInput,
  homeSceneMediaMayAdd,
  homeSceneMediaMissed,
  homeSceneMediaMove,
  homeSceneMediaNotes,
  homeSceneMediaOutcomes,
  homeSceneMediaPick,
  homeSceneMediaPlayers,
  homeSceneMediaPlayersText,
  homeSceneMediaProblemText,
  homeScenePressPlan,
  SCENE_MEDIA_STEPS_MAX,
} from './mediaScene';
import { homeMediaChoices, homeMediaNames } from './mediaSteps';

const [DEN_SPEAKER, ATTIC_SCREEN, STUDY_SPEAKER] = MEDIA_PAGE.players as unknown as MediaPlayerRow[];
const PROJECTOR: MediaPlayerRow = {
  ...(DEN_SPEAKER as MediaPlayerRow),
  player: 'attic-projector',
  device: 'attic-projector',
  name: 'Attic projector',
  room: 'attic',
  kind: 'projector',
  group: null,
  may: {
    permission: 'allowed',
    acts: ['display_power', 'set_mute', 'select_source'],
    sources: [{ source: 'hdmi-1', kind: 'hdmi', name: 'HDMI 1' }],
    presets: [],
    keys: [],
    maxVolume: 60,
  },
};
const ROWS = [DEN_SPEAKER, ATTIC_SCREEN, STUDY_SPEAKER, PROJECTOR] as MediaPlayerRow[];
const ROOMS: Record<string, string> = { attic: 'Attic', den: 'Den', study: 'Study' };
const choices = homeMediaChoices(ROWS, MEDIA_PAGE.groups, (id) => ROOMS[id] ?? null);
const names = homeMediaNames(ROWS, MEDIA_PAGE.groups, (id) => ROOMS[id] ?? null);
const film = FILM_NIGHT_STEPS as unknown as SceneMediaStep[];

describe('who sees and edits a scene’s player steps', () => {
  it('shows them from 2.40 only, and lets only owners and admins edit them', () => {
    expect(homeSceneMediaAccess(39, 'owner')).toEqual({ view: 'older' });
    expect(homeSceneMediaAccess(null, 'owner')).toEqual({ view: 'older' });
    expect(homeSceneMediaAccess(40, 'member')).toEqual({ view: 'shown', edit: false });
    expect(homeSceneMediaAccess(40, 'admin')).toEqual({ view: 'shown', edit: true });
    expect(homeSceneMediaAccess(40, 'owner')).toEqual({ view: 'shown', edit: true });
    // A role not known yet counts as a member's.
    expect(homeSceneMediaAccess(40, null)).toEqual({ view: 'shown', edit: false });
  });
});

describe('the form of a scene’s player steps', () => {
  it('keeps every step exactly as the scene has it, in order', () => {
    const form = homeSceneMediaFormOf(FILM_NIGHT_SCENE.media as never);
    expect(form.map((s) => s.player)).toEqual(film.map((s) => s.player));
    const out = homeSceneMediaInput(form, { sceneRoom: 'attic', minor: 40, choices });
    expect(out.problems).toEqual([]);
    expect(out.media).toEqual(film);
    // No steps: `media` stays out, as a scene without player steps.
    expect(homeSceneMediaInput([], { sceneRoom: 'attic', minor: 40 })).toEqual({
      media: undefined,
      problems: [],
    });
  });

  it('pins a step to the scene’s room, or for the whole home to its player’s room', () => {
    const blank = homeBlankSceneMediaStep('attic');
    expect(blank).toEqual({ player: null, act: null, room: 'attic' });
    const picked = homeSceneMediaPick(blank, { player: 'attic-projector', room: 'attic' }, 'attic');
    expect(picked.room).toBe('attic');
    const whole = homeSceneMediaPick(
      homeBlankSceneMediaStep(null),
      { player: 'den-speaker', room: 'den' },
      null,
    );
    expect(whole.room).toBe('den');
    // The same player keeps its action; another starts with none.
    const withAct = { ...picked, act: { kind: 'display_power', on: true } } as never;
    expect(
      homeSceneMediaPick(withAct, { player: 'attic-projector', room: 'attic' }, 'attic').act,
    ).not.toBeNull();
    expect(homeSceneMediaPick(withAct, { player: 'attic-screen', room: 'attic' }, 'attic').act).toBeNull();
  });

  it('moves steps within the list and stops adding at eight', () => {
    expect(homeSceneMediaMove(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(homeSceneMediaMove(['a', 'b', 'c'], 0, 9)).toEqual(['b', 'c', 'a']);
    expect(homeSceneMediaMayAdd(new Array(SCENE_MEDIA_STEPS_MAX - 1).fill(0))).toBe(true);
    expect(homeSceneMediaMayAdd(new Array(SCENE_MEDIA_STEPS_MAX).fill(0))).toBe(false);
  });

  it('offers a room’s scene only that room’s players, and never lets other rooms join', () => {
    const attic = homeSceneMediaPlayers(choices, 'attic', null).map((p) => p.player);
    expect(attic.sort()).toEqual(['attic-projector', 'attic-screen']);
    // The step's own player stays offered, even from another room.
    expect(homeSceneMediaPlayers(choices, 'attic', 'den-speaker').map((p) => p.player)).toContain(
      'den-speaker',
    );
    expect(homeSceneMediaPlayers(choices, null, null).length).toBe(ROWS.length);
    const join = homeSceneJoinChoices('den-speaker', choices, 'den').map((p) => p.player);
    expect(join).toEqual([]);
    const anywhere = homeSceneJoinChoices('den-speaker', choices, null).map((p) => p.player);
    expect(anywhere).not.toContain('attic-screen');
    expect(anywhere).not.toContain('den-speaker');
    expect(anywhere).toContain('study-speaker');
  });
});

describe('what keeps a scene’s player steps from being drafted', () => {
  const step = (s: Partial<SceneMediaStep> & { act: SceneMediaStep['act'] }): HomeSceneMediaStepForm => {
    const [form] = homeSceneMediaFormOf([
      { player: 'attic-projector', room: 'attic', ...s } as SceneMediaStep,
    ]);
    if (!form) throw new Error('no step');
    return form;
  };

  it('refuses every step below 2.40', () => {
    const out = homeSceneMediaInput(homeSceneMediaFormOf(film), { sceneRoom: 'attic', minor: 39 });
    expect(out).toEqual({ media: undefined, problems: [{ at: 'media', why: 'newer_home' }] });
  });

  it('says which step and why', () => {
    const at = (form: HomeSceneMediaStepForm[], sceneRoom: string | null) =>
      homeSceneMediaInput(form, { sceneRoom, minor: 40, choices }).problems;
    expect(at([{ player: null, act: null, room: 'attic' }], 'attic')).toEqual([
      { at: 'media.0', why: 'pick_player' },
    ]);
    expect(at([step({ act: { kind: 'display_power', on: true }, room: 'den' })], 'attic')).toEqual([
      { at: 'media.0', why: 'wrong_room' },
    ]);
    // The whole home's step whose player moved since it was set up.
    expect(at([step({ act: { kind: 'display_power', on: true }, room: 'den' })], null)).toEqual([
      { at: 'media.0', why: 'moved' },
    ]);
    expect(at([step({ act: { kind: 'set_volume', percent: 20 } })], 'attic')[0]?.at).toBe('media.0');
    expect(
      at(
        [
          step({
            player: 'den-speaker',
            room: 'den',
            act: { kind: 'group_join', leader: 'den-speaker', members: ['study-speaker'], crossRoom: true },
          }),
        ],
        'den',
      ),
    ).toEqual([{ at: 'media.0', why: 'cross_room' }]);
    const nine = new Array(SCENE_MEDIA_STEPS_MAX + 1).fill(
      step({ act: { kind: 'display_power', on: true } }),
    );
    expect(at(nine, 'attic')).toContainEqual({ at: 'media', why: 'too_many' });
  });

  it('says each reason in words, with the limit filled in', () => {
    expect(homeSceneMediaProblemText('too_many', { locale: 'en' })).toContain(String(SCENE_MEDIA_STEPS_MAX));
    expect(homeSceneMediaProblemText('too_many', { locale: 'nl' })).toContain(String(SCENE_MEDIA_STEPS_MAX));
    expect(homeSceneMediaProblemText('wrong_room', { locale: 'en' })).not.toMatch(/\{\w+\}/);
  });
});

describe('a press of a scene with player steps', () => {
  it('asks first only from 2.40, only when steps ask, and never from the home-screen widget', () => {
    const plan = homeScenePressPlan(FILM_NIGHT_SCENE as never, { minor: 40 });
    expect(plan).toMatchObject({ kind: 'ask', digest: FILM_NIGHT_SCENE.media.digest, asks: [1] });
    expect(homeScenePressPlan(FILM_NIGHT_SCENE as never, { minor: 39 })).toEqual({ kind: 'press' });
    expect(homeScenePressPlan(FILM_NIGHT_SCENE as never, { minor: 40, widget: true })).toEqual({
      kind: 'press',
    });
    expect(homeScenePressPlan(MORNING_RADIO_SCENE as never, { minor: 40 })).toEqual({ kind: 'press' });
    expect(homeScenePressPlan(null, { minor: 40 })).toEqual({ kind: 'press' });
  });

  it('sends the yes only with a digest and only to a Home box at 2.40', () => {
    const digest = FILM_NIGHT_SCENE.media.digest;
    expect(homeSceneApplyInput('hs_x', 'r1', digest, 40)).toEqual({
      scene: 'hs_x',
      request: 'r1',
      confirm: digest,
    });
    expect(homeSceneApplyInput('hs_x', 'r1', null, 40)).toEqual({ scene: 'hs_x', request: 'r1' });
    expect(homeSceneApplyInput('hs_x', 'r1', digest, 39)).toEqual({ scene: 'hs_x', request: 'r1' });
    expect(homeSceneApplyInput('hs_x', 'r1', digest, undefined)).toEqual({ scene: 'hs_x', request: 'r1' });
  });

  it('shows every step in the question, marking the ones that ask', () => {
    const view = homeSceneAskView({ name: 'Film night', steps: film, asks: [1] }, names, { locale: 'en' });
    expect(view.title).toContain('Film night');
    expect(view.steps.map((s) => s.asks)).toEqual([false, true, false]);
    expect(view.steps[1]?.text).toContain('Attic screen');
    expect(view.steps[0]?.roomName).toBe('Attic');
    expect(view.changed).toBeNull();
    const again = homeSceneAskView({ name: 'Film night', steps: film, asks: [1], changed: true }, names, {
      locale: 'nl',
    });
    expect(again.changed).not.toBeNull();
    expect(again.title).toContain('Film night');
  });

  it('tells each step’s outcome, never as done unless the Home box said so', () => {
    const media = FILM_NIGHT_WITHOUT_YES.output.media as never;
    const out = homeSceneMediaOutcomes(media, film, names, { locale: 'en' });
    expect(out.map((o) => [o.status, o.tone])).toEqual([
      ['done', 'ok'],
      ['not_done', 'bad'],
      ['done', 'ok'],
    ]);
    expect(out[1]?.why).toBe('needs_confirm');
    expect(out[1]?.text).toContain('Attic screen');
    const unsure = homeSceneMediaOutcomes(
      [{ index: 0, player: 'attic-projector', status: 'failed', why: 'timeout', uncertain: true }],
      null,
      names,
    );
    expect(unsure[0]).toMatchObject({ status: 'may_have_acted', tone: 'warn', text: 'Attic projector' });
    const sent = homeSceneMediaOutcomes(
      [{ index: 0, player: 'attic-screen', status: 'sent', why: null, uncertain: false }],
      null,
    );
    expect(sent[0]).toMatchObject({ status: 'on_its_way', text: 'attic-screen' });
    expect(homeSceneMediaOutcomes(undefined, film)).toEqual([]);
  });

  it('gathers the players that didn’t go and the reason they share', () => {
    expect(homeSceneMediaMissed(MORNING_RADIO_NOT_GRANTED.media as never)).toEqual({
      notDone: ['den-speaker'],
      unsure: [],
      shared: 'no_grant',
    });
    expect(homeSceneMediaMissed(FILM_NIGHT_WITHOUT_YES.output.media as never).shared).toBe('needs_confirm');
    const mixed = homeSceneMediaMissed([
      { player: 'a', status: 'refused', why: 'offline', uncertain: false },
      { player: 'b', status: 'refused', why: 'busy', uncertain: false },
      { player: 'c', status: 'failed', why: 'timeout', uncertain: true },
    ] as never);
    expect(mixed).toEqual({ notDone: ['a', 'b'], unsure: ['c'], shared: null });
    expect(homeSceneMediaMissed(null)).toEqual({ notDone: [], unsure: [], shared: null });
  });

  it('names players, the first few and the rest counted', () => {
    const text = homeSceneMediaPlayersText(['den-speaker', 'attic-screen', 'x'], names.player, {
      locale: 'en',
      most: 2,
    });
    expect(text).toContain('Den speaker');
    expect(text).toContain('Attic screen');
    expect(text).toContain('1');
    expect(text).not.toContain('x');
  });
});

describe('what a scene says of its player steps', () => {
  it('marks a button with steps, one that asks and one that waits for approval', () => {
    expect(homeSceneMediaBadge(FILM_NIGHT_SCENE as never)).toMatchObject({
      media: true,
      asks: true,
      waits: false,
    });
    expect(homeSceneMediaBadge(MORNING_RADIO_SCENE as never)).toMatchObject({
      media: true,
      asks: false,
      waits: true,
    });
    expect(homeSceneMediaBadge(FILM_NIGHT_SCENE as never, { locale: 'nl' }).label).toBeTruthy();
    expect(homeSceneMediaBadge({})).toEqual({ media: false, asks: false, waits: false, label: null });
  });

  it('notes waiting steps and the automations that run them, Review for owners and admins only', () => {
    const waiting = homeSceneMediaNotes(
      { ...(MORNING_RADIO_SCENE as never as { media: never }), usedBy: ['hr_morningaaaaaaaaaa'] },
      { minor: 40, role: 'member' },
    );
    expect(waiting.waits).toBeTruthy();
    expect(waiting.granted).toBeNull();
    expect(waiting.usedBy).toBeTruthy();
    expect(waiting.review).toBe(false);
    expect(homeSceneMediaNotes(FILM_NIGHT_SCENE as never, { minor: 40, role: 'owner' })).toMatchObject({
      waits: null,
      review: true,
      usedBy: null,
    });
    expect(homeSceneMediaNotes(FILM_NIGHT_SCENE as never, { minor: 39, role: 'owner' })).toEqual({
      waits: null,
      granted: null,
      usedBy: null,
      review: false,
    });
  });
});
