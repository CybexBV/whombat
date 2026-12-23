import { HOME_CONNECTOR_STEPS } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { HOME_CONNECTOR_DIRECTORY_WORDS } from '../i18n/messages/homeConnectorDirectory';
import { HOME_CONNECTOR_PAGE_WORDS } from '../i18n/messages/homeConnectorPage';
import { HOME_CONNECTOR_STORIES_ENERGY } from '../i18n/messages/homeConnectorStoriesEnergy';
import { HOME_CONNECTOR_STORIES_HOME } from '../i18n/messages/homeConnectorStoriesHome';
import { HOME_CONNECTOR_STORIES_MEDIA } from '../i18n/messages/homeConnectorStoriesMedia';
import { CAPABILITY_GROUPS, capabilityKey } from './connectorCapabilities';
import { connectorFacts } from './connectorFacts';
import { CONNECTOR_STAND_INS, calledWords, connectorLogo } from './connectorLogo';
import {
  CONNECTOR_ICONS,
  connectorStory,
  connectorStoryGuide,
  hasStory,
  STORY_FAMILIES,
  storyLink,
  storyStepAt,
} from './connectorStories';
import { BOX_FAMILIES, MADE_UP_FAMILIES } from './fakeConnectorFamilies';
import fixture from './fixtures/homeApi261.json';

const LOCALES = ['en', 'nl'] as const;
const box = fixture.families;
/** Every text of a story, with where it is. */
function texts(value: unknown, at = ''): [string, string][] {
  if (typeof value === 'string') return [[at, value]];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, v]) => texts(v, `${at}.${key}`));
}

describe('every connector a Home box ships', () => {
  it('has a story and a decision about its logo', () => {
    expect(box.length).toBeGreaterThan(20);
    // The demo also has an ONVIF camera, which no box offers: it shows the page of a connector without a story.
    const families = [...box, ...BOX_FAMILIES, ...MADE_UP_FAMILIES.filter((f) => f.id !== 'c-onvif')];
    expect(families.map((f) => f.id).filter((id) => !hasStory(id))).toEqual([]);
    const undecided = [...box, ...BOX_FAMILIES, ...MADE_UP_FAMILIES].filter(
      (f) => !connectorLogo(f).marks.length && !Object.hasOwn(CONNECTOR_STAND_INS, f.id),
    );
    expect(undecided.map((f) => f.id)).toEqual([]);
  });

  it('is called what the box calls it', () => {
    for (const f of [...box, ...BOX_FAMILIES]) expect(connectorStory(f.id, 'en')?.name, f.id).toBe(f.title);
  });

  it('gives UniFi Protect its logo by the name an older box uses, with its maker’s colour', () => {
    const protect = box.find((f) => f.id === 'c-unifi-protect') as (typeof box)[number];
    expect(protect.brand).toBe('ubiquiti');
    expect(connectorLogo(protect)).toEqual({
      marks: ['unifi_protect'],
      icon: 'Cpu',
      scale: 0.6,
      color: '#0559C9',
    });
    expect(connectorLogo({ id: 'c-p1', brand: 'p1' })).toMatchObject({
      marks: [],
      icon: 'Gauge',
      color: null,
    });
  });

  it('shows both makers of receivers, and the one a found receiver names', () => {
    const receiver = box.find((f) => f.id === 'c-av-receiver') as (typeof box)[number];
    expect(connectorLogo(receiver).marks).toEqual(['denon', 'marantz']);
    const marantz = { name: 'Denonavr 1', model: 'Marantz AV8805' };
    const denon = { name: 'Denon AVR-X2700H', model: null };
    expect(connectorLogo(receiver, calledWords([marantz])).marks).toEqual(['marantz']);
    expect(connectorLogo(receiver, calledWords([denon])).marks).toEqual(['denon']);
    expect(connectorLogo(receiver, calledWords([marantz, denon])).marks).toEqual(['denon', 'marantz']);
  });

  it('uses only icons that web and phone both have', async () => {
    // This package has no icons and no Node types of its own, so it looks at what the apps have installed.
    const node = (name: string) => import(/* @vite-ignore */ name);
    const [{ existsSync }, { createRequire }] = await Promise.all([node('node:fs'), node('node:module')]);
    const kebab = (name: string) =>
      name
        .replace(/([a-z])([A-Z0-9])/g, '$1-$2')
        .replace(/([0-9])([A-Z])/g, '$1-$2')
        .toLowerCase();
    for (const [app, pkg] of [
      ['web', 'lucide-react'],
      ['mobile', 'lucide-react-native'],
    ] as const) {
      const manifest = new URL(`../../../../apps/${app}/package.json`, import.meta.url);
      const entry: string = createRequire(manifest).resolve(pkg);
      const icons = `${entry.slice(0, entry.lastIndexOf('/dist/'))}/dist/esm/icons`;
      const has = (name: string) =>
        ['.js', '.mjs'].some((ext) => existsSync(`${icons}/${kebab(name)}${ext}`));
      expect(has('Bell'), pkg).toBe(true);
      expect(has('NoSuchIcon'), pkg).toBe(false);
      expect(
        CONNECTOR_ICONS.filter((name) => !has(name)),
        pkg,
      ).toEqual([]);
    }
  });
});

