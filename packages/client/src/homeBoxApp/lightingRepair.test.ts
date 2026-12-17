import { type LightingRoutine, RulesLightingOutput } from '@whombat/home-api/v2';
import {
  LIGHTING_EXAMPLES,
  LIGHTING_REFS,
  NIGHT_LANDING_BODY,
  NIGHT_LANDING_ROUTINE,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  type HomeLightingNames,
  type HomeLightingRepairOutput,
  homeLightingDraftProblem,
  homeLightingFailure,
  homeLightingFields,
  homeLightingGapsView,
  homeLightingImportsMerge,
  homeLightingImportsView,
  homeLightingKeepPicks,
  homeLightingMonths,
  homeLightingNames,
  homeLightingRefusalText,
  homeLightingRenamed,
  homeLightingRepairView,
  homeLightingReplace,
  homeLightingReplaceable,
  homeLightingRoutineView,
  homeLightingShown,
  homeLightingSpoken,
} from './lightingRepair';

const parse = <T>(out: unknown) => RulesLightingOutput.parse(out) as T;
const routine = parse<{ routine: LightingRoutine }>({
  status: 'routine',
  routine: NIGHT_LANDING_ROUTINE,
}).routine;
const repair = parse<HomeLightingRepairOutput>(LIGHTING_EXAMPLES.repair.output);
const OLD = 'landing-motion.presence';
const NEW = 'landing-motion-2.presence';

const names: HomeLightingNames = homeLightingNames(
  {
    value: (id) =>
      ({
        [OLD]: { name: 'Presence', device: 'Landing motion' },
        [NEW]: { name: 'Presence', device: 'Landing motion by the window' },
        'landing-lamp.brightness': { name: 'Brightness', device: 'Landing lamp' },
        'landing-lux.illuminance': { name: 'Light level', device: 'Landing lux' },
      })[id] ?? null,
    device: () => null,
  },
  [],
  [{ rule: LIGHTING_REFS.landing, name: 'Landing at night' }],
);
const rule = {
  rule: LIGHTING_REFS.landing,
  name: 'Landing at night',
  on: true,
  body: NIGHT_LANDING_BODY,
  takesOver: [],
} as const;
const asked = { rule: LIGHTING_REFS.landing, replace: [{ from: OLD, to: NEW }] };

describe('who sees the lighting check', () => {
  it('needs an owner or admin, a Home box at 2.32 and an automation of steps', () => {
    expect(homeLightingSpoken({ major: 2, minor: 31 })).toBe(false);
    expect(homeLightingSpoken({ major: 2, minor: 32 })).toBe(true);
    expect(homeLightingSpoken({ major: 1, minor: 40 })).toBe(false);
    expect(homeLightingShown({ role: 'owner', minor: 32, kind: 'steps' })).toBe(true);
    expect(homeLightingShown({ role: 'admin', minor: 33 })).toBe(true);
    expect(homeLightingShown({ role: 'member', minor: 32, kind: 'steps' })).toBe(false);
    expect(homeLightingShown({ role: null, minor: 32 })).toBe(false);
    expect(homeLightingShown({ role: 'owner', minor: 31, kind: 'steps' })).toBe(false);
    expect(homeLightingShown({ role: 'owner', minor: 32, kind: 'program' })).toBe(false);
  });

  it('says why a call failed by the refusal’s code, never its words', () => {
    expect(homeLightingFailure({ code: 'unreachable', since: '2026-12-17T10:00:00Z' })).toBe('offline');
    expect(homeLightingFailure({ code: 'not_allowed', need: 'admin' } as never)).toBe('notAllowed');
    expect(homeLightingFailure({ code: 'unknown_call', call: 'rules.lighting' } as never)).toBe(
      'unsupported',
    );
    expect(homeLightingFailure({ code: 'not_found' } as never)).toBe('gone');
    expect(homeLightingFailure(null)).toBe('failed');
  });
});

