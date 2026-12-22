/**
 * Climate by room (Home API 2.57) and watering by place (2.58): while Home rehearses every state says what it would do;
 * a room set on its thermostat is changed there; a changeover shows its one order; who moves a valve is a problem only
 * when two really do; setup is choosing, with ids made from names and minutes for seconds, and every item of the made-up
 * home goes into its form and back unchanged; below those minors everything stays as it was. Every step of every check a
 * home makes has words in both languages, a check is never sent for a step only Home can see, and a missing release is
 * nobody's to clear: no answer of a Home box makes the app offer real equipment past it.
 */
import {
  type ClimateCircuitRow,
  type ClimateComfortRow,
  climateItemIsNew,
  type HomeCallInput,
  WORKFLOW_CHECKS,
  WORKFLOW_READY_KINDS,
  WORKFLOW_SECTIONS,
  type WorkflowCheckSession,
  type WorkflowsOutput,
  waterItemIsNew,
} from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { HOME_WORKFLOWS_READY_WORDS } from '../i18n/messages/homeWorkflowsReady';
import { createFakeHomeApp } from './fake';
import {
  HOME_WORKFLOW_NO_NAMES,
  type HomeWorkflowsAccess,
  homeWorkflowsAccess,
  homeWorkflowsWords,
} from './workflows';
import {
  type HomeWorkflowLiveState,
  homeWorkflowCheckBegin,
  homeWorkflowCheckFinishInput,
  homeWorkflowCheckSheet,
  homeWorkflowCheckStepInput,
  homeWorkflowChecksView,
  homeWorkflowGoLiveInput,
  homeWorkflowLiveView,
} from './workflowsChecks';
import {
  homeClimateChangeoverInput,
  homeClimateCircuits,
  homeClimateCompare,
  homeClimateOwners,
  homeClimateRooms,
  homeClimateTarget,
  homeClimateTargetInput,
  homeClimateTargetLengths,
  homeWaterGarden,
  homeWaterPlan,
  homeWorkflowCardLine,
  homeWorkflowReadyWords,
} from './workflowsReady';
import {
  type HomeWorkflowField,
  type HomeWorkflowSetupItem,
  homeWorkflowFields,
  homeWorkflowFormBuild,
  homeWorkflowFormGet,
  homeWorkflowFormOf,
  homeWorkflowFormStart,
  homeWorkflowItemEditable,
  homeWorkflowSections,
} from './workflowsSetup';
import {
  homeWorkflowCandidateRows,
  homeWorkflowDraftChoices,
  homeWorkflowListToggle,
  homeWorkflowPickFound,
} from './workflowsSetupPick';
import { homeWorkflowIdFrom } from './workflowsSetupReady';

const EN = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const NL = { locale: 'nl', timeZone: 'Europe/Amsterdam' };
const NOW = Date.parse('2026-12-17T07:30:00+01:00');
const NEW = { major: 2, minor: 60 };
const W = homeWorkflowReadyWords('en');
const names = HOME_WORKFLOW_NO_NAMES;

const access = (
  kind: 'climate' | 'water',
  role: 'owner' | 'admin' | 'member' = 'owner',
  route: 'home_network' | 'whombat' = 'home_network',
): HomeWorkflowsAccess => homeWorkflowsAccess(NEW, kind, { role, route, connected: true });

const page = (part: string, rows: readonly unknown[], kind = 'climate') =>
  [
    { part, kind, revision: 3, checked: new Date(NOW).toISOString(), [part]: rows, next: null },
  ] as unknown as readonly WorkflowsOutput[];

const ROOM: ClimateComfortRow = {
  zone: 'study',
  name: 'Study',
  room: 'Study',
  temperatureC: 18.1,
  humidityPct: 44,
  surfaceC: 21,
  dewPointC: null,
  heatToC: 18.5,
  coolToC: 24,
  from: 'schedule',
  until: '2026-12-17T10:30:00+01:00',
  setpoint: null,
  energyC: 0,
  does: 'heats',
  why: null,
};
const FLOOR: ClimateCircuitRow = {
  circuit: 'floor',
  name: 'Floor',
  changes: true,
  now: 'heating',
  want: 'heating',
  decidedBy: 'outdoor',
  chosen: null,
  phase: 'steady',
  phaseSince: '2026-10-02T05:10:00+02:00',
  waits: null,
  notBefore: null,
  outdoorMeanC: 5.1,
  supplyC: 31.4,
  open: 3,
  simulated: true,
};

