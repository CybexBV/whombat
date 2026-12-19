import type { ThreadView } from '@whombat/core';
import { HOME_BOX } from '@whombat/home-api/v2/examples';
import { afterEach, describe, expect, it } from 'vitest';
import {
  askHomeMoveLook,
  forgetHomeMoveLook,
  homeMoveLookAsked,
  subscribeHomeMoveLook,
} from './homeMoveLook';
import { HOME_REVIEW_MS } from './homeQuestion';
import { homeQuestionWords } from './homeSnapshot';
import {
  homeHandoffWords,
  homeSuggestionNote,
  homeWebHandoff,
  homeWebOrigin,
  homeWebPath,
} from './homeWebHandoff';

const box = HOME_BOX.key;
const site = 'https://app.example.com';

describe('the website a hand-off opens', () => {
  it('opens only the page of the home: its key and the page, and the day of an energy page', () => {
    expect(homeWebPath(box, { kind: 'device', device: 'hall-light' })).toBe(
      `/homebox/${box}/devices/hall-light`,
    );
    expect(homeWebPath(box, { kind: 'energy', period: 'week', day: '2026-12-17' })).toBe(
      `/homebox/${box}/energy?day=2026-12-17`,
    );
    expect(homeWebPath(box, { kind: 'rule' })).toBe(`/homebox/${box}/automations`);
    expect(homeWebPath(box, { kind: 'move' })).toBe(`/homebox/${box}/migrate`);
    expect(homeWebPath(box, { kind: 'agent' })).toBe(`/homebox/${box}/assistant`);
  });

  it('opens nothing for a key or a device that isn’t one, and leaves out a day that isn’t one', () => {
    expect(homeWebPath('not-a-box', { kind: 'rule' })).toBeNull();
    expect(homeWebPath(`${box}/../account`, { kind: 'rule' })).toBeNull();
    for (const device of ['../settings', 'a?x=1', 'a#b', 'a/b', '', 'x'.repeat(200)])
      expect(homeWebPath(box, { kind: 'device', device })).toBeNull();
    expect(homeWebPath(box, { kind: 'energy', period: 'day', day: '17-12-2026&x=1' })).toBe(
      `/homebox/${box}/energy`,
    );
    expect(homeWebPath(box, { kind: 'other' } as never)).toBeNull();
  });

  it('takes the website from the app’s setting only as an origin: https, or http on this computer', () => {
    expect(homeWebOrigin('https://app.example.com/')).toBe(site);
    expect(homeWebOrigin(' https://app.example.com ')).toBe(site);
    expect(homeWebOrigin('http://localhost:5180')).toBe('http://localhost:5180');
    for (const bad of [
      'http://app.example.com',
      'https://app.example.com/homebox',
      'https://app.example.com/?next=x',
      'https://app.example.com/#token=x',
      'https://someone@app.example.com',
      'javascript:alert(1)',
      'whombat-home://homebox',
      '',
      null,
      undefined,
    ])
      expect(homeWebOrigin(bad)).toBeNull();
  });

  it('says what happens there before it opens, and the address carries nothing of the person’s', () => {
    const ask = homeWebHandoff({
      origin: site,
      box,
      home: 'Linden Lane',
      page: { kind: 'device', device: 'hall-light' },
      ask: 'Ask my Whombat',
    });
    expect(ask?.url).toBe(`${site}/homebox/${box}/devices/hall-light`);
    expect(ask?.title).toBe(homeHandoffWords('en').ask.title);
    expect(ask?.lines.join(' ')).toContain('app.example.com');
    expect(ask?.lines.join(' ')).toContain('Linden Lane');
    expect(ask?.lines.join(' ')).toContain('Ask my Whombat');
    expect(ask?.lines.join(' ')).not.toMatch(/\{\w+\}/);

    const move = homeWebHandoff({
      origin: site,
      box,
      home: 'Linden Lane',
      page: { kind: 'move' },
      locale: 'nl',
    });
    expect(move?.url).toBe(`${site}/homebox/${box}/migrate`);
    expect(move?.title).toBe(homeHandoffWords('nl').move.title);
    expect(move?.open).toBe(homeHandoffWords('nl').open);

    expect(homeWebHandoff({ origin: null, box, home: 'x', page: { kind: 'move' } })).toBeNull();
    expect(homeWebHandoff({ origin: site, box: 'x', home: 'x', page: { kind: 'move' } })).toBeNull();
  });
});

describe('a suggestion this app holds no review for', () => {
  const sent = Date.parse('2026-12-18T09:00:00.000Z');
  const thread = (proposal: boolean, key = 'homeProposal') =>
    ({
      root: { createdAt: new Date(sent).toISOString() },
      replies: [{ card: proposal ? { kind: 'pill', [key]: { kind: 'control', value: true } } : null }],
    }) as unknown as Pick<ThreadView, 'root' | 'replies'>;

  it('says where to review it while the question is fresh, then to ask again, and nothing without one', () => {
    expect(homeSuggestionNote(thread(true), 'en', sent + 60_000)).toBe(homeHandoffWords('en').elsewhere);
    expect(homeSuggestionNote(thread(true), 'nl', sent + HOME_REVIEW_MS + 1)).toBe(
      homeQuestionWords('nl').expired,
    );
    expect(homeSuggestionNote(thread(true), 'en', sent - 1)).toBe(homeQuestionWords('en').expired);
    expect(homeSuggestionNote(thread(true, 'homeRoutine'), 'en', sent)).toBe(
      homeHandoffWords('en').elsewhere,
    );
    expect(homeSuggestionNote(thread(true, 'homeRoutine'), 'nl', sent + HOME_REVIEW_MS)).toBe(
      homeQuestionWords('nl').expired,
    );
    expect(homeSuggestionNote(thread(false), 'en', sent)).toBeNull();
  });
});

describe('looking through the person’s Whombats on the move', () => {
  afterEach(() => forgetHomeMoveLook());

  it('asks none until the person asks, per Home box, and only in memory', () => {
    const heard: number[] = [];
    const stop = subscribeHomeMoveLook(() => heard.push(heard.length));
    expect(homeMoveLookAsked(box)).toBe(false);
    askHomeMoveLook(box);
    askHomeMoveLook(box);
    expect(homeMoveLookAsked(box)).toBe(true);
    expect(homeMoveLookAsked('another-box')).toBe(false);
    expect(heard).toHaveLength(1);
    forgetHomeMoveLook(box);
    expect(homeMoveLookAsked(box)).toBe(false);
    stop();
  });
});