describe('a routine in plain words', () => {
  it('says what it reads and sets, its season, fades, floor and manual override', () => {
    const view = homeLightingRoutineView(routine, names, { locale: 'en' });
    expect(view.kind).toBe('Lights on with movement');
    const fact = (key: string) => view.facts.find((f) => f.key === key);
    expect(fact('starts')?.lines).toEqual(['Landing motion · Presence']);
    expect(fact('quiet')?.label).toContain('4 minutes');
    expect(fact('on')?.lines[0]).toContain('Landing lamp · Brightness');
    expect(fact('on')?.lines[0]).toContain('1.5 s');
    expect(fact('on')?.lines[0]).toContain('10 %');
    expect(fact('only')?.lines.join(' ')).toContain('30');
    expect(fact('only')?.lines.join(' ')).toContain('October to February');
    expect(fact('hold')?.lines[0]).toContain('10 minutes');
    expect(view.tone).toBe('warn');
    expect(view.count).toContain('1');
  });

  it('reads Dutch with the same facts', () => {
    const view = homeLightingRoutineView(routine, names, { locale: 'nl-NL' });
    expect(view.kind).toBe('Licht aan bij beweging');
    expect(view.facts.find((f) => f.key === 'on')?.lines[0]).toContain('1,5 s');
    expect(view.facts.find((f) => f.key === 'only')?.lines.join(' ')).toContain('oktober t/m februari');
  });

  it('gives each problem its reason, its consequence and the equipment that would work now', () => {
    const [p] = homeLightingRoutineView(routine, names, { locale: 'en' }).problems;
    expect(p?.title).toBe('Landing motion · Presence');
    expect(p?.reason).toContain('25 hours');
    expect(p?.effect.length).toBeGreaterThan(0);
    expect(p?.route).toBeNull();
    expect(p?.replace?.choices).toEqual([{ value: NEW, name: 'Landing motion by the window' }]);
  });

  it('names months as runs, keeping a season over the new year whole', () => {
    expect(homeLightingMonths([1, 2, 10, 11, 12])).toBe('October to February');
    expect(homeLightingMonths([3, 5, 6])).toBe('March and May to June');
    expect(homeLightingMonths([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])).toBe('All year');
    expect(homeLightingMonths([7])).toBe('July');
  });

  it('routes what only new behaviour fixes and offers nothing to choose for it', () => {
    const split = {
      ...routine,
      problems: [
        {
          slot: 'occupancy',
          value: null,
          scene: null,
          why: 'split_quiet',
          route: 'B2',
          option: null,
          candidates: [],
          candidatesMore: 0,
        },
      ],
    } as LightingRoutine;
    const [p] = homeLightingRoutineView(split, names, { locale: 'en' }).problems;
    expect(p?.route).toBe('B2');
    expect(p?.later).toContain('groups of sensors');
    expect(p?.replace).toBeNull();
    expect(homeLightingReplaceable(split)).toEqual([]);
  });
});

describe('choosing replacements', () => {
  const twice = {
    ...routine,
    problems: [
      {
        ...routine.problems[0],
        candidates: [
          { value: NEW, name: 'A' },
          { value: 'hall-motion.presence', name: 'B' },
        ],
      },
      {
        ...routine.problems[0],
        why: 'gone',
        candidates: [
          { value: 'hall-motion.presence', name: 'B' },
          { value: 'landing-lux.illuminance', name: 'Used already' },
        ],
      },
    ],
  } as LightingRoutine;

  it('offers only what passes every place a value is used and isn’t used already', () => {
    const [x] = homeLightingReplaceable(twice);
    expect(x?.choices.map((c) => c.value)).toEqual(['hall-motion.presence']);
    const problems = homeLightingRoutineView(twice, names).problems;
    expect(problems[0]?.replace).not.toBeNull();
    expect(problems[1]?.replace).toBeNull();
    expect(problems[1]?.shared).toBe(true);
  });

  it('asks only for offered replacements, each once', () => {
    expect(homeLightingReplace(routine, new Map())).toBeNull();
    expect(homeLightingReplace(routine, new Map([[OLD, 'attic-spots.brightness']]))).toBeNull();
    expect(homeLightingReplace(routine, new Map([['landing-lamp.brightness', NEW]]))).toBeNull();
    expect(homeLightingReplace(routine, new Map([[OLD, NEW]]))).toEqual([{ from: OLD, to: NEW }]);
  });

  it('keeps a pick after a new reading only while it is still offered', () => {
    const picks = new Map([[OLD, NEW]]);
    expect([...homeLightingKeepPicks(routine, picks)]).toEqual([[OLD, NEW]]);
    expect(homeLightingKeepPicks({ ...routine, problems: [] }, picks).size).toBe(0);
  });
});