describe('rooms', () => {
  it('say what Home would do while it rehearses, and what it does only for real', () => {
    const [would] = homeClimateRooms(page('comfort', [ROOM]), access('climate'), names, true, NOW, EN);
    const [does] = homeClimateRooms(page('comfort', [ROOM]), access('climate'), names, false, NOW, EN);
    expect(would?.state).toBe(W.rooms.would.heats);
    expect(does?.state).toBe(W.rooms.does.heats);
    // No word for a rehearsal is the word for the real thing, but where neither moves anything.
    for (const locale of ['en', 'nl'] as const) {
      const w = homeWorkflowReadyWords(locale).rooms;
      for (const key of ['heats', 'cools', 'waits', 'protects'] as const)
        expect(w.would[key], `${locale} ${key}`).not.toBe(w.does[key]);
    }
  });

  it('are changed here by everyone, or on the room’s own thermostat', () => {
    const rows = [
      ROOM,
      { ...ROOM, zone: 'living', from: 'thermostat', setpoint: 'living-thermostat.set-to', until: null },
    ];
    const views = homeClimateRooms(
      page('comfort', rows),
      access('climate', 'member', 'whombat'),
      names,
      true,
      NOW,
      EN,
    );
    expect(views.map((v) => v.change)).toEqual([
      { by: 'here' },
      { by: 'thermostat', device: 'living-thermostat' },
    ]);
  });

  it('name why one waits, and never a figure without a fresh reading', () => {
    const waits = { ...ROOM, temperatureC: null, does: 'waits', why: 'no_reading' };
    const [v] = homeClimateRooms(page('comfort', [waits]), access('climate'), names, true, NOW, NL);
    expect(v?.known).toBe(false);
    expect(v?.temperature).toBe(homeWorkflowReadyWords('nl').rooms.none);
    expect(v?.state).toContain('geen verse temperatuur');
  });

  it('move both temperatures together, half a degree at a time, inside the Home box’s bounds', () => {
    expect(homeClimateTarget(ROOM, 1)).toEqual({ heatC: 19.5, coolC: 25 });
    expect(homeClimateTarget(ROOM, 5)).toBeNull();
    const input = homeClimateTargetInput(ROOM, { by: -0.5, minutes: 120 }, 'cooler-please');
    expect(input).toEqual({
      action: 'climate.target',
      request: 'cooler-please',
      zone: 'study',
      heatC: 18,
      coolC: 23.5,
      minutes: 120,
    });
    expect(homeClimateTargetInput(ROOM, null, 'normal-again')).toMatchObject({
      heatC: null,
      coolC: null,
      minutes: null,
    });
    // An hour, two, four, or until the schedule goes on.
    expect(homeClimateTargetLengths(ROOM, NOW, EN).map((l) => l.value)).toEqual([60, 120, 240, 180]);
  });
});

describe('heating or cooling', () => {
  it('shows the six steps of a changeover with the one that is now', () => {
    const changing = {
      ...FLOOR,
      want: 'cooling',
      decidedBy: 'person',
      chosen: { by: null, until: null },
      phase: 'closing_valves',
    };
    const [v] = homeClimateCircuits(page('circuits', [changing]), access('climate', 'admin'), names, NOW, EN);
    expect(v?.steps?.map((s) => s.state)).toEqual(['done', 'done', 'now', 'ahead', 'ahead', 'ahead']);
    expect(v?.title).toBe('Home would now change to cooling');
    expect(v?.choices.map((c) => [c.want, c.chosen])).toEqual([
      ['heating', false],
      ['cooling', true],
      [null, false],
    ]);
    const [real] = homeClimateCircuits(
      page('circuits', [{ ...changing, simulated: false }]),
      access('climate'),
      names,
      NOW,
      EN,
    );
    expect(real?.title).toBe('Changing to cooling');
  });

  it('says why it is held, and is chosen only by an admin at home', () => {
    const held = { ...FLOOR, now: null, phase: 'held', waits: 'mode_unknown' };
    const [v] = homeClimateCircuits(page('circuits', [held]), access('climate', 'member'), names, NOW, EN);
    expect(v?.waits).toBe(W.circuits.waits.mode_unknown);
    expect(v?.tone).toBe('warn');
    expect(v?.choices).toEqual([]);
    expect(v?.noChoice).toBeNull();
    const [away] = homeClimateCircuits(
      page('circuits', [FLOOR]),
      access('climate', 'owner', 'whombat'),
      names,
      NOW,
      EN,
    );
    expect(away?.choices).toEqual([]);
    expect(away?.noChoice).toBe(W.circuits.away);
    const [wall] = homeClimateCircuits(
      page('circuits', [{ ...FLOOR, decidedBy: 'reading' }]),
      access('climate'),
      names,
      NOW,
      EN,
    );
    expect(wall?.noChoice).toBe(W.circuits.elsewhere);
    expect(homeClimateChangeoverInput('floor', 'cooling', 3, 'cool-it-now')).toMatchObject({
      want: 'cooling',
      hours: null,
      revision: 3,
    });
  });
});

