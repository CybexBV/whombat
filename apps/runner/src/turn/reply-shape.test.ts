import { describe, expect, it } from 'vitest';
import { testContext } from '../test-context';
import { replyShape } from './reply-shape';

const ctx = testContext({ replyLanguage: 'en' });
const shape = (text: string, extra: { replies?: string[]; more?: string | null; asks?: boolean } = {}) =>
  replyShape(
    ctx,
    {
      text,
      replies: extra.replies ?? [],
      more: extra.more ?? null,
      ...(extra.asks !== undefined ? { asks: extra.asks } : {}),
    },
    1,
  );

describe('a reply’s shape', () => {
  it('counts its length and reads a short question with buttons as an ask', () => {
    const s = shape('Shall I add it to your calendar like this?', {
      replies: ['Yes, add it', 'Another day'],
      asks: true,
    });
    expect(s).toMatchObject({
      words: 9,
      question: true,
      replies: 2,
      asks: true,
      more: false,
      language: 'en',
    });
    expect(s).toMatchObject({ heading: false, list: false, table: false, idTokens: 0, messages: 1 });
  });

  it('sees a report: headings, lists and tables', () => {
    const report = '## What changed\n- the page\n- the docs\n\n| Env | Version |\n|---|---|\n| beta | 1.2 |';
    expect(shape(report)).toMatchObject({ heading: true, list: true, table: true, question: false });
    expect(shape('**What changed**\nThe page.').heading).toBe(true);
  });

  it('counts hashes and entity ids, not plain numbers or words', () => {
    expect(shape('Fixed in 3d88d8a, see `sensor.living_room` and `light.hall`.').idTokens).toBe(3);
    expect(shape('It used 1234567 bytes, accepted by the faceted cabbage.').idTokens).toBe(0);
    expect(shape('I changed `prompt.ts` and the page on `example.com`.').idTokens).toBe(0);
    expect(shape('Undo it with `Undo`.', { replies: ['Undo'] }).asks).toBe(false);
  });

  it('names the language of the reply, of the person’s message and of the turn', () => {
    const s = shape('De back-up is weer gelukt, dus je hoeft niets te doen.');
    expect(s.language).toBe('nl');
    expect(s.turnLanguage).toBe('en');
    expect(typeof s.personLanguage).toBe('string');
    expect(s.trigger).toBe('mention');
  });
});