describe.each(LOCALES)('the stories in %s', (locale) => {
  it.each(STORY_FAMILIES)('%s says what it does, step by step', (family) => {
    const story = connectorStory(family, locale);
    if (!story) throw new Error('No story');
    // Reading a word that isn't there gives undefined, or its key.
    const missing = texts(
      JSON.parse(JSON.stringify(story, (_k, v) => (v === undefined ? 'undefined' : v))),
    ).filter(([, text]) => text === 'undefined' || text.startsWith('homeConnector'));
    expect(missing).toEqual([]);
    expect(story.gets.length).toBeGreaterThanOrEqual(2);
    expect(story.gets.length).toBeLessThanOrEqual(3);
    expect(story.gets.some((get) => get.example)).toBe(true);
    expect(story.gets.every((get) => get.text || get.example)).toBe(true);
    expect(story.steps.length).toBeGreaterThanOrEqual(2);
    expect(story.steps.length).toBeLessThanOrEqual(4);
    expect(story.know.length).toBeGreaterThan(0);
    expect(story.after.length).toBeGreaterThan(0);
    expect(story.after.length).toBeLessThanOrEqual(3);
    // The person is never at a step without an answer to a usual question.
    for (const step of [...story.steps.map((s) => s.step), 'page', 'find', 'done', 'repair'] as const)
      expect(story.questions[step].length, step).toBeGreaterThan(0);
    if (story.login) {
      expect(story.login.steps.filter((s) => s.field)).toHaveLength(1);
      expect(story.questions.sign_in.length).toBeGreaterThan(0);
    }
    expect(story.count(2)).toContain('2');
  });

  it('has an answer behind every question, and says nothing twice at one step', () => {
    for (const family of STORY_FAMILIES) {
      const story = connectorStory(family, locale);
      for (const step of HOME_CONNECTOR_STEPS) {
        const asked = story?.questions[step].map((q) => q.ask) ?? [];
        expect(new Set(asked).size, `${family} ${step}`).toBe(asked.length);
      }
    }
  });

  it('is written plainly', () => {
    const trees = [
      HOME_CONNECTOR_PAGE_WORDS,
      HOME_CONNECTOR_STORIES_ENERGY,
      HOME_CONNECTOR_STORIES_HOME,
      HOME_CONNECTOR_STORIES_MEDIA,
    ];
    const all = trees.flatMap((tree) => texts(tree[locale]));
    const wrong = (rule: RegExp) =>
      all.filter(([, text]) => rule.test(text)).map(([at, text]) => `${at}: ${text}`);
    expect(wrong(/!|[–—]|'|"/)).toEqual([]);
    expect(wrong(/\bplease\b|\balstublieft\b|\bu\b|\buw\b/i)).toEqual([]);
    // The system a home may have come from is never named here.
    expect(wrong(/home ?assistant|\bHACS\b|lovelace/i)).toEqual([]);
    expect(all.filter(([, text]) => text.length > 300)).toEqual([]);
  });
});

describe('what goes with a story', () => {
  it('fills a link with an address on the home network only', () => {
    const story = connectorStory('c-unifi-protect');
    const link = story?.login?.steps[0]?.link ?? null;
    expect(storyLink(link, '192.168.20.10')).toBe('https://192.168.20.10/protect/integrations/');
    expect(storyLink(link, null)).toBeNull();
    expect(storyLink(link, 'example.com/evil')).toBeNull();
    expect(link?.label).toBeTruthy();
    expect(story?.login?.steps[1]?.copy).toBe('Whombat Home');
  });

  it('knows which step the person is at', () => {
    const story = connectorStory('c-unifi-protect');
    if (!story) throw new Error('No story');
    expect(
      (['page', 'find', 'sign_in', 'choose', 'done'] as const).map((s) => storyStepAt(story, s)),
    ).toEqual([0, 0, 1, 2, 3]);
  });

  it('lets a screen that knows its step name it, and goes by what is asked where the story has no such step', () => {
    const at = (family: string, ...keys: string[]) => {
      const story = connectorStory(family);
      if (!story) throw new Error('No story');
      return storyStepAt(story, 'check', keys);
    };
    expect(at('c-homewizard')).toBe(1);
    expect(at('c-homewizard', 'name')).toBe(2);
    expect(at('c-motion-blinds', 'check', 'find')).toBe(0);
    expect(at('c-nibe-s-series', 'check', 'find')).toBe(2);
    expect(at('c-victron', 'name')).toBe(1);
  });

  it('gives the assistant the page’s own words, within what the request may hold', () => {
    for (const family of STORY_FAMILIES)
      for (const step of HOME_CONNECTOR_STEPS) {
        const story = connectorStory(family, 'nl');
        const lines = story ? connectorStoryGuide(story, step) : [];
        expect(lines.length, family).toBeGreaterThan(0);
        expect(lines.length).toBeLessThanOrEqual(24);
        expect(lines.every((line) => line.length <= 300 && !/\p{Cc}/u.test(line))).toBe(true);
      }
  });
});

describe('a connector without a story', () => {
  const words = HOME_CONNECTOR_DIRECTORY_WORDS.tree.capability;

  it('has words and one plain group for every key a box can send', () => {
    const sent = [...box, ...BOX_FAMILIES].flatMap((f) => [...(f.reads ?? []), ...(f.controls ?? [])]);
    const keys = new Set(sent.map(capabilityKey));
    expect([...keys].filter((key) => !Object.hasOwn(words, key))).toEqual([]);
    const grouped = Object.values(CAPABILITY_GROUPS).flat();
    expect(new Set(grouped).size).toBe(grouped.length);
    expect(Object.keys(words).filter((key) => !grouped.includes(key))).toEqual([]);
    expect(grouped.filter((key) => !Object.hasOwn(words, key))).toEqual([]);
  });

  it('says what it reads in plain words and leaves out a key it doesn’t know', () => {
    const family = {
      reads: ['temperature', 'power', 'filter-left', 'quantum-flux', 'state'],
      controls: ['quantum_flux'],
    };
    const en = connectorFacts(family as never, 'Pool pump', 'en');
    expect(en.line).toBe('Reads temperatures, the filter and power.');
    expect(JSON.stringify(connectorFacts(family as never, 'Zwembadpomp', 'nl'))).not.toMatch(/quantum|flux/);
    expect(connectorFacts(null, 'Pool pump', 'en').line).toContain('Pool pump');
  });
});
