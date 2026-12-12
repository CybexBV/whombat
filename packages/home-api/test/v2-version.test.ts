import { describe, expect, it } from 'vitest';
import { LINK_EXAMPLES as LINK_1, PAIR_EXAMPLES as PAIR_1 } from '../src/examples.js';
import {
  HOME_API as HOME_API_1,
  HOME_LINK_PROLOGUE,
  HOME_PAIR_PROLOGUE,
  HomeAnswer as HomeAnswer1,
  HomeBoxTxt as HomeBoxTxt1,
  homeApiAgreement,
  LinkFrame as LinkFrame1,
  PairFrame as PairFrame1,
} from '../src/index.js';
import { APP_EXAMPLES, CLAIM_RUN, FROM_1X, JOIN_REFUSALS } from '../src/v2/examples.js';
import {
  answerHello,
  HOME_API,
  HOME_APP_PROLOGUE,
  HOME_BOX_PORTS,
  HOME_LETTERS_PROLOGUE,
  HOME_LINK_PROLOGUE as HOME_LINK_PROLOGUE_2,
  HOME_RELAY_PREFACE_MAX,
  HomeAnswer,
  HomeBoxTxt,
  homeRelayPreface,
  JoinFrame,
  LinkFrame,
  readAppReady,
  readHomeRelayPreface,
  readReady,
} from '../src/v2/index.js';