describe('who moves a valve, and how the rehearsal compares', () => {
  const owner = {
    valueId: 'living-valve.position',
    item: { item: 'equipment', id: 'living-valve' },
    device: 'Living room loop',
    room: 'Living room',
    writers: ['climate', 'floor_rule'],
    sends: 'floor_rule',
    outside: false,
    conflict: true,
  };
  it('doesn’t call a rehearsal beside the present owner a problem, but two that really move it', () => {
    const [beside] = homeClimateOwners(page('owners', [owner]), true, EN);
    expect(beside).toMatchObject({ conflict: false, tone: 'calm', note: W.owners.wouldLater });
    expect(beside?.line).toContain(W.owners.by.floor_rule);
    const two = { ...owner, writers: ['climate', 'floor_rule', 'rules'] };
    expect(homeClimateOwners(page('owners', [two]), true, EN)[0]).toMatchObject({
      conflict: true,
      tone: 'warn',
    });
    expect(homeClimateOwners(page('owners', [{ ...owner, outside: true }]), true, EN)[0]?.conflict).toBe(
      true,
    );
    expect(homeClimateOwners(page('owners', [owner]), false, EN)[0]?.conflict).toBe(true);
  });

  it('rounds down, so a hundred percent means never different, and waits for an hour of figures', () => {
    const row = (sameMinutes: number, differentMinutes: number) => ({
      equipment: 'living-valve',
      since: '2026-12-10T07:30:00+01:00',
      sameMinutes,
      differentMinutes,
      unknownMinutes: 0,
      last: null,
    });
    const view = (r: unknown) => homeClimateCompare(page('compare', [r]), names, NOW, EN)[0];
    expect(view(row(9_999, 1))?.line).toContain('99 %');
    expect(view(row(600, 0))?.line).toContain('100 %');
    expect(view(row(20, 0))?.line).toBe(W.compare.early);
  });
});

describe('the garden', () => {
  const zone = {
    zone: 'beds',
    name: 'Beds',
    supply: 'well',
    state: 'watering',
    leftS: 360,
    todayS: 240,
    dayLimitS: 2_400,
    last: null,
    ownLimit: 'none',
    simulated: true,
  };
  it('never says a rehearsal waters, and warns where nothing closes without Home', () => {
    const [v] = homeWaterGarden(page('garden', [zone], 'water'), NOW, EN);
    expect(v?.state).toBe('Would water now, 6 min left');
    expect(v?.limit).toEqual({ text: W.garden.limit.none, tone: 'warn' });
    const [real] = homeWaterGarden(page('garden', [{ ...zone, simulated: false }], 'water'), NOW, EN);
    expect(real?.state).toBe('Watering, 6 min left');
  });

  it('lists the next start first, says why one skips, and puts what is off last', () => {
    const base = { enabled: true, would: 'runs', why: null, rainMm: null, totalS: 600 };
    const rows = [
      { ...base, program: 'off', name: 'Off', enabled: false, next: null, would: null },
      { ...base, program: 'later', name: 'Later', next: '2026-12-20T05:30:00+01:00' },
      {
        ...base,
        program: 'dawn',
        name: 'Dawn',
        next: '2026-12-18T05:30:00+01:00',
        would: 'skips',
        why: 'rain_amount',
        rainMm: 7.5,
      },
      {
        ...base,
        program: 'spring',
        name: 'Spring',
        next: '2027-04-02T05:30:00+02:00',
        would: 'skips',
        why: 'season',
      },
    ];
    const plan = homeWaterPlan(page('plan', rows, 'water'), true, NOW, EN);
    expect(plan.map((p) => p.key)).toEqual(['dawn', 'later', 'spring', 'off']);
    expect(plan[0]?.line).toBe('tomorrow 05:30 · Skipped: 7.5 mm of rain');
    expect(plan[1]?.line).toMatch(/^Would start /);
    expect(plan[2]?.line).toBe('Starts again on 2 April 2027');
    expect(plan[3]?.line).toBe(W.plan.off);
  });

  it('and a floor give Home’s card one line', () => {
    expect(
      homeWorkflowCardLine([...page('circuits', [FLOOR]), ...page('comfort', [ROOM, ROOM])], true, NOW, EN),
    ).toBe('Heating · 2 rooms');
    expect(homeWorkflowCardLine(page('garden', [zone], 'water'), true, NOW, EN)).toBe(
      'Would water Beds now, 6 min left',
    );
    expect(homeWorkflowCardLine([], true, NOW, EN)).toBeNull();
  });
});

