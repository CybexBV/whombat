import { HOME_LIGHTING_MINOR, RuleBody } from '@whombat/home-api/v2';
import { LIGHT_OPTIONS, NIGHT_LANDING_BODY, NIGHT_LANDING_SEASON } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  type HomeDoForm,
  type HomeFormWhy,
  type HomeRuleForm,
  homeFadeMsOf,
  homeFadeOffered,
  homeFadeText,
  homeFloorOffered,
  homeFormProblemText,
  homeLightOptions,
  homeRuleEditorWords,
  homeRuleFormOf,
  homeRuleInput,
  homeSeasonText,
  homeSetOptionsText,
  NO_LIGHT_OPTIONS,
} from './ruleEditor';

const body = RuleBody.parse(NIGHT_LANDING_BODY);
const lights = homeLightOptions(LIGHT_OPTIONS);
const NOW = HOME_LIGHTING_MINOR;
const OLDER = HOME_LIGHTING_MINOR - 1;

function landing(): HomeRuleForm {
  const form = homeRuleFormOf({ name: 'Landing at night', body, takesOver: [] });
  if (!form) throw new Error('steps read as a program');
  return form;
}

const withStep = (form: HomeRuleForm, step: Partial<Extract<HomeDoForm, { do: 'set' }>>): HomeRuleForm => ({
  ...form,
  do: [{ do: 'set', device: 'landing-lamp', control: 'brightness', value: 60, ...step }],
});

const problems = (form: HomeRuleForm, minor: number | undefined = NOW, known = lights) => {
  const out = homeRuleInput(form, { minor, lights: known });
  return out.ok ? [] : out.problems;
};

describe('a season, a whole day, a fade and a lowest level in the form (2.32)', () => {
  it('reads a seasonal rule and gives it back exactly, whatever is known of its lights', () => {
    for (const known of [lights, NO_LIGHT_OPTIONS]) {
      const out = homeRuleInput(landing(), { minor: NOW, lights: known });
      expect(out.ok && out.input.body).toEqual(body);
    }
    // Without a Home box version, as before 2.32, it is still never shortened: the Home box decides.
    const plain = homeRuleInput(landing());
    expect(plain.ok && plain.input.body).toEqual(body);
  });

  it('keeps each part in the form, so changing only the name keeps the season, fades and floor', () => {
    const form = { ...landing(), name: 'Landing in winter' };
    expect(form.onlyIf[1]).toEqual({
      if: 'time',
      from: '00:00',
      to: '24:00',
      days: [],
      months: [...NIGHT_LANDING_SEASON],
    });
    expect(form.do[0]).toMatchObject({ transitionMs: 1500, minLevel: 10 });
    expect(form.until?.do[0]).toMatchObject({ transitionMs: 4000 });
    expect(form.until?.do[0]).not.toHaveProperty('minLevel');
    const out = homeRuleInput(form, { minor: NOW, lights });
    expect(out.ok && out.input).toMatchObject({ name: 'Landing in winter', body });
  });

  it('refuses each part for a Home box before 2.32 at its place, never leaving one out', () => {
    expect(problems(landing(), OLDER)).toEqual([
      { at: 'onlyIf.1', why: 'newer_home' },
      { at: 'do.0', why: 'newer_home' },
      { at: 'until.do.0', why: 'newer_home' },
    ]);
    // A rule without any of them drafts on an older Home box as before.
    const plain = {
      ...landing(),
      onlyIf: [landing().onlyIf[0] as HomeRuleForm['onlyIf'][number]],
      do: [{ do: 'set' as const, device: 'landing-lamp', control: 'brightness', value: 60 }],
      until: null,
    };
    expect(problems(plain, OLDER)).toEqual([]);
  });

  it('says why a window or a season doesn’t fit', () => {
    const at = (cond: object) => problems({ ...landing(), onlyIf: [cond as never] });
    expect(at({ if: 'time', from: '00:00', to: '24:00', days: [], months: [] })).toEqual([
      { at: 'onlyIf.0', why: 'whole_day' },
    ]);
    // Every day of the week is said by leaving the days out, so it doesn't narrow a whole day either.
    const week = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
    expect(at({ if: 'time', from: '00:00', to: '24:00', days: week, months: [] })).toEqual([
      { at: 'onlyIf.0', why: 'whole_day' },
    ]);
    expect(at({ if: 'time', from: '07:00', to: '24:00', days: [], months: [12] })).toEqual([
      { at: 'onlyIf.0', why: 'time' },
    ]);
    expect(at({ if: 'time', from: '24:00', to: '07:00', days: [], months: [] })).toEqual([
      { at: 'onlyIf.0', why: 'time' },
    ]);
    expect(at({ if: 'time', from: '17:00', to: '23:00', days: [], months: [13] })).toEqual([
      { at: 'onlyIf.0', why: 'season' },
    ]);
    expect(at({ if: 'time', from: '17:00', to: '23:00', days: [], months: [12, 12] })).toEqual([
      { at: 'onlyIf.0', why: 'season' },
    ]);
    // Months come out once and in order, and a whole day on some days needs no months.
    const sorted = homeRuleInput(
      { ...landing(), onlyIf: [{ if: 'time', from: '17:00', to: '23:00', days: [], months: [12, 1, 11] }] },
      { minor: NOW },
    );
    expect(sorted.ok && sorted.input.body.kind === 'steps' && sorted.input.body.onlyIf[0]).toEqual({
      if: 'time',
      from: '17:00',
      to: '23:00',
      months: [1, 11, 12],
    });
    expect(at({ if: 'time', from: '00:00', to: '24:00', days: ['sat', 'sun'] })).toEqual([]);
  });

  it('says why a fade or a lowest level doesn’t fit the light, beside its step', () => {
    const at = (step: Partial<Extract<HomeDoForm, { do: 'set' }>>, known = lights) =>
      problems({ ...withStep(landing(), step), until: null }, NOW, known).map((p) => p.why);
    expect(at({ transitionMs: null })).toEqual(['fade']);
    expect(at({ transitionMs: 2.5 })).toEqual(['fade']);
    expect(at({ transitionMs: 3_600_001 })).toEqual(['fade']);
    // The landing lamp fades in steps of 100 ms.
    expect(at({ transitionMs: 150 })).toEqual(['fade_steps']);
    expect(at({ transitionMs: 0 })).toEqual([]);
    expect(at({ device: 'attic-spots', transitionMs: 500 })).toEqual(['fade_not_here']);
    // A colour light whose driver hasn't said yet takes no fade until it does.
    expect(
      at({ device: 'attic-strip', control: 'colour', value: { hue: 30, saturation: 80 }, transitionMs: 500 }),
    ).toEqual(['fade_not_here']);
    // Not known: the Home box's review decides, and the fade is sent as it is.
    expect(at({ device: 'attic-spots', transitionMs: 500 }, NO_LIGHT_OPTIONS)).toEqual([]);
    expect(at({ minLevel: null })).toEqual(['floor']);
    expect(at({ minLevel: 10.5 })).toEqual(['floor']);
    expect(at({ value: 5, minLevel: 10 })).toEqual(['below_floor']);
    expect(at({ value: 0, minLevel: 10 })).toEqual([]);
    expect(at({ control: 'on', value: true, minLevel: 10 })).toEqual(['floor_not_here']);
    expect(at({ device: 'attic-spots', minLevel: 10 })).toEqual(['floor_not_here']);
    expect(at({ control: 'mode', value: 'reading', transitionMs: 500 }, NO_LIGHT_OPTIONS)).toEqual([
      'fade_not_here',
    ]);
  });

  it('has words for every new problem, in English and Dutch', () => {
    const whys: HomeFormWhy[] = [
      'season',
      'whole_day',
      'fade',
      'fade_steps',
      'fade_not_here',
      'floor',
      'below_floor',
      'floor_not_here',
      'newer_home',
    ];
    for (const locale of ['en', 'nl']) {
      const w = homeRuleEditorWords(locale);
      for (const why of whys) expect(homeFormProblemText({ at: 'do.0', why }, w)).toMatch(/\w/);
    }
  });
});

