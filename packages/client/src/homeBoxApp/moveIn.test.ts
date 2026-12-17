/**
 * The familiar move-in's pure parts (Home API 2.22): which dashboards the start screens copy and whose start each
 * becomes, how a dashboard tap goes while the home moves, and what the status page and its notes say.
 */
import {
  DASHBOARD_NOT_COPIED_MAX,
  type DashboardsBringInOutput,
  type DashboardsList,
  HaDashboards,
  ImportPreview,
  MigrationStatus,
  MoveInRow,
} from '@whombat/home-api/v2';
import { MOVE_IN_EXAMPLES, MOVE_IN_OLDER_CALLS, MOVE_IN_ROWS } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import type { HomeMigrateBringInView } from './migrate';
import {
  HOME_MOVE_IN_NOT_COPIED_SHOWN,
  HOME_MOVE_IN_START_DEFAULTS,
  type HomeMoveInStartChoices,
  homeMoveInBringInView,
  homeMoveInCompatibilityView,
  homeMoveInNotCopiedForAsk,
  homeMoveInNotCopiedView,
  homeMoveInPressNote,
  homeMoveInRowsByValue,
  homeMoveInSet,
  homeMoveInSourcesView,
  homeMoveInSpoken,
  homeMoveInStartPlan,
  homeMoveInStartsDone,
  homeMoveInStartsView,
  homeMoveInStatusView,
  homeMoveInStops,
  homeMoveInTap,
  homeMoveInWords,
} from './moveIn';

const NOW = new Date('2026-12-16T09:30:00+01:00');
const o = { locale: 'en', now: NOW, timeZone: 'Europe/Amsterdam' };

/** Home Assistant's two dashboards: `lovelace` brought in on 5 December, the hall tablet's never. */
const ha = HaDashboards.parse(MOVE_IN_OLDER_CALLS['ha.dashboards'].output);
const none: DashboardsList = { dashboards: [], start: null };
const choose = (c: Partial<HomeMoveInStartChoices> = {}) => ({ ...HOME_MOVE_IN_START_DEFAULTS, ...c });
const row = (r: object) => MoveInRow.parse(structuredClone(r));

