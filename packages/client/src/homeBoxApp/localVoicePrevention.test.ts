import { HOME_PREVENTION_MINOR } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { homeSpeechWords } from './localSpeech';
import { setup } from './localVoiceFixture';
import { parseVoice } from './localVoiceLanguage';

const open = (language = 'en') => setup(language, 'owner', HOME_PREVENTION_MINOR);
const follow = 'Make sure that never happens again.';
const question = homeSpeechWords('en').whyExample;
describe('Looking back in Ask Home', () => {
  it.each(['en', 'nl'])(
    'reviews the same event, keeps it and can recheck and remove it in %s',
    async (language) => {
      const s = open(language);
      const d = s.dialogue;
      const w = homeSpeechWords(language);
      const nl = language === 'nl';
      const sent: unknown[] = [];
      s.options.after = (name, result, body) => {
        if (name === 'rules.explain') sent.push(body);
        return result;
      };
      const a = await d.ask(w.whyExample);
      expect(a.lines.join(' '), a.text).toMatch(/Bedroom motion|bewegingsmelder/);
      expect(sent).toEqual([
        { language, subject: nl ? 'licht in de slaapkamer' : 'bedroom lights', at: '03:00', wanted: 'on' },
      ]);
      const preview = await d.ask(nl ? 'Zorg dat dit nooit meer gebeurt.' : follow);
      expect(preview.text).toContain('02:30');
      expect(preview.lines.join(' ')).toContain('Europe/Amsterdam');
      const apply = await d.choose(preview, 0);
      expect(apply.kind).toBe('preview');
      expect(s.writes()).toEqual([]);
      expect((await d.confirm(apply)).kind).toBe('done');
      expect((await d.confirm(apply)).kind).toBe('problem');
      expect(s.writes()).toEqual(['rules.prevent']);
      for (const index of [0, 1]) {
        const checks = await d.ask(w.savedChecks);
        expect(checks.choices[0]).toMatch(/skip the request|overslaan/);
        const choose = await d.choose(checks, 0);
        const review = await d.choose(choose, index);
        expect(review.kind).toBe('preview');
        expect(s.writes()).toHaveLength(1 + index);
        expect((await d.confirm(review)).kind).toBe('done');
      }
      expect((await d.ask(w.savedChecks)).choices).toHaveLength(0);
    },
  );

  it('can keep a test by itself, and never accepts a spoken yes or an expired review', async () => {
    const s = open();
    const d = s.dialogue;
    const review = async () => d.choose(await d.choose(await d.ask(question), 0), 1);
    const first = await review();
    expect((await d.ask('Yes')).kind).toBe('problem');
    expect((await d.confirm(first)).kind).toBe('problem');
    const second = await review();
    s.advance(121000);
    expect((await d.confirm(second)).kind).toBe('problem');
    expect(s.writes()).toEqual([]);
    expect((await d.confirm(await review())).kind).toBe('done');
    const checks = await d.ask('Show my saved checks');
    expect(checks.choices[0]).toContain('would still');
  });

  it('keeps ambiguity, gaps and unsupported edits visible and requires a separate event selection', async () => {
    const s = open();
    s.options.after = (name, out) => {
      if (name === 'rules.explain') return { ...Object(out), limited: true };
      if (name === 'rules.prevention')
        return { ...Object(out), incomplete: true, unknown: 3, conflicts: 4, canApply: false };
      return out;
    };
    const d = s.dialogue;
    const a = await d.ask(question);
    expect(a.lines.join(' ')).toContain('part of');
    const choose = await d.ask(follow);
    expect(s.calls).not.toContain('rules.prevention');
    const next = await d.choose(choose, 0);
    expect(next.choices).toHaveLength(1);
    expect(next.lines.join(' ')).toMatch(/decisions · 3.*conflicts.*4.*only save/);
    expect((await d.ask('first')).confirm).toBe('Save check only');
    expect(s.writes()).toEqual([]);
  });

  it('handles spoken times, 12-hour clocks, day selection and a supplier question', async () => {
    expect(parseVoice('Why did the bedroom lights turn off yesterday at 12:05 AM?')).toMatchObject({
      kind: 'explain',
      query: { at: '00:05', day: 'yesterday', wanted: 'off' },
    });
    expect(parseVoice('Waarom gingen de slaapkamerlampen gisteren om half vier aan?')).toMatchObject({
      kind: 'explain',
      query: { at: '03:30', day: 'yesterday', wanted: 'on' },
    });
    expect(parseVoice('Why did the kitchen light turn on at 25:00?')?.kind).not.toBe('explain');
    expect(parseVoice('Why is the kitchen lamp on?')?.kind).toBe('target');
    for (const q of [
      'Which electricity supplier would have been cheapest for my actual household?',
      'Welke energieleverancier was voor mij het goedkoopst?',
    ]) {
      const s = open();
      expect((await s.dialogue.ask(q)).advisor).toBe(true);
      expect(s.calls).toEqual(['me']);
    }
  });

  it('does not offer owners’ controls to members or issue new calls to an older box', async () => {
    const s = setup('en', 'member', HOME_PREVENTION_MINOR);
    expect((await s.dialogue.ask(question)).choices).toHaveLength(0);
    for (const text of [follow, 'Saved checks', 'Compare electricity contracts']) {
      expect((await s.dialogue.ask(text)).kind).toBe('problem');
    }
    expect(s.calls.filter((c) => c !== 'me')).toEqual(['rules.explain']);
    const old = setup();
    expect((await old.dialogue.ask(question)).kind).toBe('problem');
    expect(old.calls).toEqual(['me']);
  });
});