describe('what is offered, by Home box and by light', () => {
  it('offers a fade only at 2.32, once every light is known, to a light that fades', () => {
    expect(homeFadeOffered(NOW, lights, 'landing-lamp.brightness', 60)).toBe(true);
    expect(homeFadeOffered(NOW, lights, 'landing-lamp.on', true)).toBe(true);
    expect(homeFadeOffered(OLDER, lights, 'landing-lamp.brightness', 60)).toBe(false);
    expect(homeFadeOffered(NOW, NO_LIGHT_OPTIONS, 'landing-lamp.brightness', 60)).toBe(false);
    expect(homeFadeOffered(NOW, lights, 'attic-spots.brightness', 60)).toBe(false);
    expect(homeFadeOffered(NOW, lights, 'attic-strip.colour', { hue: 1, saturation: 1 })).toBe(false);
    expect(homeFadeOffered(NOW, lights, 'hall-fan.speed', 2)).toBe(false);
    expect(homeFadeOffered(NOW, lights, 'landing-lamp.brightness', 'reading')).toBe(false);
  });

  it('offers a lowest level only for a level whose driver keeps one', () => {
    expect(homeFloorOffered(NOW, lights, 'landing-lamp.brightness')).toBe(true);
    expect(homeFloorOffered(OLDER, lights, 'landing-lamp.brightness')).toBe(false);
    expect(homeFloorOffered(NOW, lights, 'landing-lamp.on')).toBe(false);
    expect(homeFloorOffered(NOW, lights, 'attic-spots.brightness')).toBe(false);
    expect(homeFloorOffered(NOW, NO_LIGHT_OPTIONS, 'landing-lamp.brightness')).toBe(false);
  });
});

describe('words', () => {
  it('says a season as one run over the new year, or as months', () => {
    expect(homeSeasonText(NIGHT_LANDING_SEASON, 'en')).toBe('from October to February');
    expect(homeSeasonText(NIGHT_LANDING_SEASON, 'nl')).toBe('van oktober tot en met februari');
    expect(homeSeasonText([6, 7], 'en')).toBe('in June and July');
    expect(homeSeasonText([3], 'en')).toBe('in March');
    expect(homeSeasonText([1, 2, 3, 7], 'en')).toBe('in January–March and July');
    expect(homeSeasonText([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 'en')).toBe('in every month');
    expect(homeSeasonText([], 'en')).toBe('');
  });

  it('reads a fade exactly, never rounded', () => {
    expect(homeFadeMsOf(1.5)).toBe(1500);
    expect(homeFadeMsOf(0.1)).toBe(100);
    expect(homeFadeMsOf(1.005)).toBe(1005);
    expect(homeFadeMsOf(1.2345)).toBeNull();
    expect(homeFadeMsOf(null)).toBeNull();
    expect(homeFadeText(1500, 'en')).toBe('1.5 s');
    expect(homeFadeText(1500, 'nl')).toBe('1,5 s');
    expect(homeFadeText(120_000, 'en')).toBe('2 min');
    expect(homeFadeText(1234, 'en')).toBe('1.234 s');
    expect(homeSetOptionsText({ transitionMs: 4000, minLevel: 10 }, 'en')).toBe(
      'fading over 4 s, never below 10 %',
    );
    expect(homeSetOptionsText({}, 'en')).toBeNull();
  });
});
