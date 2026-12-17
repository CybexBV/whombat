/**
 * Examples of Home API 2.40 in the made-up home of the media examples (Juniper Court, invented). Film night in the
 * attic dims the attic lights and then turns the projector on, lowers the screen and picks the projector's HDMI input;
 * the screen is Ask me, so a press asks first. Morning radio in the den has media steps only and no grant yet. Ivo, the
 * owner, presses film night and says yes; Noor, a member, presses it without a yes. An app of 2.39 sees film night as
 * its light alone and never sees morning radio. Every name, key, digest and time is invented. `examples.ts` puts these
 * with the rest.
 */
import { MEDIA_KEYS } from './media-examples.js';

const AT = '2026-12-17T20:30:00+01:00';

export const MEDIA_SCENE_IDS = {
  filmNight: 'hs_filmnightatticaa',
  morningRadio: 'hs_morningradiodena',
} as const;

export const MEDIA_SCENE_DIGESTS = {
  filmNight: '7d3e5a9c1b2f4e6a8c0d2e4f6a8b0c1d',
  morningRadio: '2b4d6f8a0c1e3a5c7e9f1b3d5f7a9c0e',
} as const;

const FILM_NIGHT_LIGHTS = [{ device: 'attic-lights', control: 'level', value: 15 }] as const;

/** Film night's media steps: projector on, screen down, then the projector's HDMI input. */
export const FILM_NIGHT_STEPS = [
  { player: MEDIA_KEYS.atticProjector, act: { kind: 'display_power', on: true }, room: 'attic' },
  {
    player: MEDIA_KEYS.atticScreen,
    act: { kind: 'screen_power', move: 'deploy', positionPct: 100 },
    room: 'attic',
  },
  { player: MEDIA_KEYS.atticProjector, act: { kind: 'select_source', source: 'hdmi-1' }, room: 'attic' },
] as const;

const MORNING_RADIO_STEPS = [
  { player: MEDIA_KEYS.denSpeaker, act: { kind: 'tune_radio', preset: 'jazz-fm' }, room: 'den' },
  { player: MEDIA_KEYS.denSpeaker, act: { kind: 'set_volume', percent: 20 }, room: 'den' },
] as const;

/** Film night as a person reads it from 2.40: the attic screen asks them first, and the owner's grant covers it. */
export const FILM_NIGHT_SCENE = {
  scene: MEDIA_SCENE_IDS.filmNight,
  name: 'Film night',
  says: 'The attic lights at 15 %, then the projector on, the screen down and the projector on HDMI 1.',
  room: 'attic',
  sets: FILM_NIGHT_LIGHTS,
  media: { steps: FILM_NIGHT_STEPS, digest: MEDIA_SCENE_DIGESTS.filmNight, asks: [1], granted: true },
  from: null,
  lastApplied: { at: '2026-12-16T21:02:00+01:00', by: { who: 'person', name: 'Ivo Brandt' } },
  problem: null,
  usedBy: [],
} as const;

/** Morning radio: media steps only, which nobody granted yet, so a press would refuse each (`no_grant`). */
export const MORNING_RADIO_SCENE = {
  scene: MEDIA_SCENE_IDS.morningRadio,
  name: 'Morning radio',
  says: 'The den speaker on Jazz FM at 20 %.',
  room: 'den',
  sets: [],
  media: { steps: MORNING_RADIO_STEPS, digest: MEDIA_SCENE_DIGESTS.morningRadio, asks: [], granted: false },
  from: null,
  lastApplied: null,
  problem: null,
  usedBy: [],
} as const;

/** The scenes a person reads from 2.40, and the same answer as an app of 2.39 hears it. */
export const MEDIA_SCENES_LIST = {
  scenes: [FILM_NIGHT_SCENE, MORNING_RADIO_SCENE],
  total: 2,
  next: null,
} as const;
export const MEDIA_SCENES_LIST_2_37 = {
  scenes: [
    {
      scene: FILM_NIGHT_SCENE.scene,
      name: FILM_NIGHT_SCENE.name,
      says: FILM_NIGHT_SCENE.says,
      room: FILM_NIGHT_SCENE.room,
      sets: FILM_NIGHT_SCENE.sets,
      from: FILM_NIGHT_SCENE.from,
      lastApplied: FILM_NIGHT_SCENE.lastApplied,
      problem: FILM_NIGHT_SCENE.problem,
      usedBy: FILM_NIGHT_SCENE.usedBy,
    },
  ],
  total: 1,
  next: null,
} as const;

