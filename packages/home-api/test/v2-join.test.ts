import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha2.js';
import {
  cpaceInitiatorFinish,
  cpaceInitiatorStart,
  cpaceLvCat,
  cpaceResponderRespond,
} from '@whombat/protocol/claim';
import { fingerprint } from '@whombat/secure-channel';
import { describe, expect, it } from 'vitest';
import { PAIR_VECTOR } from '../src/examples.js';
import { homePairCpaceInputs } from '../src/pairing.js';
import {
  CALL_EXAMPLES,
  CLAIM_RUN,
  FINGERPRINTS,
  HOME_BOX,
  JOIN_RUN,
  KEYS,
  OTHER_JOINS,
} from '../src/v2/examples.js';
import {
  AppFrame,
  CLAIM_JOBS,
  HOME_CALLS,
  HOME_JOIN_CI_TAG,
  HOME_JOIN_CONFIRM_INFO,
  HOME_JOIN_ROLES,
  homeJoinCpaceInputs,
  JOIN_START,
  type JoinFrame,
  JoinFrame as JoinFrameSchema,
  type JoinSide,
  type JoinState,
  joinStep,
  LinkFrame,
  shortFingerprint,
} from '../src/v2/index.js';

const utf8 = (text: string) => new TextEncoder().encode(text);
const hex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
const b64u = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

function tags(info: string, isk: Uint8Array, transcript: Uint8Array) {
  const k = hkdf(sha512, isk, undefined, utf8(info), 64);
  const tag = (role: string) =>
    b64u(hmac(sha512, k, Uint8Array.from([...utf8(role), ...transcript])).subarray(0, 32));
  return { joiner: tag(HOME_JOIN_ROLES.joiner), homeBox: tag(HOME_JOIN_ROLES.homeBox) };
}

type Run = typeof CLAIM_RUN | typeof JOIN_RUN;

/** Both sides of a recorded run, from its scalars: what each sends, and the tags each makes. */
function replayCpace(run: Run, letters: string = run.letters) {
  const joinerInputs = homeJoinCpaceInputs({ ...run, letters });
  const boxInputs = homeJoinCpaceInputs(run);
  const joiner = cpaceInitiatorStart(joinerInputs, () => hex(run.joinerScalar));
  const box = cpaceResponderRespond(boxInputs, joiner.share, () => hex(run.homeBoxScalar));
  const finished = cpaceInitiatorFinish(joiner, box.share);
  return {
    joinerShare: b64u(joiner.share),
    homeBoxShare: b64u(box.share),
    joinerSide: tags(HOME_JOIN_CONFIRM_INFO, finished.isk, finished.transcript),
    boxSide: tags(HOME_JOIN_CONFIRM_INFO, box.isk, box.transcript),
  };
}

/** Walks frames through `joinStep` as both sides do; the state after each, or where it stopped. */
function walk(frames: readonly { from: string; frame: unknown }[], start: JoinState = JOIN_START) {
  let state: JoinState | null = start;
  const seen: string[] = [];
  for (const { from, frame } of frames) {
    if (!state) break;
    state = joinStep(state, from as JoinSide, JoinFrameSchema.parse(frame));
    seen.push(state?.at ?? 'out_of_order');
  }
  return { state, seen };
}

describe.each([
  ['the first person claims the Home box', CLAIM_RUN],
  ['a second person joins by the letters', JOIN_RUN],
])('the recorded join run: %s', (_name, run) => {
  it('binds the letters, both keys and the pairId with 2’s own tag', () => {
    const inputs = homeJoinCpaceInputs(run);
    expect(inputs.prs).toEqual(utf8(run.letters));
    expect(inputs.ci).toEqual(
      cpaceLvCat(utf8(HOME_JOIN_CI_TAG), utf8(run.homeBoxPeerId), utf8(run.joinerPeerId)),
    );
    expect(inputs.sid).toEqual(utf8(run.pairId));
  });

  it('gives the recorded shares and tags on both sides, and the frames carry them', () => {
    const replay = replayCpace(run);
    expect(replay.joinerShare).toBe(run.joinerShare);
    expect(replay.homeBoxShare).toBe(run.homeBoxShare);
    expect(replay.joinerSide).toEqual(replay.boxSide);
    expect(replay.joinerSide).toEqual({ joiner: run.joinerConfirm, homeBox: run.homeBoxConfirm });
    const byT = Object.fromEntries(run.frames.map(({ frame }) => [frame.t, frame])) as Record<
      string,
      JoinFrame
    >;
    expect(byT.pair_ready).toMatchObject({ pairId: run.pairId });
    expect(byT.join_start).toMatchObject({ share: run.joinerShare });
    expect(byT.join_share).toMatchObject({ share: run.homeBoxShare });
    expect(byT.join_confirm).toMatchObject({ confirm: run.joinerConfirm });
    expect(byT.join_proved).toMatchObject({ confirm: run.homeBoxConfirm });
  });

  it('runs its frames in order to the end', () => {
    expect(walk(run.frames).state?.at).toBe('done');
  });

  it('gives wrong letters other tags, so the Home box refuses them', () => {
    const wrong = replayCpace(run, 'KXQMTW');
    expect(wrong.joinerSide.joiner).not.toBe(wrong.boxSide.joiner);
  });
});

