/**
 * Integrated 2a (indexed phrasebook) and 2b (byte-bounded GDPR-cleared phrase memo in `apps/server/src/i18n/phrases.ts`)
 * say exactly what the frozen pre-optimization `localizePhraseBaseline` and `localizeTreeBaseline` say,
 * for every phrasebook template filled many ways, button-only words, repeated slots, guarded names, counts,
 * ` · ` and sentence splits, English, and whole trees with Home's limits and a screen view's kept fields.
 */
import { describe, expect, it } from 'vitest';
import {
  clearPhraseMemo,
  keepFields,
  localizePhrase,
  localizePhraseUncached,
  localizeTree,
  localizeTreeUncached,
  PhraseMemo,
} from '../../../apps/server/src/i18n/phrases.ts';
import { localizePhraseBaseline, localizeTreeBaseline } from '../baselines/02-home-overview-baseline.ts';
import { SeededRng } from '../lib/prng.ts';
import {
  fillTemplate,
  HOME_LIMITS_COPY,
  indexedPhrasebook,
  NAME_FILLS,
  phraseSample,
  phraseTemplates,
  rotatedPool,
} from '../prototypes/02-home-overview.ts';

const LOCALES = ['nl-NL', 'nl', 'pseudo', 'en-GB', null] as const;

function expectSame(text: string, memo: PhraseMemo): void {
  for (const locale of LOCALES) {
    for (const button of [false, true]) {
      const want = localizePhraseBaseline(text, locale, { button });
      expect(localizePhraseUncached(text, locale, { button }), `${text} (${locale}, ${button})`).toBe(want);
      expect(localizePhrase(text, locale, { button }), `default memo ${text} (${locale}, ${button})`).toBe(
        want,
      );
      // Asked twice: once filling the memo, once from it.
      expect(memo.phrase(text, locale, { button })).toBe(want);
      expect(memo.phrase(text, locale, { button })).toBe(want);
    }
  }
}