/** The 2.40 calls that change: a draft with media steps, a press with a yes, and a press without one. */
export const MEDIA_SCENE_CALL_EXAMPLES = {
  'scenes.draft': {
    input: { name: 'Film night', room: 'attic', sets: FILM_NIGHT_LIGHTS, media: FILM_NIGHT_STEPS },
    output: {
      draft: 'hd_filmnightdraftaa',
      scene: null,
      name: 'Film night',
      says: FILM_NIGHT_SCENE.says,
      room: 'attic',
      sets: FILM_NIGHT_LIGHTS,
      media: FILM_NIGHT_STEPS,
      by: { who: 'person', name: 'Ivo Brandt' },
      until: '2026-12-18T20:30:00+01:00',
    },
  },
  scenes: { input: {}, output: MEDIA_SCENES_LIST },
  'scenes.apply': {
    input: {
      scene: MEDIA_SCENE_IDS.filmNight,
      request: 'film-night-ivo-0001',
      confirm: MEDIA_SCENE_DIGESTS.filmNight,
    },
    output: {
      scene: MEDIA_SCENE_IDS.filmNight,
      request: 'film-night-ivo-0001',
      outcome: 'on_its_way',
      values: [
        {
          value: 'attic-lights.level',
          outcome: 'confirmed',
          reading: { kind: 'number', value: 15, unit: '%' },
        },
      ],
      media: [
        { index: 0, player: MEDIA_KEYS.atticProjector, status: 'confirmed', why: null, uncertain: false },
        { index: 1, player: MEDIA_KEYS.atticScreen, status: 'sent', why: null, uncertain: false },
        { index: 2, player: MEDIA_KEYS.atticProjector, status: 'confirmed', why: null, uncertain: false },
      ],
      at: AT,
      again: false,
    },
  },
} as const;

/** Noor, a member, presses film night without a yes: the screen asks first, so it stays up and the rest goes on. */
export const FILM_NIGHT_WITHOUT_YES = {
  input: { scene: MEDIA_SCENE_IDS.filmNight, request: 'film-night-noor-0001' },
  output: {
    scene: MEDIA_SCENE_IDS.filmNight,
    request: 'film-night-noor-0001',
    outcome: 'partly',
    values: [
      {
        value: 'attic-lights.level',
        outcome: 'confirmed',
        reading: { kind: 'number', value: 15, unit: '%' },
      },
    ],
    media: [
      { index: 0, player: MEDIA_KEYS.atticProjector, status: 'confirmed', why: null, uncertain: false },
      { index: 1, player: MEDIA_KEYS.atticScreen, status: 'refused', why: 'needs_confirm', uncertain: false },
      { index: 2, player: MEDIA_KEYS.atticProjector, status: 'confirmed', why: null, uncertain: false },
    ],
    at: AT,
    again: false,
  },
} as const;

/** Morning radio pressed before anyone granted it: nothing it can do, said step by step. */
export const MORNING_RADIO_NOT_GRANTED = {
  scene: MEDIA_SCENE_IDS.morningRadio,
  request: 'morning-radio-0001',
  outcome: 'partly',
  values: [],
  media: [
    { index: 0, player: MEDIA_KEYS.denSpeaker, status: 'refused', why: 'no_grant', uncertain: false },
    { index: 1, player: MEDIA_KEYS.denSpeaker, status: 'refused', why: 'cancelled', uncertain: false },
  ],
  at: AT,
  again: false,
} as const;

/** Inputs and answers the contract refuses, with why. */
export const MEDIA_SCENE_REFUSED = [
  {
    call: 'scenes.draft',
    input: {
      name: 'Film night',
      room: 'attic',
      sets: [],
      media: [{ player: MEDIA_KEYS.denTv, act: { kind: 'display_power', on: true }, room: 'den' }],
    },
    why: 'a room’s scene acts in that room only',
  },
  {
    call: 'scenes.draft',
    input: {
      name: 'Speakers together',
      room: 'den',
      sets: [],
      media: [
        {
          player: MEDIA_KEYS.denSpeaker,
          act: {
            kind: 'group_join',
            leader: MEDIA_KEYS.denSpeaker,
            members: [MEDIA_KEYS.kitchenSpeaker],
            crossRoom: true,
          },
          room: 'den',
        },
      ],
    },
    why: 'a room’s scene never joins players of other rooms',
  },
  {
    call: 'scenes.draft',
    input: {
      name: 'Too much',
      room: 'attic',
      sets: [],
      media: Array.from({ length: 9 }, () => FILM_NIGHT_STEPS[0]),
    },
    why: 'at most eight media steps',
  },
  {
    call: 'scenes.draft',
    input: {
      name: 'No room',
      room: null,
      sets: [],
      media: [{ player: MEDIA_KEYS.denSpeaker, act: { kind: 'set_mute', muted: true } }],
    },
    why: 'each step pins its room',
  },
  {
    call: 'scenes.draft',
    input: {
      name: 'Address',
      room: 'den',
      sets: [],
      media: [
        {
          player: MEDIA_KEYS.denSpeaker,
          act: { kind: 'set_mute', muted: true },
          room: 'den',
          host: '10.100.0.21',
        },
      ],
    },
    why: 'nothing but the operator’s keys',
  },
  {
    call: 'scenes.draft',
    input: { name: 'Empty', room: 'den', sets: [], media: [] },
    why: 'a scene does something',
  },
  {
    call: 'scenes.apply',
    input: { scene: MEDIA_SCENE_IDS.filmNight, request: 'film-night-ivo-0002', confirm: true },
    why: 'a yes names the steps it saw',
  },
] as const;