describe('a repair’s draft', () => {
  it('is used when it changes nothing but the chosen equipment and keeps the switch', () => {
    expect(homeLightingDraftProblem(repair, asked, rule)).toBeNull();
    const view = homeLightingRepairView(repair, new Map(), names, {
      locale: 'en',
      timeZone: 'Europe/Amsterdam',
    });
    expect(view.replaced[0]?.text).toBe(
      'Landing motion · Presence → Landing motion by the window · Presence',
    );
    expect(view.differs).toBeNull();
    expect(view.afterTone).toBe('ok');
    expect(view.switch).toContain('stays switched on');
    expect(view.expires).toContain('18:05');
  });

  it('is refused when it changes anything else', () => {
    const body = (patch: object) => ({
      ...repair,
      draft: { ...repair.draft, body: { ...repair.draft.body, ...patch } },
    });
    const fade = {
      ...NIGHT_LANDING_BODY.until,
      when: { ...NIGHT_LANDING_BODY.until.when, value: NEW },
      do: [{ do: 'set', device: 'landing-lamp', control: 'brightness', value: 0 }],
    };
    expect(homeLightingDraftProblem(body({ until: fade }) as never, asked, rule)).toBe('body');
    expect(homeLightingDraftProblem(body({ onlyIf: [] }) as never, asked, rule)).toBe('body');
    expect(
      homeLightingDraftProblem(
        { ...repair, draft: { ...repair.draft, willBe: 'off' } } as never,
        asked,
        rule,
      ),
    ).toBe('switch');
    expect(
      homeLightingDraftProblem({ ...repair, draft: { ...repair.draft, name: 'Hall' } }, asked, rule),
    ).toBe('name');
    expect(
      homeLightingDraftProblem(
        repair,
        { ...asked, replace: [{ from: OLD, to: 'hall-motion.presence' }] },
        rule,
      ),
    ).toBe('replaced');
    expect(homeLightingDraftProblem(repair, asked, { ...rule, rule: LIGHTING_REFS.attic })).toBe('rule');
    expect(
      homeLightingDraftProblem(repair, asked, {
        ...rule,
        takesOver: [{ entity: 'automation.landing' }],
      }),
    ).toBe('takes_over');
  });

  it('changes only references even if the old id also appears as a literal', () => {
    const body = {
      when: { on: 'value', value: OLD, test: { is: OLD } },
      guards: [{ if: 'value', value: OLD, test: { is: OLD } }],
      do: [
        { do: 'set', device: 'panel', control: 'label', value: OLD },
        { do: 'notify', says: OLD },
      ],
    };
    expect(homeLightingRenamed(body, [{ from: OLD, to: 'porch.presence' }])).toEqual({
      when: { ...body.when, value: 'porch.presence' },
      guards: [{ if: 'value', value: 'porch.presence', test: { is: OLD } }],
      do: body.do,
    });
  });

  it('puts a replaced light into a step’s device and control', () => {
    const renamed = homeLightingRenamed(NIGHT_LANDING_BODY, [
      { from: 'landing-lamp.brightness', to: 'stair-lamp.brightness' },
    ]) as typeof NIGHT_LANDING_BODY;
    expect(renamed.do[0]).toMatchObject({
      device: 'stair-lamp',
      control: 'brightness',
      transitionMs: 1500,
      minLevel: 10,
    });
    expect(renamed.until.do[0]).toMatchObject({ device: 'stair-lamp', transitionMs: 4000 });
    expect(renamed.when[0]?.value).toBe(OLD);
  });
});

describe('why a rule isn’t a routine, refusals and comparisons', () => {
  it('says each gap with its place and what it needs', () => {
    const out = parse<Extract<RulesLightingOutput, { status: 'not_lighting' }>>(
      LIGHTING_EXAMPLES.notLighting.output,
    );
    const view = homeLightingGapsView(out, { locale: 'en' });
    expect(view.rows[0]?.place).toBe('Steps, item 2');
    expect(view.rows[0]?.route).toBe('R4');
    expect(view.rows[0]?.needs).toContain('waits');
    expect(view.more).toBeNull();
  });

  it('names the value a repair refused', () => {
    const text = homeLightingRefusalText({ why: 'not_candidate', value: NEW }, names, { locale: 'en' });
    expect(text).toContain('Landing motion by the window');
    expect(
      homeLightingRefusalText({ why: 'in_use', value: 'x.y' }, names, { locale: 'en' }, 'Spare sensor'),
    ).toContain('Spare sensor');
  });

  it('lists the fields two routines differ in', () => {
    expect(homeLightingFields(['onSteps', 'hold'], { locale: 'en' })).toBe(
      'what it turns on and the manual override',
    );
  });
});

describe('Bring in’s lights on movement', () => {
  const out = parse<Extract<RulesLightingOutput, { status: 'imports' }>>(LIGHTING_EXAMPLES.imports.output);
  const imports = out.imports;

  it('counts each outcome and says each light’s', () => {
    if (!imports) throw new Error('imports');
    const view = homeLightingImportsView(imports, {
      locale: 'en',
      now: new Date('2026-12-17T20:00:00+01:00'),
    });
    expect(view.counts.map((c) => c.key)).toEqual(['joined', 'routed', 'stays']);
    expect(view.rows[0]?.rule).toBe(LIGHTING_REFS.landingImported);
    expect(view.rows[1]?.line).toContain('run modes');
    expect(view.rows[2]?.outcome).toBe('stays');
    expect(JSON.stringify(view)).not.toContain('automation.');
  });

  it('starts over when Bring in ran again between pages', () => {
    if (!imports) throw new Error('imports');
    expect(homeLightingImportsMerge(imports, { ...imports, at: '2026-12-17T19:00:00+01:00' })).toBeNull();
    expect(homeLightingImportsMerge(imports, imports)?.items).toHaveLength(6);
  });
});