/* Setup ----------------------------------------------------------------------------------------------------------- */

/** Every item of the made-up home's saved setup, as its Home box holds it. */
async function saved(kind: 'climate' | 'water', from: 'saved' | 'found' = 'saved') {
  const s = createFakeHomeApp({ now: () => new Date(NOW) }).session;
  const opened = await s.call('workflows.setup', { kind, action: 'open', from });
  if (opened.status !== 'draft') throw Error(opened.status);
  const items: HomeWorkflowSetupItem[] = [];
  for (const section of WORKFLOW_SECTIONS[kind]) {
    const out = await s.call('workflows.setup', {
      kind,
      action: 'read',
      section,
    } as HomeCallInput<'workflows.setup'>);
    if (out.status !== 'items') throw Error(out.status);
    items.push(...(out.items as HomeWorkflowSetupItem[]));
  }
  return { s, draft: opened.draft, items };
}

const walk = (fields: readonly HomeWorkflowField[]): HomeWorkflowField[] =>
  fields.flatMap((f) => [
    f,
    ...(f.kind === 'group' || f.kind === 'rows'
      ? walk(f.fields)
      : f.kind === 'variant'
        ? walk(Object.values(f.options).flat())
        : []),
  ]);

describe('setup by choosing', () => {
  it.each(WORKFLOW_READY_KINDS)(
    'takes every item of the made-up home into its form and back (%s)',
    async (kind) => {
      const { items } = await saved(kind);
      expect(items.some((i) => (kind === 'climate' ? climateItemIsNew(i) : waterItemIsNew(i)))).toBe(true);
      for (const it of items) {
        const form = homeWorkflowFormOf(kind, it.section, it.item);
        if (!form) throw Error(`no form for ${it.section}`);
        expect(homeWorkflowFormBuild(kind, it.section, form), JSON.stringify(it)).toEqual({
          ok: true,
          put: it,
        });
      }
    },
  );

  it.each(WORKFLOW_READY_KINDS)(
    'fills a draft from what Home found that its own check accepts (%s)',
    async (kind) => {
      const { s, draft, items } = await saved(kind, 'found');
      expect(items.length).toBeGreaterThan(3);
      expect(await s.call('workflows.setup', { kind, action: 'preview', draft })).toMatchObject({
        status: 'preview',
        issues: [],
        live: { effects: 'simulated' },
      });
    },
  );

  it('asks nobody for an id: a device, a value or another item is always chosen', () => {
    for (const kind of WORKFLOW_READY_KINDS)
      for (const section of homeWorkflowSections(kind))
        for (const f of walk(homeWorkflowFields(kind, section)))
          if (
            (f.kind === 'text' && ['id', 'device', 'value'].includes(f.format)) ||
            (f.kind === 'list' && f.format !== 'word')
          )
            expect(
              !!f.pick || (f.kind === 'text' && !!(f.own || f.filled || f.named)),
              `${kind}.${section}.${f.key}`,
            ).toBe(true);
  });

  it('has words for every field, option and hint, in both languages', () => {
    for (const locale of ['en', 'nl']) {
      const w = homeWorkflowsWords(locale) as unknown as Record<string, Record<string, unknown>>;
      for (const kind of WORKFLOW_READY_KINDS)
        for (const section of homeWorkflowSections(kind))
          for (const f of walk(homeWorkflowFields(kind, section))) {
            const at = `${locale} ${kind}.${section}.${f.key}`;
            if (!(f.kind === 'text' && (f.own || f.filled)) && f.kind !== 'fixed')
              expect(w.field?.[f.label ?? f.key], at).toBeTruthy();
            if ((f.kind === 'group' || f.kind === 'rows') && f.hint)
              expect(w.hint?.[f.hint], at).toBeTruthy();
            if ((f.kind === 'choice' || f.kind === 'variant' || f.kind === 'marks') && f.set !== 'unit')
              for (const option of f.kind === 'variant' ? Object.keys(f.options) : f.options) {
                const set = w.choice?.[f.set] as Record<string, string> | undefined;
                expect(set?.[option === 'mm/h' ? 'mmh' : option], `${at} ${option}`).toBeTruthy();
              }
          }
    }
  });

  it('makes an id from a name, one the draft doesn’t have, and says a missing name', () => {
    expect(homeWorkflowIdFrom('Beds by the shed')).toBe('beds-by-the-shed');
    expect(homeWorkflowIdFrom('2e verdieping, gang')).toBe('e-verdieping-gang');
    expect(homeWorkflowIdFrom('Küche', new Set(['kuche']))).toBe('kuche-2');
    expect(homeWorkflowIdFrom('室内')).toBe('item');
    const long = homeWorkflowIdFrom('The very long bed under the kitchen window');
    expect(long.length).toBeLessThanOrEqual(24);
    expect(homeWorkflowIdFrom('The very long bed under the kitchen window', new Set([long]))).toMatch(/-2$/);
    const start = { ...homeWorkflowFormStart('water', 'supply'), name: 'Mains' };
    expect(homeWorkflowFormBuild('water', 'supply', start, { taken: new Set(['mains']) })).toMatchObject({
      ok: true,
      put: { item: { id: 'mains-2', name: 'Mains', pump: null, meter: null } },
    });
    const built = homeWorkflowFormBuild('water', 'supply', { ...start, name: ' ' });
    expect(built).toMatchObject({ ok: false, problems: [{ path: 'name', code: 'required' }] });
  });

  it('shows minutes for seconds, and leads back to the same seconds for every one of them', () => {
    const exercise = { everyDays: 7, at: '03:00', timeZone: 'Europe/Amsterdam', durationS: 0 };
    for (const durationS of [60, 61, 90, 119, 333, 899, 900]) {
      const form = homeWorkflowFormOf('climate', 'exercise', { ...exercise, durationS });
      expect(homeWorkflowFormBuild('climate', 'exercise', form ?? {})).toMatchObject({
        ok: true,
        put: { item: { durationS } },
      });
    }
    const start = homeWorkflowFormStart('climate', 'exercise', { timeZone: 'Europe/Amsterdam' });
    expect(start.durationS).toBe('2');
    expect(homeWorkflowFormBuild('climate', 'exercise', { ...start, durationS: '99' })).toMatchObject({
      ok: false,
      problems: [{ path: 'durationS', code: 'range', min: 1, max: 15 }],
    });
  });

  it('fills in what follows from a chosen valve', async () => {
    const { s } = await saved('water');
    const found = await s.call('workflows.candidates', { kind: 'water', for: 'valve' });
    if (found.status !== 'candidates') throw Error(found.status);
    const rows = homeWorkflowCandidateRows(found.candidates, EN);
    // What can't be used stands last, says why and can't be chosen.
    expect(rows.at(-1)).toMatchObject({ value: 'pond-valve.on', fits: false, tone: 'warn' });
    const beds = found.candidates[0];
    if (!beds) throw Error('beds');
    const form = homeWorkflowPickFound(homeWorkflowFormStart('water', 'zone'), ['output', 'valueId'], beds);
    expect(homeWorkflowFormGet(form, ['output'])).toMatchObject({
      deviceId: 'beds-valve',
      valueId: 'beds-valve.on',
      operation: 'switch',
    });
    expect(form.name).toBe('Flower beds valve');
    expect(form.deviceLimit).toEqual({ how: 'with_open', slackS: '1' });
    expect(homeWorkflowFormGet(form, ['feedback', 'valueId'])).toBe('beds-flow.on');
    const built = homeWorkflowFormBuild('water', 'zone', { ...form, supplyId: 'well' });
    expect(built).toMatchObject({ ok: true, put: { item: { id: 'flower-beds-valve', supplyId: 'well' } } });
  });

  it('knows a valve head that only opens and closes from one with a position', async () => {
    const { s, items } = await saved('climate');
    const found = await s.call('workflows.candidates', { kind: 'climate', for: 'valve' });
    if (found.status !== 'candidates') throw Error(found.status);
    const pick = (value: string) => {
      const c = found.candidates.find((x) => x.valueId === value);
      if (!c) throw Error(value);
      const form = homeWorkflowPickFound(homeWorkflowFormStart('climate', 'equipment'), ['valueId'], c);
      const built = homeWorkflowFormBuild('climate', 'equipment', form);
      if (!built.ok) throw Error(JSON.stringify(built.problems));
      return built.put.item;
    };
    expect(pick('loop-relay.on-2')).toMatchObject({ drive: { by: 'switch', travelS: 240 } });
    expect(pick('bedroom-valve.position')).not.toHaveProperty('drive');
    expect(homeWorkflowCandidateRows(found.candidates, EN)[0]?.note).toBe(
      'Moved by the older floor routine now',
    );
    const bySection = { equipment: items.filter((i) => i.section === 'equipment') };
    const valves = homeWorkflowDraftChoices(
      { from: 'draft', section: 'equipment', role: 'valve' },
      bySection,
      (id) => id,
    );
    expect(valves.map((v) => v.label)).toContain('Upstairs supply valve');
    expect(valves.map((v) => v.value)).not.toContain('heat-pump');
    expect(homeWorkflowListToggle('a, b', 'a')).toBe('b');
    expect(homeWorkflowListToggle('b', 'c')).toBe('b, c');
  });

  it('stays exactly as it was below 2.57 and 2.58', async () => {
    const climate = { minor: 56 };
    const water = { minor: 57 };
    expect(homeWorkflowSections('climate', climate)).not.toContain('group');
    expect(homeWorkflowSections('water', water)).not.toContain('season');
    for (const [kind, o] of [
      ['climate', climate],
      ['water', water],
    ] as const) {
      for (const section of homeWorkflowSections(kind, o))
        for (const f of walk(homeWorkflowFields(kind, section, o)))
          expect([f.pick, f.more, f.drop], `${kind}.${section}.${f.key}`).toEqual([
            undefined,
            undefined,
            undefined,
          ]);
      const { items } = await saved(kind);
      const isNew = kind === 'climate' ? climateItemIsNew : waterItemIsNew;
      for (const it of items) expect(homeWorkflowItemEditable(kind, it.section, it.item, o)).toBe(!isNew(it));
    }
  });
});