describe('2a and 2b phrases', () => {
  it('match the server on every template, filled many ways', () => {
    const rng = new SeededRng(0x2a2a);
    const memo = new PhraseMemo();
    const templates = phraseTemplates();
    expect(templates.length).toBeGreaterThan(300);
    let translated = 0;
    for (const t of templates) {
      expectSame(t.template, memo);
      for (let i = 0; i < 12; i++) {
        const text = fillTemplate(t.template, rng);
        expectSame(text, memo);
        if (localizePhraseBaseline(text, 'nl-NL') !== text) translated += 1;
      }
    }
    // The samples really exercise the book: most of them come out in Dutch.
    expect(translated).toBeGreaterThan(templates.length * 6);
    expect(memo.stats().hits).toBeGreaterThan(0);
  });

  it('match the server on mixed strings: splits, sentences and words the book does not know', () => {
    const rng = new SeededRng(0x2b2b);
    const memo = new PhraseMemo();
    const templates = phraseTemplates();
    for (let i = 0; i < 4000; i++) expectSame(phraseSample(rng, templates), memo);
    for (const text of rotatedPool(new SeededRng(7), 1500)) expectSame(text, memo);
  });

  it('keep the button-only word, repeated slots, guarded names and counts', () => {
    const memo = new PhraseMemo();
    const book = indexedPhrasebook();
    const guarded = book.patterns.filter((p) => p.guarded.size > 0);
    const counted = book.patterns.filter((p) => p.counted);
    expect(guarded.length).toBeGreaterThan(0);
    expect(counted.length).toBeGreaterThan(0);
    const cases = [
      'Open',
      'Open it',
      'Open Plex',
      'Open lists',
      'Update lists',
      'Update homebrew on your PS5',
      'Update Plex',
      'Restart nas-01',
      'Restart the garage',
      '1 update',
      '3 updates',
      '1,250 updates',
      '3.5 updates',
      '12,000,000 items',
      'Didn’t answer for 3 hours',
      'Look into it · Running',
      'Running · Stopped · Unknown words',
      'Disk is full. Free up space.',
      'Running! Stopped? Queued.',
      'Nothing here matches at all',
      '',
      ' ',
      '·',
      ' · ',
      '42',
      '9:05',
      'Part of Unraid',
      'Part of unraid box',
    ];
    for (const text of cases) expectSame(text, memo);
    // Every template with a slot said twice, with the same and with different values.
    const rng = new SeededRng(0x2c2c);
    for (const t of phraseTemplates()) {
      const names = [...t.template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      if (new Set(names).size === names.length) continue;
      for (let i = 0; i < 30; i++) expectSame(fillTemplate(t.template, rng), memo);
    }
  });

  it('give English back untouched', () => {
    const memo = new PhraseMemo();
    for (const text of ['Running', 'Restart Plex', '3 updates']) {
      expect(localizePhraseUncached(text, 'en-GB')).toBe(text);
      expect(localizePhrase(text, 'en-GB')).toBe(text);
      expect(memo.phrase(text, 'en')).toBe(text);
    }
    expect(memo.stats().entries).toBe(0);
  });
});

/** A random page-like tree: panels of each kind, buttons, choices, cells and every limited field. */
function randomTree(rng: SeededRng, depth: number): unknown {
  const templates = phraseTemplates();
  const words = () =>
    rng.next() < 0.7 ? fillTemplate(rng.pick(templates).template, rng) : phraseSample(rng, templates);
  const fields = [
    ...Object.keys(HOME_LIMITS_COPY),
    'detail',
    'sub',
    'value',
    'state',
    'summary',
    'help',
    'fix',
    'labels',
    'name',
    'status',
    'tone',
    'id',
    'href',
    'what',
    'server',
    'shape',
  ];
  const leaf = () => {
    const obj: Record<string, unknown> = {};
    for (let i = rng.int(1, 5); i > 0; i--) obj[rng.pick(fields)] = words();
    if (rng.next() < 0.2) obj.allowed = rng.next() < 0.5;
    if (rng.next() < 0.1) obj.target = 'x';
    if (rng.next() < 0.1) obj.button = true;
    return obj;
  };
  if (depth <= 0) return leaf();
  const kind = rng.pick(['list', 'gallery', 'controls', 'bars', 'table', 'plain']);
  const panel: Record<string, unknown> = { ...leaf(), kind, id: `p${rng.int(1, 999)}` };
  if (kind === 'table') {
    panel.columns = [
      { key: 'name', label: 'Name' },
      { key: 'status', label: 'Status' },
    ];
    panel.rows = Array.from({ length: rng.int(1, 4) }, () => ({
      cells: {
        name: rng.next() < 0.3 ? { text: words(), button: true } : { text: rng.pick(NAME_FILLS) },
        status: { text: words() },
      },
    }));
  } else {
    panel.items = Array.from({ length: rng.int(1, 4) }, () => {
      const item = leaf();
      if (rng.next() < 0.3) item.actions = [{ label: words(), allowed: true, value: words() }];
      if (rng.next() < 0.2) item.groups = [];
      if (rng.next() < 0.2) item.person = true;
      if (rng.next() < 0.2) item.image = 'img';
      if (rng.next() < 0.2) item.title = rng.pick(['Open', 'Running', 'Plex']);
      if (rng.next() < 0.2) item.label = rng.pick(['Open', 'Stopped', 'Front door']);
      return item;
    });
  }
  panel.choices = [{ label: words(), value: words() }];
  panel.buttons = [{ label: rng.pick(['Open', 'Restart', words()]), value: words() }];
  panel.children = Array.from({ length: rng.int(0, 2) }, () => randomTree(rng, depth - 1));
  return panel;
}

describe('2a and 2b trees', () => {
  it('match the frozen baseline with Home’s limits, a screen view’s kept fields and no options', () => {
    const rng = new SeededRng(0x2d2d);
    clearPhraseMemo();
    const keep = keepFields('shape', 'state', 'server', 'what', 'version');
    const shapes = [{ max: HOME_LIMITS_COPY }, { keep }, {}, { keep, max: { label: 12, title: 20 } }];
    for (let i = 0; i < 300; i++) {
      const tree = randomTree(rng, 2);
      for (const options of shapes) {
        for (const locale of ['nl-NL', 'pseudo'] as const) {
          const want = JSON.stringify(localizeTreeBaseline(tree, locale, options));
          expect(JSON.stringify(localizeTreeUncached(tree, locale, options))).toBe(want);
          expect(JSON.stringify(localizeTree(tree, locale, options))).toBe(want);
          expect(JSON.stringify(localizeTree(tree, locale, options))).toBe(want);
        }
      }
    }
  });

  it('give an English tree back as the same object', () => {
    const tree = { title: 'Running', items: [{ label: 'Open' }] };
    expect(localizeTreeUncached(tree, 'en-GB')).toBe(tree);
    expect(localizeTree(tree, null)).toBe(tree);
  });
});

describe('2b memo bounds', () => {
  it('stays within its bytes, skips long strings and forgets everything on erasure', () => {
    const memo = new PhraseMemo({ maxBytes: 64 * 1024 });
    for (const text of rotatedPool(new SeededRng(11), 3000)) memo.phrase(text, 'nl-NL');
    expect(memo.stats().bytes).toBeLessThanOrEqual(64 * 1024);
    expect(memo.stats().entries).toBeGreaterThan(0);

    const long = `Restart ${'x'.repeat(300)}`;
    const skipped = memo.stats().skipped;
    expect(memo.phrase(long, 'nl-NL')).toBe(localizePhraseBaseline(long, 'nl-NL'));
    expect(memo.stats().skipped).toBe(skipped + 1);
    expect(memo.holds('x'.repeat(300))).toBe(false);

    const secret = 'Restart Private-Diary-2026';
    expect(memo.phrase(secret, 'nl-NL')).toBe(localizePhraseBaseline(secret, 'nl-NL'));
    expect(memo.holds('Private-Diary-2026')).toBe(true);
    memo.clearOnErase();
    expect(memo.holds('Private-Diary-2026')).toBe(false);
    expect(memo.stats()).toMatchObject({ entries: 0, bytes: 0, locales: 0 });
  });

  it('keeps a bounded number of locales', () => {
    const memo = new PhraseMemo({ maxLocales: 2 });
    memo.phrase('Running', 'nl-NL');
    memo.phrase('Running', 'nl');
    expect(memo.stats().locales).toBe(2);
    memo.phrase('Running', 'pseudo');
    expect(memo.stats()).toMatchObject({ locales: 1, entries: 1 });
  });
});
