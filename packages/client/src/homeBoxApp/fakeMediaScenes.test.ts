/**
 * The made-up Home box's scenes with player steps (Home API 2.40) keep to the contract: steps are checked when drafted
 * and kept when saved, each person reads whether steps ask them and whether the grant covers them, a press runs values
 * and then steps once each, only a yes that names today's digest lets an Ask me step act, an app below 2.40 never sees
 * or changes a step, and a deleted scene takes its grant with it. The household and its players are invented.
 */
import {
  type ControlInput,
  type HomeCallOutput,
  type MediaReviewOutput,
  SceneApplyOutput,
  SceneDraft,
  SceneRow,
  ScenesList,
} from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { id16 } from '../homeBox/fakeRuleSeeds';
import { createFakeHomeRules } from '../homeBox/fakeRules';
import { createFakeHomeApp } from './fake';
import { createDemoMedia } from './fakeMedia';

const FILM = id16('hs', 'filmnight');
const RADIO = id16('hs', 'morningradio');

type Who = { role: 'owner' | 'admin' | 'member'; name: string; person: string; minor: number };
const OWNER: Who = { role: 'owner', name: 'Mara Okafor', person: 'mara', minor: 40 };
const MEMBER: Who = { role: 'member', name: 'Teo Okafor', person: 'teo', minor: 40 };
const OLDER: Who = { ...OWNER, minor: 39 };

/** The made-up home's scenes and players, wired as the fake Home boxes wire them. */
function home(o: { paused?: boolean } = {}) {
  const time = Date.parse('2026-12-17T19:30:00Z');
  const now = () => new Date(time);
  const sent: ControlInput[] = [];
  let paused = o.paused ?? false;
  const rules = createFakeHomeRules({
    now,
    seedMediaScenes: true,
    mediaRoom: (player) => media.room(player),
    sceneMedia: () => media.scenes,
    control: async (input) => {
      if (paused) throw { error: { code: 'paused', since: now().toISOString(), by: null } };
      sent.push(input);
      return { outcome: 'confirmed', reading: null } as never;
    },
  });
  const media = createDemoMedia({
    seedMediaScenes: true,
    now: () => now().toISOString(),
    role: (id) => (id === 'mara' ? 'owner' : id === 'teo' ? 'member' : undefined),
    rule: (id) => rules.workshop.get(id)?.body,
    scene: (id) => rules.hasScene(id),
    imported: () => false,
    backupsOn: () => true,
    pause: () => (paused ? 'paused' : null),
    changed: () => {},
  });
  const call = async (name: string, input: Record<string, unknown>, who: Who = OWNER) => {
    const out = await rules.answer(name, input, who);
    if (!out) throw new Error(`not a scenes call: ${name}`);
    if (!out.ok) throw out.error;
    return out.output;
  };
  const refusal = (name: string, input: Record<string, unknown>, who: Who = OWNER) =>
    call(name, input, who).then(
      () => null,
      (e: unknown) => e as { code: string; paths?: string[] },
    );
  const scene = async (id: string, who: Who = OWNER) =>
    ScenesList.parse(await call('scenes', {}, who)).scenes.find((s) => s.scene === id);
  const grant = async (id: string) => {
    const review = (await media.answer(
      'media.review',
      { subject: { scene: id } },
      'mara',
      'owner',
      'home_network',
    )) as MediaReviewOutput;
    if (review.status !== 'review') throw new Error(review.status);
    return media.answer(
      'media.grant',
      { subject: { scene: id }, reviewed: review.review, days: null },
      'mara',
      'owner',
      'home_network',
    );
  };
  let n = 0;
  const press = async (id: string, confirm?: string, who: Who = OWNER, request = `press-000${++n}`) =>
    SceneApplyOutput.parse(
      await call('scenes.apply', { scene: id, request, ...(confirm ? { confirm } : {}) }, who),
    ) as HomeCallOutput<'scenes.apply'>;
  return {
    rules,
    media,
    sent,
    call,
    refusal,
    scene,
    grant,
    press,
    pause: (on: boolean) => {
      paused = on;
    },
  };
}