describe('joining', () => {
  it('records the claim and the join with each side’s own made-up keys', () => {
    expect(CLAIM_RUN.homeBoxPeerId).toBe(PAIR_VECTOR.homeBoxPeerId);
    expect(fingerprint(HOME_BOX.key)).toBe(HOME_BOX.fingerprint);
    for (const [who, fp] of Object.entries(FINGERPRINTS))
      expect(fingerprint(KEYS[who as keyof typeof FINGERPRINTS])).toBe(fp);
  });

  it('never takes a 1.x pairing for a 2.x join', () => {
    const ours = homeJoinCpaceInputs({ ...PAIR_VECTOR, joinerPeerId: PAIR_VECTOR.whombatPeerId });
    expect(ours.ci).not.toEqual(homePairCpaceInputs(PAIR_VECTOR).ci);
    expect(HOME_JOIN_CONFIRM_INFO).not.toBe('whombat-home-pair-confirm/1');
  });

  it('makes the first person the owner, with no one to ask, and everyone after wait for the owner', () => {
    const claimed = walk(CLAIM_RUN.frames.slice(0, 5)).state;
    expect(claimed?.claimed).toBe(false);
    const waitInstead = { from: 'home_box', frame: JOIN_RUN.frames[5]?.frame };
    expect(walk([...CLAIM_RUN.frames.slice(0, 5), waitInstead]).seen.at(-1)).toBe('out_of_order');

    const joinedStraight = { from: 'home_box', frame: JOIN_RUN.frames[6]?.frame };
    expect(walk([...JOIN_RUN.frames.slice(0, 5), joinedStraight]).seen.at(-1)).toBe('out_of_order');
    const asOwner = { from: 'home_box', frame: CLAIM_RUN.frames[5]?.frame };
    expect(walk([...JOIN_RUN.frames.slice(0, 6), asOwner]).seen.at(-1)).toBe('out_of_order');
  });

  it('lets the joiner prove the letters before the Home box, and the recovery code only after both', () => {
    const [ready, start, share, confirm, proved] = JOIN_RUN.frames;
    expect(walk([ready, start, share, proved] as never).seen.at(-1)).toBe('out_of_order');
    const recoverStart = { from: 'joiner', frame: { ...start?.frame, as: 'recover' } };
    const recover = { from: 'joiner', frame: OTHER_JOINS[1] };
    expect(walk([ready, recoverStart, share, recover] as never).seen.at(-1)).toBe('out_of_order');
    const back = walk([
      ready,
      recoverStart,
      share,
      confirm,
      proved,
      recover,
      { from: 'home_box', frame: CLAIM_RUN.frames[5]?.frame },
    ] as never);
    expect(back.state?.at).toBe('done');
    // Nobody gets back a Home box that has no owner yet.
    expect(walk([CLAIM_RUN.frames[0], recoverStart] as never).seen.at(-1)).toBe('out_of_order');
  });

  it('takes an invite only on a Home box with an owner, and without letters', () => {
    const invite = { from: 'joiner', frame: OTHER_JOINS[0] };
    // Teo's browser is already his way in; only the office Whombat's link is new.
    const done = {
      from: 'home_box',
      frame: {
        ...JOIN_RUN.frames[6]?.frame,
        link: { way: 'hw_teoofficewhombaa', key: KEYS.teoOfficeWhombat, jobs: [] },
      },
    };
    expect(walk([JOIN_RUN.frames[0], invite, done] as never).state?.at).toBe('done');
    // The owner adds her own office Whombat the same way, and stays the owner.
    const ownersDone = { from: 'home_box', frame: CLAIM_RUN.frames[5]?.frame };
    expect(walk([JOIN_RUN.frames[0], invite, ownersDone] as never).state?.at).toBe('done');
    // A new person who proved the letters never comes out the owner.
    expect(walk([...JOIN_RUN.frames.slice(0, 6), ownersDone]).seen.at(-1)).toBe('out_of_order');
    expect(walk([CLAIM_RUN.frames[0], invite] as never).seen.at(-1)).toBe('out_of_order');
  });

  it('lets the Home box refuse at any step until it is done', () => {
    const refusal = { from: 'home_box', frame: { t: 'join_refused', reason: 'wrong_letters' } };
    expect(walk([...JOIN_RUN.frames.slice(0, 4), refusal]).state?.at).toBe('refused');
    expect(walk([...JOIN_RUN.frames, refusal]).seen.at(-1)).toBe('out_of_order');
  });

  it('shows the owner the joiner’s key as the joiner sees it, and records the owner’s yes in her own session', () => {
    expect(CALL_EXAMPLES.joins.output.joins[0]?.fingerprint).toBe(shortFingerprint(FINGERPRINTS.teoBrowser));
    for (const { frame } of JOIN_RUN.owner) AppFrame.parse(frame);
    const approve = JOIN_RUN.owner.find((f) => f.frame.t === 'call' && f.frame.call === 'joins.approve');
    expect(approve).toBeDefined();
    expect(HOME_CALLS['joins.approve'].need).toBe('owner');
    const done = JOIN_RUN.frames.at(-1)?.frame;
    const approved = CALL_EXAMPLES['joins.approve'].output;
    expect(done).toMatchObject({
      person: approved.person,
      role: approved.role,
      way: approved.ways[0]?.way,
      link: { way: approved.ways[1]?.way },
    });
  });

  it('lets the joining app be a phone or a browser, never a Whombat', () => {
    const start = JOIN_RUN.frames[1]?.frame;
    for (const kind of ['phone', 'browser'])
      expect(JoinFrameSchema.safeParse({ ...start, joiner: { kind, device: 'Laptop' } }).success).toBe(true);
    expect(JoinFrameSchema.safeParse({ ...start, joiner: { kind: 'whombat', device: 'W' } }).success).toBe(
      false,
    );
    expect(JoinFrameSchema.safeParse({ ...start, link: null }).success).toBe(true);
  });

  for (const [what, run] of [
    ['the claim', CLAIM_RUN],
    ['the join', JOIN_RUN],
  ] as const) {
    describe(`after ${what}`, () => {
      const start = JoinFrameSchema.parse(run.frames[1]?.frame);
      const done = JoinFrameSchema.parse(run.frames.at(-1)?.frame);
      if (start.t !== 'join_start' || done.t !== 'join_done') throw new Error('not a join');

      it('the joiner is the app, carried by the Whombat it names', () => {
        expect(run.joinerPeerId).not.toBe(start.link?.key);
        expect(Object.values(KEYS)).toContain(run.joinerPeerId);
        const open = run.whombat.find((c) => c.call === 'tunnel.open');
        expect(HOME_CALLS['tunnel.open'].input.parse(open?.input)).toEqual({
          to: 'letters',
          box: HOME_BOX.handle,
        });
        expect(HOME_CALLS['tunnel.open'].whombatOwner).toBe(false);
      });

      it('the app opens its own session at once with the key it joined with, no passkey needed', () => {
        const [ready, hello, welcome] = run.session.map(({ frame }) => AppFrame.parse(frame));
        expect(ready?.t).toBe('app_ready');
        expect(hello).toMatchObject({ t: 'app_hello', app: { kind: start.joiner.kind } });
        expect(hello && 'passkey' in hello).toBe(false);
        expect(welcome).toMatchObject({
          t: 'app_welcome',
          you: { person: done.person, role: done.role },
          way: done.way,
        });
      });

      it('the named Whombat opens the link as the same person, with the jobs the join gave it', () => {
        expect(done.link?.key).toBe(start.link?.key);
        const add = run.whombat.find((c) => c.call === 'boxes.add');
        HOME_CALLS['boxes.add'].input.parse(add?.input);
        HOME_CALLS['boxes.add'].output.parse(add?.output);
        expect(HOME_CALLS['boxes.add'].whombatOwner).toBe(true);
        const [hello, welcome] = run.link.map(({ frame }) => LinkFrame.parse(frame));
        expect(hello?.t).toBe('hello');
        expect(welcome).toMatchObject({
          t: 'welcome',
          link: { person: done.person, role: done.role, way: done.link?.way, jobs: done.link?.jobs },
        });
      });
    });
  }

  it('gives the owner’s first link every job and a joiner’s none', () => {
    const claimed = JoinFrameSchema.parse(CLAIM_RUN.frames.at(-1)?.frame);
    const joined = JoinFrameSchema.parse(JOIN_RUN.frames.at(-1)?.frame);
    expect(claimed.t === 'join_done' && claimed.link?.jobs).toEqual(CLAIM_JOBS);
    expect(joined.t === 'join_done' && joined.link?.jobs).toEqual([]);
  });

  it('lets a new owner, straight after the claim, add a passkey and invite', () => {
    const asked = CLAIM_RUN.session.find((f) => f.frame.t === 'call');
    expect(asked?.frame).toMatchObject({ call: 'me.passkey.begin' });
    expect(HOME_CALLS['me.passkey.begin'].answeredBy).toBe('home_box');
    expect(HOME_CALLS['invites.make'].need).toBe('owner');
  });
});