describe('the start screens', () => {
  it('copies only the asker’s own start by default, privately, as their start', () => {
    const plan = homeMoveInStartPlan(ha, none, choose());
    expect(plan.steps).toEqual([
      {
        kind: 'bring_in',
        path: 'dashboard-hall',
        title: 'Hall tablet',
        for: 'yours',
        input: { dashboard: 'dashboard-hall', shared: false, startFor: 'me' },
        thenStart: false,
      },
    ]);
    expect(plan.household).toEqual(['lovelace']);
    expect(plan.ai).toBe(false);
    const view = homeMoveInStartsView(plan, choose(), o);
    expect(view.rows).toMatchObject([{ path: 'dashboard-hall', shared: false }]);
    expect(view.household?.on).toBe(false);
    expect(view.privateNote).not.toBeNull();
    expect(view.layouts.map((l) => [l.layout, l.chosen])).toEqual([
      ['familiar', true],
      ['improve', false],
      ['fresh', false],
    ]);
  });

  it('copies the household’s starts as shared ones only on the asker’s yes, never one Home already has', () => {
    const plan = homeMoveInStartPlan(ha, none, choose({ household: true }));
    // The asker's start is among the household's: one shared copy for everyone who opened it first, the asker too.
    expect(plan.steps).toMatchObject([
      {
        kind: 'bring_in',
        path: 'dashboard-hall',
        input: { shared: true, startFor: 'matched' },
        thenStart: false,
      },
    ]);
    // Overview was brought in before: not copied twice.
    expect(plan.skipped).toEqual([
      { path: 'lovelace', title: 'Overview', why: 'already', when: '2026-12-05T20:14:00+01:00' },
    ]);
    const view = homeMoveInStartsView(plan, choose({ household: true }), o);
    expect(view.skipped).toHaveLength(1);
    expect(view.skipped[0]).toContain('Overview');
    expect(view.privateNote).toBeNull();
  });

  it('says only once who sees the asker’s own copy, and never that one is made when none is', () => {
    const w = homeMoveInWords('en').starts;
    // Shared or not is the share choice's own line; the note only says the household's starts stay out.
    const mine = homeMoveInStartsView(homeMoveInStartPlan(ha, none, choose()), choose(), o);
    expect(mine.privateNote).toBe(w.share.off);
    const shared = choose({ shareYours: true });
    expect(homeMoveInStartsView(homeMoveInStartPlan(ha, none, shared), shared, o).privateNote).toBe(
      w.share.off,
    );
    // Home brought the asker's start in before: no private copy is made, so nothing says one is.
    const brought = HaDashboards.parse({
      ...ha,
      dashboards: ha.dashboards.map((d) => ({ ...d, broughtIn: '2026-12-10T10:00:00+01:00' })),
    });
    const again = homeMoveInStartPlan(brought, none, choose());
    expect(again.steps.filter((s) => s.kind === 'bring_in')).toEqual([]);
    expect(homeMoveInStartsView(again, choose(), o).privateNote).toBeNull();
  });

  it('offers a fresh private copy on restart and keeps the existing start', () => {
    const imported = HaDashboards.parse({
      ...ha,
      recommended: { ...ha.recommended, matched: ['dashboard-hall'] },
      dashboards: ha.dashboards.map((d) => ({ ...d, broughtIn: '2026-12-10T10:00:00+01:00' })),
    });
    const mine = { ...none, start: 'hb_familyaaaaaaaaaa' };
    const plan = homeMoveInStartPlan(imported, mine, choose(), true);
    expect(plan.steps).toMatchObject([
      { kind: 'bring_in', input: { dashboard: 'dashboard-hall', shared: false } },
    ]);
    expect(plan.steps[0]?.kind === 'bring_in' && plan.steps[0].input.startFor).toBeUndefined();
    expect(plan.tablets.map((t) => t.path)).toEqual(['lovelace']);
    expect(homeMoveInStartPlan(imported, mine, choose()).steps).toHaveLength(0);
  });

  it('keeps a start the asker already chose here', () => {
    const plan = homeMoveInStartPlan(
      ha,
      {
        dashboards: [{ id: 'hb_familyaaaaaaaaaa', name: 'My start' } as DashboardsList['dashboards'][number]],
        start: 'hb_familyaaaaaaaaaa',
      },
      choose(),
    );
    expect(plan.keepsStart).toBe(true);
    expect(plan.steps).toMatchObject([
      { kind: 'bring_in', input: { dashboard: 'dashboard-hall', shared: false } },
    ]);
    expect(plan.steps[0]?.kind === 'bring_in' && plan.steps[0].input.startFor).toBeUndefined();
    expect(homeMoveInStartsView(plan, choose(), o).yours?.line).toContain('My start');
  });

  it('makes an earlier copy the asker’s start rather than copying it again, when it is the only one', () => {
    const before = HaDashboards.parse({
      ...ha,
      recommended: { ...ha.recommended, copies: [{ path: 'dashboard-hall', id: 'hb_hallaaaaaaaaaaaa' }] },
      dashboards: ha.dashboards.map((d) => ({ ...d, broughtIn: '2026-12-10T10:00:00+01:00' })),
    });
    const copy = (id: string) => ({
      id,
      name: 'Hall tablet',
      shared: false,
      maker: 'hp_maraaaaaaaaaaaaaa',
      mine: true,
      madeBy: 'bring_in' as const,
      pages: 1,
      changed: '2026-12-10T10:00:00+01:00',
    });
    const once = homeMoveInStartPlan(
      before,
      { dashboards: [copy('hb_hallaaaaaaaaaaaa')], start: null },
      choose(),
    );
    expect(once.steps).toMatchObject([{ kind: 'start', dashboard: 'hb_hallaaaaaaaaaaaa' }]);
    // A rename is fine. A duplicate title without an exact source match cannot identify a start.
    expect(
      homeMoveInStartPlan(
        before,
        { dashboards: [{ ...copy('hb_hallaaaaaaaaaaaa'), name: 'Renamed' }], start: null },
        choose(),
      ).steps,
    ).toHaveLength(1);
    expect(
      homeMoveInStartPlan(
        ha,
        { dashboards: [copy('hb_hallbbbbbbbbbbbb')], start: null },
        choose({ dashboard: 'lovelace' }),
      ).steps[0]?.kind,
    ).not.toBe('start');
    const twice = homeMoveInStartPlan(
      { ...before, recommended: before.recommended && { ...before.recommended, copies: [] } },
      { dashboards: [copy('hb_hallaaaaaaaaaaaa'), copy('hb_hallbbbbbbbbbbbb')], start: null },
      choose(),
    );
    expect(twice.steps).toEqual([]);
    expect(twice.skipped.map((s) => s.path)).toEqual(['dashboard-hall']);
  });

  it('lets a person select a private start when Home Assistant has none', () => {
    const plan = homeMoveInStartPlan(
      { ...ha, recommended: null },
      none,
      choose({ dashboard: 'dashboard-hall' }),
    );
    expect(plan.steps).toMatchObject([
      { input: { dashboard: 'dashboard-hall', shared: false, startFor: 'me' } },
    ]);
  });

  it('falls back on Home Assistant’s start for everyone, and makes that copy the asker’s start itself', () => {
    const home = HaDashboards.parse({
      dashboards: ha.dashboards.map((d) => ({ ...d, broughtIn: null })),
      recommended: { yours: null, home: 'lovelace', matched: ['lovelace'], files: false },
    });
    const shared = homeMoveInStartPlan(home, none, choose({ household: true }));
    expect(shared.yours).toMatchObject({ path: 'lovelace', from: 'home' });
    // `matched` leaves an asker Bring in didn't match alone, so the copy becomes theirs after.
    expect(shared.steps).toMatchObject([
      { path: 'lovelace', input: { shared: true, startFor: 'matched' }, thenStart: true },
    ]);
    expect(homeMoveInStartPlan(home, none, choose()).steps).toMatchObject([
      { path: 'lovelace', input: { shared: false, startFor: 'me' }, thenStart: false },
    ]);
  });

  it('copies a wall tablet’s dashboard for everyone without changing a start, and nothing when fresh', () => {
    const more = HaDashboards.parse({
      ...ha,
      dashboards: [
        ...ha.dashboards,
        { path: 'dashboard-wall', title: 'Wall', views: 2, cards: 9, customCards: 0, broughtIn: null },
      ],
    });
    const plan = homeMoveInStartPlan(more, none, choose({ tablet: 'dashboard-wall' }));
    expect(plan.tablets).toEqual([{ path: 'dashboard-wall', title: 'Wall' }]);
    expect(plan.steps.at(-1)).toMatchObject({
      for: 'tablet',
      input: { dashboard: 'dashboard-wall', shared: true },
    });
    expect(plan.steps.at(-1)?.kind === 'bring_in' && plan.steps.at(-1)).not.toHaveProperty('input.startFor');
    const fresh = homeMoveInStartPlan(
      more,
      none,
      choose({ layout: 'fresh', household: true, tablet: 'dashboard-wall' }),
    );
    expect(fresh.steps).toEqual([]);
    const view = homeMoveInStartsView(fresh, choose({ layout: 'fresh' }), o);
    expect(view.tablet).toBeNull();
    expect(view.household).toBeNull();
    expect(homeMoveInStartPlan(more, none, choose({ layout: 'improve' })).ai).toBe(true);
  });

  it('knows nobody’s start below 2.22', () => {
    const older = HaDashboards.parse({ dashboards: ha.dashboards });
    const plan = homeMoveInStartPlan(older, none, choose({ household: true }));
    expect(plan.yours).toBeNull();
    expect(plan.steps).toEqual([]);
    expect(homeMoveInStartsView(plan, choose(), o).yoursNone).not.toBeNull();
    expect(homeMoveInSpoken({ major: 2, minor: 21 })).toBe(false);
    expect(homeMoveInSpoken({ major: 2, minor: 22 })).toBe(true);
  });

  it('says what copying left out of each copy, what failed and where Home opens now', () => {
    const out = {
      ...MOVE_IN_OLDER_CALLS['dashboards.bringIn'].output,
      notCopied: [{ what: 'custom:button-card', why: 'custom_card' as const }],
    } as never;
    const said = homeMoveInStartsDone(
      {
        copied: [{ path: 'dashboard-hall', title: 'Hall tablet', out }],
        failed: [{ path: 'lovelace', title: 'Overview', error: new Error('x') }],
        start: 'hb_hallaaaaaaaaaaaa',
        before: null,
      },
      { hb_hallaaaaaaaaaaaa: 'Hall tablet' },
      o,
    );
    expect(said.lines).toHaveLength(2);
    expect(said.lines[0]).toContain('Overview');
    expect(said.lines.at(-1)).toContain('Hall tablet');
    // What it left out is each copy's own, with its part and its reason, not a count in the banner.
    expect(said.notCopied).toHaveLength(1);
    expect(said.notCopied[0]).toMatchObject({ count: 1, items: [{ what: 'custom:button-card' }] });
  });
});