describe('a scene’s player steps on the made-up Home box', () => {
  it('serves the rehearsed scenes only on request and keeps their player steps off an older app', async () => {
    const read = async (seedMediaScenes: boolean, minor: number) => {
      const { session } = createFakeHomeApp({ seedMediaScenes, minor });
      return (await session.call('scenes', { limit: 100 })).scenes;
    };
    expect((await read(false, 40)).some((s) => s.scene === FILM)).toBe(false);
    const scenes = await read(true, 40);
    expect(scenes.find((s) => s.scene === FILM)?.media?.asks).toEqual([1]);
    expect(scenes.find((s) => s.scene === RADIO)?.media?.steps.length).toBeGreaterThan(0);
    const older = await read(true, 39);
    expect(older.find((s) => s.scene === FILM)?.media).toBeUndefined();
    expect(older.some((s) => s.scene === RADIO)).toBe(false);
  });

  it('shows each person the steps, which ask them first, and whether the grant covers them', async () => {
    const h = home();
    const film = SceneRow.parse(await h.scene(FILM));
    expect(film.media?.steps).toHaveLength(3);
    expect(film.media?.digest).toMatch(/^[0-9a-f]{32}$/);
    // The attic screen is Ask me: its step asks first.
    expect(film.media?.asks).toEqual([1]);
    expect(film.media?.granted).toBe(false);
    expect((await h.scene(RADIO))?.sets).toEqual([]);
    // A screen's room buttons press values only, so a scene of player steps alone isn't one.
    expect(h.rules.roomScenes('study').map((s) => s.scene)).not.toContain(RADIO);
    expect((await h.grant(FILM)) as { status: string }).toMatchObject({ status: 'granted' });
    expect((await h.scene(FILM))?.media?.granted).toBe(true);
  });

  it('runs values and then each step once, an Ask me step only with a yes that names today’s steps', async () => {
    const h = home();
    const before = await h.press(FILM);
    expect(before.outcome).toBe('partly');
    expect(before.values.map((v) => v.outcome)).toEqual(['confirmed']);
    // Nothing granted yet: no step acts, and a later step on a player whose step didn't go is cancelled.
    expect(before.media?.map((m) => m.why)).toEqual(['no_grant', 'no_grant', 'cancelled']);
    await h.grant(FILM);
    const digest = (await h.scene(FILM))?.media?.digest as string;
    const without = await h.press(FILM);
    expect(without.outcome).toBe('partly');
    expect(without.media?.map((m) => m.status)).toEqual(['confirmed', 'refused', 'confirmed']);
    expect(without.media?.[1]?.why).toBe('needs_confirm');
    const stale = await h.press(FILM, '0123456789abcdef0123456789abcdef');
    expect(stale.media?.[1]?.why).toBe('needs_confirm');
    const yes = await h.press(FILM, digest);
    expect(yes.media?.every((m) => m.status === 'confirmed' || m.status === 'sent')).toBe(true);
    expect(yes.outcome).not.toBe('partly');
    // The same request again sends nothing more and answers as the first.
    const values = h.sent.length;
    const again = await h.press(FILM, digest, OWNER, 'press-again');
    const twice = await h.press(FILM, digest, OWNER, 'press-again');
    expect(twice).toMatchObject({ again: true, media: again.media });
    expect(h.sent.length).toBe(values + 1);
  });

  it('refuses a press of player steps only while control is paused', async () => {
    const h = home({ paused: true });
    await h.grant(RADIO);
    expect(await h.refusal('scenes.apply', { scene: RADIO, request: 'radio-paused' })).toMatchObject({
      code: 'paused',
    });
    h.pause(false);
    const radio = await h.press(RADIO, undefined, MEMBER);
    expect(radio.values).toEqual([]);
    expect(radio.media).toHaveLength(2);
  });

  it('checks steps when drafted and keeps them when saved', async () => {
    const h = home();
    const steps = [
      { player: 'study-speaker', act: { kind: 'tune_radio', preset: 'news-dab' }, room: 'study' },
    ];
    const draft = SceneDraft.parse(
      await h.call('scenes.draft', { name: 'News', room: 'study', sets: [], media: steps }),
    );
    expect(draft.media).toEqual(steps);
    expect(draft.says).toMatch(/player step/);
    const saved = SceneRow.parse(await h.call('scenes.save', { draft: draft.draft }));
    expect(saved.media?.steps).toEqual(steps);
    expect((await h.scene(saved.scene))?.media?.steps).toEqual(steps);
    // An edit that leaves the steps as they are keeps them.
    const renamed = SceneDraft.parse(
      await h.call('scenes.draft', {
        scene: saved.scene,
        name: 'Radio news',
        room: 'study',
        sets: [],
        media: steps,
      }),
    );
    await h.call('scenes.save', { draft: renamed.draft });
    expect((await h.scene(saved.scene))?.media?.steps).toEqual(steps);
    // A player Home doesn't have, or one that isn't in the room the step expects, is refused where it is.
    const unknown = [{ ...steps[0], player: 'garage-speaker' }];
    expect(
      await h.refusal('scenes.draft', { name: 'X', room: 'study', sets: [], media: unknown }),
    ).toMatchObject({
      code: 'invalid_input',
      paths: ['media.0'],
    });
    const moved = [
      steps[0],
      { player: 'attic-projector', act: { kind: 'display_power', on: true }, room: 'den' },
    ];
    expect(await h.refusal('scenes.draft', { name: 'X', room: null, sets: [], media: moved })).toMatchObject({
      code: 'invalid_input',
      paths: ['media.1'],
    });
    expect(
      await h.refusal('scenes.draft', { name: 'X', room: 'study', sets: [], media: steps }, MEMBER),
    ).toMatchObject({ code: 'not_allowed' });
  });

  it('keeps an app below 2.40 from seeing, pressing or changing a scene’s steps', async () => {
    const h = home();
    const list = ScenesList.parse(await h.call('scenes', {}, OLDER));
    expect(list.scenes.map((s) => s.scene)).not.toContain(RADIO);
    expect(list.scenes.find((s) => s.scene === FILM)).not.toHaveProperty('media');
    expect(list.total).toBe(list.scenes.length);
    const digest = (await h.scene(FILM))?.media?.digest as string;
    expect(
      await h.refusal('scenes.apply', { scene: FILM, request: 'older-press-1', confirm: digest }, OLDER),
    ).toMatchObject({
      code: 'invalid_input',
      paths: ['confirm'],
    });
    const values = SceneApplyOutput.parse(
      await h.call('scenes.apply', { scene: FILM, request: 'older-press-2' }, OLDER),
    );
    expect(values).not.toHaveProperty('media');
    expect(values.values).toHaveLength(1);
    expect(await h.refusal('scenes.apply', { scene: RADIO, request: 'older-press-3' }, OLDER)).toMatchObject({
      code: 'unsupported_version',
    });
    const film = await h.scene(FILM);
    expect(
      await h.refusal(
        'scenes.draft',
        { scene: FILM, name: 'Cinema', room: null, sets: film?.sets ?? [] },
        OLDER,
      ),
    ).toMatchObject({ code: 'unsupported_version' });
    expect(
      await h.refusal(
        'scenes.draft',
        { name: 'X', room: null, sets: film?.sets ?? [], media: film?.media?.steps ?? [] },
        OLDER,
      ),
    ).toMatchObject({ code: 'invalid_input', paths: ['media'] });
    // Nor may it newly apply such a scene from an automation.
    const body = {
      kind: 'steps',
      when: [{ on: 'start' }],
      onlyIf: [],
      do: [{ do: 'scene', scene: FILM }],
      until: null,
    };
    expect(await h.refusal('rules.draft', { name: 'Films', body, takesOver: [] }, OLDER)).toMatchObject({
      code: 'unsupported_version',
    });
    // A press still finds every step where it was: nothing was lost.
    expect((await h.scene(FILM))?.media?.steps).toHaveLength(3);
  });

  it('takes a deleted scene’s grant with it', async () => {
    const h = home();
    await h.grant(FILM);
    await h.call('scenes.delete', { scene: FILM });
    expect(
      await h.media.answer('media.review', { subject: { scene: FILM } }, 'mara', 'owner', 'home_network'),
    ).toMatchObject({ status: 'refused', why: 'unknown_subject' });
    expect(h.media.scenes.steps(FILM)).toBeUndefined();
  });
});