/* Checks and real use --------------------------------------------------------------------------------------------- */

describe('checks', () => {
  it('have words for every check and every step a home makes, in both languages', () => {
    for (const locale of ['en', 'nl']) {
      const w = homeWorkflowReadyWords(locale).checks;
      const steps = w.steps as Readonly<Record<string, Readonly<Record<string, string>>>>;
      const name = w.name as Readonly<Record<string, string>>;
      for (const kind of WORKFLOW_READY_KINDS)
        for (const [check, def] of Object.entries(WORKFLOW_CHECKS[kind])) {
          expect(name[check], `${locale} ${check}`).toBeTruthy();
          if (def.where === 'home')
            for (const [step] of def.steps)
              expect(steps[check]?.[step], `${locale} ${check}.${step}`).toBeTruthy();
        }
    }
  });

  it('walk through a valve: Home sees it, the person answers, and only then it can pass', async () => {
    let time = NOW;
    const s = createFakeHomeApp({ now: () => new Date(time) }).session;
    const list = async () => {
      const out = await s.call('workflows.checks', { action: 'list', kind: 'climate' });
      if (out.status !== 'checks') throw Error(out.status);
      return out;
    };
    const first = await list();
    const view = homeWorkflowChecksView([first], 'climate', access('climate'), names, new Map(), NOW, EN);
    expect(view?.progress).toMatch(/^1 of \d+ done$/);
    // The bench's checks are named once each and offer nothing.
    expect(view?.bench.length).toBeGreaterThan(5);
    expect(view?.groups.flatMap((g) => g.rows).every((r) => r.row.where === 'home')).toBe(true);
    const member = homeWorkflowChecksView(
      [first],
      'climate',
      access('climate', 'member'),
      names,
      new Map(),
      NOW,
      EN,
    );
    expect(member?.groups.flatMap((g) => g.rows).every((r) => r.action === null)).toBe(true);
    expect(member?.why).toBe(W.checks.member);

    const row = first.checks.find((r) => r.item.id === 'living-valve' && r.check === 'valve_moves');
    const bench = first.checks.find((r) => r.where === 'bench');
    if (!row || !bench) throw Error('rows');
    expect(homeWorkflowCheckBegin('climate', bench, first.revision, 'bench-please')).toBeNull();
    const begin = homeWorkflowCheckBegin('climate', row, first.revision, 'begin-valve');
    if (!begin) throw Error('begin');
    const ask = async (input: HomeCallInput<'workflows.checks'>): Promise<WorkflowCheckSession> => {
      const out = await s.call('workflows.checks', input);
      if (out.status !== 'session') throw Error(JSON.stringify(out));
      return out.session;
    };
    let walkNow = await ask(begin);
    const sheet = () => homeWorkflowCheckSheet(walkNow, names, time, EN);
    expect(sheet().now).toMatchObject({ kind: 'watch', text: W.checks.steps.valve_moves.closed_first });
    // A step only Home can see is never said by a person.
    expect(homeWorkflowCheckStepInput(walkNow, { as: 'done' }, 'i-saw-it')).toBeNull();
    expect(
      homeWorkflowCheckFinishInput(walkNow, 'passed', { witness: '', note: '' }, 'pass-early'),
    ).toBeNull();
    const watch = () => ask({ action: 'watch', kind: 'climate', session: walkNow.session });
    time += 9_000;
    walkNow = await watch();
    expect(sheet().now).toMatchObject({ kind: 'answer', step: 'right_room' });
    expect(sheet().made).toHaveLength(2);
    const yes = homeWorkflowCheckStepInput(walkNow, { as: 'answer', yes: true }, 'right-room');
    if (!yes) throw Error('yes');
    walkNow = await ask(yes);
    time += 5_000;
    walkNow = await watch();
    expect(sheet()).toMatchObject({ now: null, mayPass: true, moved: null });
    const finish = homeWorkflowCheckFinishInput(walkNow, 'passed', { witness: ' ', note: '' }, 'keep-result');
    expect(finish).toMatchObject({ verdict: 'passed', witness: null, note: null });
    if (!finish) throw Error('finish');
    expect(await s.call('workflows.checks', finish)).toMatchObject({ status: 'recorded', again: false });
    const after = homeWorkflowChecksView(
      [await list()],
      'climate',
      access('climate'),
      names,
      new Map(),
      time,
      EN,
    );
    expect(after?.progress).toMatch(/^2 of /);
  });

  it('can’t pass on a no, and takes a figure only as a number', async () => {
    let time = NOW;
    const s = createFakeHomeApp({ now: () => new Date(time) }).session;
    const begin = {
      action: 'begin',
      kind: 'climate',
      revision: 1,
      check: 'own_protection',
      item: { item: 'equipment', id: 'heat-pump' },
      valueId: null,
      request: 'begin-pump',
    } as const;
    const out = await s.call('workflows.checks', begin);
    if (out.status !== 'session') throw Error(out.status);
    const no = homeWorkflowCheckStepInput(out.session, { as: 'answer', yes: false }, 'no-limit');
    if (!no) throw Error('no');
    const next = await s.call('workflows.checks', no);
    if (next.status !== 'session') throw Error(next.status);
    expect(next.session.mayPass).toBe(false);
    expect(homeWorkflowCheckSheet(next.session, names, time, EN).made[0]).toMatchObject({
      detail: W.checks.told.no,
      tone: 'warn',
    });
    expect(
      homeWorkflowCheckStepInput(next.session, { as: 'measured', typed: 'warm' }, 'cut-off-set-to'),
    ).toBeNull();
    expect(
      homeWorkflowCheckStepInput(next.session, { as: 'measured', typed: '45,5' }, 'cut-off-set-to'),
    ).toMatchObject({
      made: { as: 'measured', measured: { value: 45.5, unit: '°C' } },
    });
    // After its hour it can only be started again.
    time += 61 * 60_000;
    expect(homeWorkflowCheckSheet(next.session, names, time, EN).expired).toBe(true);
    expect(
      await s.call('workflows.checks', { action: 'watch', kind: 'climate', session: next.session.session }),
    ).toMatchObject({ status: 'refused', why: 'no_session' });
  });
});