describe('what a copy left out', () => {
  const bringIn = MOVE_IN_OLDER_CALLS['dashboards.bringIn'].output as unknown as DashboardsBringInOutput;
  const copy = (notCopied: DashboardsBringInOutput['notCopied'], shared = false) => ({
    out: { ...bringIn, dashboard: { ...bringIn.dashboard, shared }, notCopied },
  });
  const parts = (n: number, why: DashboardsBringInOutput['notCopied'][number]['why'] = 'custom_card') =>
    Array.from({ length: n }, (_, i) => ({ what: `custom:card-${i}`, why }));

  it('names each part and why, and who sees the copy', () => {
    const view = homeMoveInNotCopiedView(
      copy([
        { what: 'custom:weather-radar-card', why: 'custom_card' },
        { what: 'camera.front_door', why: 'no_home_value' },
      ]),
      o,
    );
    expect(view).toMatchObject({
      dashboard: bringIn.dashboard.id,
      name: bringIn.dashboard.name,
      shared: false,
      who: homeMoveInWords('en').starts.onlyYou,
      count: 2,
      more: null,
    });
    expect(view?.summary).toContain('2');
    expect(view?.items.map((i) => [i.what, i.why])).toEqual([
      ['custom:weather-radar-card', 'custom_card'],
      ['camera.front_door', 'no_home_value'],
    ]);
    expect(new Set(view?.items.map((i) => i.reason)).size).toBe(2);
    expect(homeMoveInNotCopiedView(copy([], true), o)).toBeNull();
    expect(homeMoveInNotCopiedView(copy(parts(1), true), o)?.who).toBe(homeMoveInWords('en').starts.everyone);
  });

  it('counts what the Home box left off its full list, and shows a bounded number of parts', () => {
    const full = [...parts(DASHBOARD_NOT_COPIED_MAX - 1), { what: '37 more', why: 'too_many' as const }];
    const view = homeMoveInNotCopiedView(copy(full), o);
    // Its own count of the rest goes into the total, never shown as a part of the dashboard.
    expect(view?.count).toBe(DASHBOARD_NOT_COPIED_MAX - 1 + 37);
    expect(view?.summary).toContain(String(DASHBOARD_NOT_COPIED_MAX - 1 + 37));
    expect(view?.items).toHaveLength(HOME_MOVE_IN_NOT_COPIED_SHOWN);
    expect(view?.items.some((i) => i.what === '37 more')).toBe(false);
    expect(view?.more).toContain(String(DASHBOARD_NOT_COPIED_MAX - 1 + 37 - HOME_MOVE_IN_NOT_COPIED_SHOWN));
    const shrunk = homeMoveInNotCopiedView(copy([...parts(10), { what: '90 more', why: 'too_many' }]), o);
    expect(shrunk?.items).toHaveLength(10);
    expect(shrunk?.count).toBe(100);
    // A full list that doesn't say how many more is at least that many.
    const most = homeMoveInNotCopiedView(copy(parts(DASHBOARD_NOT_COPIED_MAX)), o);
    expect(most?.count).toBe(DASHBOARD_NOT_COPIED_MAX);
    expect(most?.summary).toBe(
      homeMoveInWords('en').starts.leftOut.atLeast.replace('{count}', String(DASHBOARD_NOT_COPIED_MAX)),
    );
    // A short list that happens to end in those words is a part like any other.
    const short = homeMoveInNotCopiedView(copy([{ what: '3 more', why: 'too_many' }]), o);
    expect(short).toMatchObject({ count: 1, items: [{ what: '3 more' }] });
  });

  it('gives an assistant only the reasons, never Home Assistant’s names', () => {
    const asked = homeMoveInNotCopiedForAsk([{ what: 'custom:button-card', why: 'custom_card' }] as never);
    expect(asked).toEqual([{ why: 'custom_card' }]);
  });

  it('says it in Dutch', () => {
    const view = homeMoveInNotCopiedView(copy(parts(2, 'unsupported_card')), { ...o, locale: 'nl' });
    expect(view?.summary).toBe(homeMoveInWords('nl').starts.leftOut.count(2));
    expect(view?.who).toBe(homeMoveInWords('nl').starts.onlyYou);
  });
});