describe('Home API 2 and 1.x refuse each other cleanly', () => {
  it('is a new major', () => {
    expect(HOME_API).toEqual({ major: 2, minor: 11 });
    expect(HOME_API_1.major).toBe(1);
    expect(homeApiAgreement(HOME_API_1, HOME_API)).toEqual({ ok: false, whoMustUpdate: 'whombat' });
    expect(homeApiAgreement(HOME_API, HOME_API_1)).toEqual({ ok: false, whoMustUpdate: 'home_box' });
  });

  it('keeps the link’s and the letters’ prologues, so the refusal comes in a frame, not a failed handshake', () => {
    expect(HOME_LINK_PROLOGUE_2).toBe(HOME_LINK_PROLOGUE);
    expect(HOME_LETTERS_PROLOGUE).toBe(HOME_PAIR_PROLOGUE);
    expect(HOME_APP_PROLOGUE).not.toBe(HOME_LINK_PROLOGUE);
  });

  it('announces a 2.x Home box in a way a 1.x Whombat still finds, so it hears the version when it tries', () => {
    const txt = { api: '2.0', state: 'waiting', box: 'nhzrp4zb', claimed: 'yes' };
    expect(HomeBoxTxt.parse(txt)).toEqual(txt);
    expect(HomeBoxTxt1.safeParse(txt).success).toBe(true);
    expect(HomeBoxTxt.safeParse({ ...txt, state: 'paired' }).success).toBe(false);
  });

  it('a 2.x Home box refuses a 1.x Whombat’s hello in a frame 1.x reads', () => {
    const answer = answerHello(FROM_1X.hello, HOME_API);
    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(LinkFrame.parse(answer.refused)).toEqual(answer.refused);
    expect(LinkFrame1.parse(answer.refused)).toEqual({
      t: 'refused',
      reason: 'unsupported_version',
      api: HOME_API,
      whoMustUpdate: 'whombat',
    });
  });

  it('a 1.x Home box’s refusal of a 2.x hello reads in 2.x and says the Home box must update', () => {
    const hello = { t: 'hello', api: HOME_API, whombat: { version: '3.270.0' } } as const;
    expect(LinkFrame.safeParse(hello).success).toBe(true);
    // A 1.x Home box reads 2.x's hello (its shape is 1.x's) …
    expect(LinkFrame1.safeParse(hello).success).toBe(true);
    const agreement = homeApiAgreement(hello.api, HOME_API_1);
    expect(agreement).toEqual({ ok: false, whoMustUpdate: 'home_box' });
    // … and refuses it with 1.x's frame, which 2.x reads.
    const refused = {
      t: 'refused',
      reason: 'unsupported_version',
      api: HOME_API_1,
      whoMustUpdate: 'home_box',
    };
    expect(LinkFrame1.safeParse(refused).success).toBe(true);
    expect(LinkFrame.parse(refused)).toEqual(refused);
    // 2.x's own answer to a 2.x hello goes on.
    expect(answerHello(hello, HOME_API)).toEqual({ ok: true, minor: HOME_API.minor });
  });

  it('a 1.x Whombat reads a 2.x Home box’s first letters frame and stops: Whombat must update', () => {
    const ready = CLAIM_RUN.frames[0]?.frame;
    const asOneX = PairFrame1.parse(ready);
    expect(asOneX.t).toBe('pair_ready');
    if (asOneX.t !== 'pair_ready') return;
    expect(homeApiAgreement(HOME_API_1, asOneX.api)).toEqual({ ok: false, whoMustUpdate: 'whombat' });
  });

  it('a 2.x Home box refuses a 1.x pairing start in 1.x’s own words', () => {
    const start = PAIR_1.find((f) => f.t === 'pair_start');
    expect(JoinFrame.safeParse(start).success).toBe(false);
    const refusal = JOIN_REFUSALS.find((f) => f.t === 'pair_refused' && f.reason === 'unsupported_version');
    expect(PairFrame1.parse(refusal)).toEqual(refusal);
    expect(JoinFrame.parse(refusal)).toEqual(refusal);
  });

  it('a 2.x joiner reads a 1.x Home box’s first letters frame and stops: the Home box must update', () => {
    const ready1 = PAIR_1.find((f) => f.t === 'pair_ready');
    expect(readReady(ready1, HOME_API)).toEqual({ ok: false, whoMustUpdate: 'home_box' });
    expect(readReady(CLAIM_RUN.frames[0]?.frame, HOME_API)).toEqual({
      ok: true,
      claimed: false,
      pairId: CLAIM_RUN.pairId,
    });
    expect(readReady({ ...CLAIM_RUN.frames[0]?.frame, api: { major: 3, minor: 0 } }, HOME_API)).toEqual({
      ok: false,
      whoMustUpdate: 'whombat',
    });
  });

  it('a 2.x Whombat answers a 1.x app in words the 1.x app reads', () => {
    const answer = HomeAnswer.parse({
      ok: false,
      api: HOME_API,
      error: { code: 'unsupported_version', homeBox: HOME_API, whoMustUpdate: 'whombat' },
    });
    expect(HomeAnswer1.parse(answer)).toEqual(answer);
  });

  it('an app reads the Home box’s version first and stops at another major', () => {
    const ready = APP_EXAMPLES[0];
    expect(readAppReady(ready, HOME_API)).toMatchObject({ ok: true });
    expect(readAppReady({ ...ready, api: { major: 3, minor: 0 } }, HOME_API)).toEqual({
      ok: false,
      whoMustUpdate: 'whombat',
    });
    expect(readAppReady({ ...ready, api: HOME_API_1 }, HOME_API)).toEqual({
      ok: false,
      whoMustUpdate: 'home_box',
    });
  });

  it('never lets a Whombat speak for a person on a 2.x link', () => {
    expect(LinkFrame1.safeParse(FROM_1X.personAsk).success).toBe(true);
    expect(LinkFrame.safeParse(FROM_1X.personAsk).success).toBe(false);
    expect(LINK_1.some((f) => f.t === 'ask')).toBe(true);
  });

  it('keeps the letters on 1.x’s port, so a 1.x Whombat that pairs hears the version, and gives each channel its own', () => {
    expect(HOME_BOX_PORTS.letters).toBe(4790);
    expect(new Set(Object.values(HOME_BOX_PORTS)).size).toBe(3);
  });

  it('names the channel in one short first line through the relay, and refuses any other', () => {
    for (const channel of ['letters', 'link', 'app'] as const) {
      const line = homeRelayPreface(channel);
      expect(line.length).toBeLessThanOrEqual(HOME_RELAY_PREFACE_MAX);
      expect(readHomeRelayPreface(line)).toBe(channel);
    }
    expect(readHomeRelayPreface('whombat-home/1 link\n')).toBeNull();
    expect(readHomeRelayPreface('whombat-home/2 shell\n')).toBeNull();
    expect(readHomeRelayPreface('whombat-home/2 app')).toBeNull();
  });
});