describe('real equipment', () => {
  const state = (over: Partial<HomeWorkflowLiveState> = {}): HomeWorkflowLiveState => ({
    status: 'live_state',
    kind: 'water',
    revision: 9,
    digest: 'ab'.repeat(16),
    now: 'rehearsal',
    release: { outstanding: ['independent_safety_review', 'physical_validation'] },
    blockers: [
      { blocker: 'independent_safety_review', item: null, check: null, by: 'nobody' },
      { blocker: 'physical_validation', item: null, check: null, by: 'nobody' },
      { blocker: 'no_device_limit', item: { item: 'zone', id: 'lawn' }, check: null, by: 'owner' },
    ],
    total: 3,
    next: null,
    canGoLive: false,
    since: null,
    ...over,
  });
  const view = (s: HomeWorkflowLiveState, a = access('water')) => {
    const v = homeWorkflowLiveView([s], a, names, NOW, EN);
    if (!v) throw Error('view');
    return v;
  };

  it('says a missing release as nobody’s to clear, and never offers the switch past it', () => {
    // Even if every other answer said yes.
    for (const s of [state(), state({ canGoLive: true, blockers: [], total: 0 })]) {
      const v = view(s);
      expect(v.release).toBe(W.live.release);
      expect(v).toMatchObject({ canGoLive: false, accept: [], live: false });
      expect(homeWorkflowGoLiveInput('water', v, new Set(['zone:lawn']), 'go-live-now')).toBeNull();
    }
    const v = view(state());
    const said = v.groups.flatMap((g) => g.rows.map((r) => r.text));
    expect(said).toEqual(['Lawn doesn’t close by itself']);
    expect(v.title).toBe(W.live.inWayLater);
  });

  it('on a released box asks the owner to accept each by name, at home, and only then goes', () => {
    const released = state({ release: { outstanding: [] }, canGoLive: true, total: 1 });
    released.blockers = released.blockers.slice(2);
    const v = view(released);
    expect(v).toMatchObject({ release: null, canGoLive: true, groups: [] });
    expect(v.accept.map((a) => a.label)).toEqual(['I know Lawn stays open if Home or the network fails']);
    expect(homeWorkflowGoLiveInput('water', v, new Set(), 'go-live-now')).toBeNull();
    expect(homeWorkflowGoLiveInput('water', v, new Set(['zone:lawn']), 'go-live-now')).toMatchObject({
      action: 'go_live',
      revision: 9,
      accept: [{ item: 'zone', id: 'lawn' }],
    });
    expect(view(released, access('water', 'admin')).canGoLive).toBe(false);
    expect(view(released, access('water', 'owner', 'whombat')).canGoLive).toBe(false);
    const live = state({
      release: { outstanding: [] },
      now: 'live',
      since: '2026-12-01T09:00:00Z',
      blockers: [],
      total: 0,
    });
    expect(view(live, access('water', 'admin'))).toMatchObject({
      live: true,
      canGoBack: true,
      canGoLive: false,
    });
    expect(view(live, access('water', 'member')).canGoBack).toBe(false);
  });

  it('is refused by the made-up home whatever is asked', async () => {
    const s = createFakeHomeApp().session;
    for (const kind of WORKFLOW_READY_KINDS) {
      const read = await s.call('workflows.live', { action: 'read', kind });
      if (read.status !== 'live_state' || !read.digest) throw Error('state');
      expect(read).toMatchObject({ canGoLive: false, now: 'rehearsal' });
      expect(
        await s.call('workflows.live', {
          action: 'go_live',
          kind,
          revision: read.revision,
          digest: read.digest,
          accept: [],
          request: `go-live-${kind}`,
        }),
      ).toMatchObject({ status: 'refused', why: 'live_blocked' });
    }
  });
});