describe('Bring in’s preview on a Home box with the start screens', () => {
  it('doesn’t say dashboards stay in Home Assistant, and leaves every other row as it was', () => {
    const row = (key: string, title: string) => ({
      key,
      icon: null,
      tone: null,
      title,
      lines: ['line'],
      mono: null,
      count: null,
    });
    const view: HomeMigrateBringInView = {
      title: 't',
      read: 'r',
      groups: [
        {
          key: 'left',
          label: 'Left out',
          rows: [row('zigbee', 'Zigbee'), row('rest', 'Dashboards')],
          quiet: true,
        },
      ],
      submit: null,
      nothingNew: 'n',
      until: 'u',
    };
    const w = homeMoveInWords('en').sources;
    const moved = homeMoveInBringInView(view, o);
    expect(moved.groups[0]?.rows.map((r) => [r.title, r.lines])).toEqual([
      ['Zigbee', ['line']],
      [w.rest, [w.restLine]],
    ]);
    expect(view.groups[0]?.rows[1]?.title).toBe('Dashboards');
  });
});

describe('a dashboard tap during the move', () => {
  const connected = row(MOVE_IN_ROWS.connected);
  const native = row(MOVE_IN_ROWS.native);
  const gate = row(MOVE_IN_ROWS.readOnlySafety);

  it('goes through Home Assistant by the row’s key for the owner, and nowhere for anyone else', () => {
    expect(homeMoveInTap(connected, true, 'owner')).toEqual({
      call: 'migration.control',
      key: connected.key,
      set: { control: 'power', on: true },
    });
    expect(homeMoveInTap(connected, 140, 'owner')).toMatchObject({
      set: { control: 'brightness', percent: 100 },
    });
    expect(homeMoveInTap(connected, true, 'admin')).toMatchObject({ call: 'none', name: 'Bedside lamp' });
    // Not a light's power or brightness: nothing goes through Home Assistant for it.
    expect(homeMoveInTap(connected, 'up', 'owner')).toMatchObject({ call: 'none' });
  });

  it('is Home’s own for a row Home reaches itself and for a value no row names; a gate is only shown', () => {
    expect(homeMoveInTap(native, false, 'owner')).toEqual({ call: 'control', value: null });
    expect(homeMoveInTap(undefined, false, 'owner')).toEqual({ call: 'control', value: null });
    expect(homeMoveInTap(gate, true, 'owner')).toEqual({
      call: 'none',
      name: 'Garden gate',
      reasons: ['yaml_only', 'safety'],
    });
    // While compatibility can't switch now, the light is shown and not switched.
    const off = { ...connected, controls: connected.controls.map((c) => ({ ...c, now: false })) };
    expect(homeMoveInTap(off, true, 'owner')).toMatchObject({ call: 'none' });
  });

  it('sends a brought-in light’s dashboard reference nowhere itself: only its row’s key or native value', () => {
    const ref = 'move-0123456789abcdef01234567.on';
    const lamp = row({ ...MOVE_IN_ROWS.connected, dashboardValues: [ref] });
    expect(homeMoveInRowsByValue([lamp]).get(ref)?.key).toBe(lamp.key);
    expect(homeMoveInTap(lamp, true, 'owner', ref)).toMatchObject({
      call: 'migration.control',
      key: lamp.key,
    });
    // Home reaches it itself now: its native value, never the reference.
    const own = row({ ...MOVE_IN_ROWS.native, dashboardValues: [ref] });
    expect(homeMoveInTap(own, true, 'owner', ref)).toEqual({ call: 'control', value: 'kitchen-ceiling.on' });
    // No row says how: nothing is sent, and the note says Home doesn't know yet.
    expect(homeMoveInTap(undefined, true, 'owner', ref)).toEqual({ call: 'none', name: '', reasons: [] });
    expect(homeMoveInTap(undefined, true, 'owner', 'kitchen-ceiling.on')).toEqual({
      call: 'control',
      value: null,
    });
    expect(homeMoveInPressNote({ state: 'read_only', name: '', reasons: [] }, o)).toBe(
      homeMoveInWords('en').tap.unknown,
    );
  });

  it('finds a row by any of its values', () => {
    const by = homeMoveInRowsByValue([connected, native]);
    expect(by.get('bedroom-bedside-lamp.level')?.key).toBe(connected.key);
    expect(by.get('kitchen-ceiling.on')?.key).toBe(native.key);
    expect(homeMoveInSet('open')).toBeNull();
  });

  it('says a tap that wasn’t confirmed, was refused or is only shown, in both languages', () => {
    for (const locale of ['en', 'nl']) {
      const w = homeMoveInWords(locale);
      expect(homeMoveInPressNote({ state: 'unconfirmed' }, { locale })).toBe(w.tap.unconfirmed);
      expect(homeMoveInPressNote({ state: 'refused', why: 'safety' }, { locale })).toBe(w.tap.refused.safety);
      const shown = homeMoveInPressNote(
        { state: 'read_only', name: 'Garden gate', reasons: gate.reasons },
        { locale },
      );
      expect(shown).toContain('Garden gate');
      expect(shown).toContain(w.status.reasons.safety);
      expect(homeMoveInPressNote({ state: 'done' }, { locale })).toBeNull();
    }
  });
});

describe('where each thing stands', () => {
  const first = MigrationStatus.parse(MOVE_IN_EXAMPLES.status.output);

  it('counts the whole house, says what blocks switching Home Assistant off and what to do about each', () => {
    const view = homeMoveInStatusView([first], 'owner', o);
    expect(view?.ready).toBe(false);
    expect(view?.keepsShare).toBe(78);
    expect(view?.blockers.map((b) => [b.blocker, b.count, b.action.action.kind])).toEqual([
      ['home_assistant_needed', 33, 'stops'],
      ['attention', 6, 'filter'],
      ['review_open', 4, 'review'],
      ['routines_in_home_assistant', 5, 'take_over'],
      ['routines_to_check', 2, 'check'],
    ]);
    expect(view?.blockers.every((b) => !b.text.includes('{'))).toBe(true);
    expect(view?.rows.map((r) => r.state)).toEqual([
      'attention',
      'read_only',
      'connected',
      'read_only',
      'native',
    ]);
    expect(view?.more).not.toBeNull();
    expect(view?.filters.find((f) => f.chosen)?.state).toBeNull();
  });

  it('says routines are routines, counts suggestions in the singular too, and that nothing is read again', () => {
    const w = homeMoveInWords('en').status;
    const view = homeMoveInStatusView([first], 'owner', o);
    expect(view?.routines).toContain(w.routines.home(3));
    expect(view?.routines).toContain(w.routines.ha(5));
    expect(view?.routines).toContain(w.routines.stay(34));
    expect(view?.routines.startsWith(w.routines.list.split('{')[0] ?? '')).toBe(true);
    expect(view?.review).toBe(`${w.review(4)} · ${w.suggestions(7)}`);
    const one = { ...first, totals: { ...first.totals, review: { guesses: 0, suggestions: 1 } } };
    expect(homeMoveInStatusView([one], 'owner', o)?.review).toBe(w.suggestions(1));
    expect(w.suggestions(1)).not.toBe(w.suggestions(2).replace('2', '1'));
    const none = { ...first, totals: { ...first.totals, review: { guesses: 0, suggestions: 0 } } };
    expect(homeMoveInStatusView([none], 'owner', o)?.review).toBe(w.nothingToReview);
    // When the Home box worked it out, and that it doesn't read Home Assistant for it.
    expect(view?.checked).toContain('09:30');
    expect(view?.evidence).toBe(w.evidence);
    const nl = homeMoveInStatusView([one], 'owner', { ...o, locale: 'nl' });
    expect(nl?.review).toBe(homeMoveInWords('nl').status.suggestions(1));
    expect(nl?.routines).toContain(homeMoveInWords('nl').status.routines.stay(34));
  });

  it('shows each row once across pages, with what it reads and the steps it offers', () => {
    const second = { ...first, rows: [first.rows[2] as MoveInRow], next: null };
    const view = homeMoveInStatusView([first, second], 'owner', o);
    expect(view?.rows).toHaveLength(5);
    expect(view?.more).toBeNull();
    const lamp = view?.rows.find((r) => r.name === 'Bedside lamp');
    expect(lamp?.actions.map((a) => a.action)).toEqual([
      { kind: 'replace', discovered: 'hue:001788fffe123456' },
    ]);
    expect(lamp?.controls.map((c) => [c.control, c.via, c.now])).toEqual([
      ['power', 'home_assistant', true],
      ['brightness', 'home_assistant', true],
    ]);
    expect(lamp?.reading?.value).toBe('40 %');
    expect(lamp?.withoutTone).toBe('stops');
    const fan = view?.rows.find((r) => r.name === 'Attic fan');
    expect(fan?.actions.map((a) => a.action.kind)).toEqual(['review']);
    expect(fan?.reading).toBeNull();
    // A member's or admin's page offers no switch of compatibility.
    expect(homeMoveInStatusView([first], 'admin', o)?.compatibility.ownerNote).not.toBeNull();
    expect(homeMoveInStops(first.rows).map((r) => r.name)).not.toContain('Kitchen ceiling');
  });

  it('lets only the owner switch compatibility, and never on once the move is done', () => {
    const c = MigrationStatus.parse(MOVE_IN_EXAMPLES.status.output).compatibility;
    expect(homeMoveInCompatibilityView(c, 'owner', o)).toMatchObject({
      on: true,
      mayTurnOff: true,
      why: null,
    });
    const off = { ...c, enabled: false };
    expect(homeMoveInCompatibilityView(off, 'owner', o).mayTurnOn).toBe(true);
    expect(homeMoveInCompatibilityView(off, 'admin', o).mayTurnOn).toBe(false);
    for (const why of ['paused', 'not_connected', 'refused', 'unreachable', 'not_brought_in'] as const) {
      expect(homeMoveInCompatibilityView({ ...off, available: false, why }, 'owner', o).mayTurnOn).toBe(
        false,
      );
    }
    const ended = { ...off, available: false, why: 'ended' as const };
    expect(homeMoveInCompatibilityView(ended, 'owner', o)).toMatchObject({
      mayTurnOn: false,
      whyCode: 'ended',
    });
  });

  it('says the owner is asked again once the connection, Bring in or control changes', () => {
    const c = MigrationStatus.parse(MOVE_IN_EXAMPLES.status.output).compatibility;
    const renew = homeMoveInWords('en').compatibility.renew;
    expect(homeMoveInCompatibilityView(c, 'owner', o)).toMatchObject({ renew, ask: { renew } });
    // Off now after a yes that no longer holds, or after the owner's own off: the same words say why.
    expect(homeMoveInCompatibilityView({ ...c, enabled: false }, 'admin', o).renew).toBe(renew);
    const never = { ...c, enabled: false, since: null, by: null };
    expect(homeMoveInCompatibilityView(never, 'owner', o)).toMatchObject({ renew: null, ask: { renew } });
  });

  it('says what a preview of both sources read', () => {
    const p = ImportPreview.parse(MOVE_IN_OLDER_CALLS['import.preview'].output);
    const view = homeMoveInSourcesView(p, o);
    expect(view?.lines).toHaveLength(2);
    expect(view?.lines[0]).toContain('9');
    expect(homeMoveInSourcesView({ readAt: p.readAt }, o)).toBeNull();
  });
});