describe('the made-up floor', () => {
  it('changes over in six steps when it is told to, and a room for a while', async () => {
    let time = NOW;
    const s = createFakeHomeApp({ now: () => new Date(time) }).session;
    const circuits = async () => {
      const out = await s.call('workflows', { kind: 'climate', part: 'circuits' });
      if (out.part !== 'circuits') throw Error(out.part);
      return out;
    };
    const { revision } = await circuits();
    const input = homeClimateChangeoverInput('floor', 'cooling', revision, 'to-cooling');
    if (!input) throw Error('input');
    expect(await s.call('workflows.control', input)).toMatchObject({ status: 'done' });
    const seen: string[] = [];
    for (let i = 0; i < 7; i++) {
      seen.push((await circuits()).circuits[0]?.phase ?? '');
      time += 3_000;
    }
    expect(seen).toEqual([
      'stopping_source',
      'run_on',
      'closing_valves',
      'settling',
      'switching',
      'confirming',
      'steady',
    ]);
    expect((await circuits()).circuits[0]).toMatchObject({ now: 'cooling', decidedBy: 'person' });
    const target = (zone: string) =>
      s.call('workflows.control', {
        action: 'climate.target',
        zone,
        heatC: 19,
        coolC: 24,
        minutes: 60,
        request: `warm-${zone}`,
      });
    expect(await target('living')).toMatchObject({ why: 'set_elsewhere' });
    expect(await target('study')).toMatchObject({ status: 'done' });
    const rooms = await s.call('workflows', { kind: 'climate', part: 'comfort' });
    expect(rooms.part === 'comfort' && rooms.comfort.find((r) => r.zone === 'study')).toMatchObject({
      from: 'person',
      heatToC: 19,
    });
  });

  it('keeps an older app from editing it, and answers it only what it can read', async () => {
    const older = createFakeHomeApp({ minor: 56 }).session;
    await expect(older.call('workflows.checks', { action: 'list', kind: 'climate' })).rejects.toMatchObject({
      code: 'unknown_call',
    });
    const out = await older.call('workflows', { kind: 'climate', part: 'equipment' });
    expect(out.part === 'equipment' && out.equipment.map((e) => e.role)).not.toContain('selector');
  });
});

describe('Dutch', () => {
  it('has every English word, keeping each placeholder', () => {
    const { en, nl } = HOME_WORKFLOWS_READY_WORDS as unknown as Record<'en' | 'nl', Record<string, unknown>>;
    const marks = (v: unknown) =>
      [
        ...new Set(
          [...(typeof v === 'string' ? v : JSON.stringify(v ?? '')).matchAll(/\{(\w+)\}/g)].map((m) => m[1]),
        ),
      ].sort();
    expect(Object.keys(nl).sort()).toEqual(Object.keys(en).sort());
    for (const [key, text] of Object.entries(en)) expect([key, marks(nl[key])]).toEqual([key, marks(text)]);
  });
});
