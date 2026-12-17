/**
 * Climate, water and charging in the apps (Home API 2.33): who is offered what by role, route and minor; gaps with the
 * repair the person makes or who makes it; controls only Home would take, never a running control while the rehearsal
 * is off; the owner's dry run, save gating, grants and payment requests; the typed setup forms checked by the
 * contract's own schemas; and the Dutch words keeping every placeholder. Fern Yard is an invented home.
 */
import {
  PaymentRequestRow,
  RequestId,
  WorkflowGrantRow,
  type WorkflowPreview,
  WorkflowsControlInput,
  WorkflowsSummary,
  workflowGrantNeeded,
} from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { HOME_WORKFLOWS_WORDS } from '../i18n/messages/homeWorkflows';
import {
  HOME_WORKFLOW_NO_NAMES,
  type HomeWorkflowsAccess,
  homeWorkflowDuration,
  homeWorkflowGapView,
  homeWorkflowHeld,
  homeWorkflowHeldOpens,
  homeWorkflowIdLabel,
  homeWorkflowItemLabel,
  homeWorkflowItemsOf,
  homeWorkflowMay,
  homeWorkflowMoney,
  homeWorkflowNamesOf,
  homeWorkflowPartRows,
  homeWorkflowSummaryView,
  homeWorkflowsAccess,
  homeWorkflowsSpoken,
  homeWorkflowsWords,
  type WorkflowsOutput,
} from './workflows';
import {
  type HomeWorkflowControlOffer,
  homeWorkflowControlInput,
  homeWorkflowControlView,
  homeWorkflowFamilyControls,
  homeWorkflowGrantChoice,
  homeWorkflowGrantPeople,
  homeWorkflowGrantView,
  homeWorkflowHeldLine,
  homeWorkflowOfferWant,
  homeWorkflowPaymentView,
  homeWorkflowPreviewView,
  homeWorkflowRequest,
  homeWorkflowRowControls,
} from './workflowsControls';
import {
  homeWorkflowFields,
  homeWorkflowFormBuild,
  homeWorkflowFormGet,
  homeWorkflowFormMinor,
  homeWorkflowFormOf,
  homeWorkflowFormSet,
  homeWorkflowFormStart,
  homeWorkflowItemEditable,
  homeWorkflowNumber,
  homeWorkflowPathPlace,
  homeWorkflowSections,
} from './workflowsSetup';

const EN = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const NL = { locale: 'nl', timeZone: 'Europe/Amsterdam' };
const V33 = { major: 2, minor: 33 };
const V32 = { major: 2, minor: 32 };
const NOW = Date.parse('2027-03-10T09:00:00Z');
const OWNER = 'hp_fernyardownerabc';
const ROBIN = 'hp_fernyardmemberxy';
const DIGEST = 'ab'.repeat(16);
const CONFIRM = 'cd'.repeat(32);

const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
/** The asker's own grant, as a summary lists it: from a day ago until `days` from now. */
const mine = (ops: readonly string[], days = 7) =>
  ({ ops, from: at(-24 * 60), until: at(days * 24 * 60) }) as never;

function access(
  kind: 'climate' | 'water' | 'charging',
  role: 'owner' | 'admin' | 'member',
  route: 'home_network' | 'own_link' | 'whombat',
  connected = true,
): HomeWorkflowsAccess {
  return homeWorkflowsAccess(V33, kind, { role, route, connected });
}

const SUMMARY = WorkflowsSummary.parse({
  part: 'summary',
  kind: 'water',
  revision: 12,
  checked: at(0),
  setup: 'on',
  digest: DIGEST,
  live: { effects: 'simulated', outstanding: ['independent_safety_review', 'physical_validation'] },
  step: { at: at(-1), outcome: 'ran' },
  feeds: [{ feed: 'weather', needed: true, granted: false, sources: 0, freshness: 'not_granted', at: null }],
  counts: { gaps: 4, staleInputs: 1, activeInterlocks: 0, holds: 0, faults: 1, queued: 1, running: 0 },
  gaps: [
    { gap: 'input_not_granted', item: null, path: null, repair: 'grant_input', by: 'operator' },
    {
      gap: 'fault_latched',
      item: { item: 'zone', id: 'veg-patch' },
      path: null,
      repair: 'clear_fault',
      by: 'admin',
    },
    { gap: 'live_blocked', item: null, path: null, repair: 'code_release', by: 'nobody' },
  ],
});

describe('who sees what', () => {
  it('shows nothing below 2.33 and while the minor is unknown', () => {
    expect(homeWorkflowsSpoken(V32)).toBe(false);
    expect(homeWorkflowsSpoken(V33)).toBe(true);
    expect(
      homeWorkflowsAccess(V32, 'water', { role: 'owner', route: 'home_network', connected: true }),
    ).toEqual({
      view: 'older',
    });
    expect(
      homeWorkflowsAccess(null, 'water', { role: 'owner', route: 'home_network', connected: true }).view,
    ).toBe('older');
  });

  it('gives the owner setup, grants and payments only on a local route', () => {
    const home = access('charging', 'owner', 'home_network');
    const away = access('charging', 'owner', 'whombat');
    expect(home.view === 'shown' && [home.setup, home.grants, home.payments]).toEqual([true, true, true]);
    expect(away.view === 'shown' && [away.setup, away.grants, away.payments]).toEqual([false, false, false]);
  });

  it('offers a member only stopping all watering by role, and grantable controls only locally', () => {
    const relay = access('water', 'member', 'whombat');
    const home = access('water', 'member', 'home_network');
    expect(relay.view === 'shown' && relay.controls).toEqual(['water.stop_all']);
    expect(homeWorkflowMay(relay, 'water.stop_all', false)).toBe('role');
    expect(homeWorkflowMay(relay, 'water.run', true)).toBeNull();
    expect(homeWorkflowMay(home, 'water.run', true)).toBe('grant');
    expect(homeWorkflowMay(home, 'water.switch_off', false)).toBeNull();
  });

  it('offers nothing while the session is away, and counts an unknown role as a member', () => {
    const off = access('water', 'owner', 'home_network', false);
    expect(off.view === 'shown' && off.controls).toEqual([]);
    expect(homeWorkflowMay(off, 'water.stop_all', false)).toBeNull();
    const unknown = homeWorkflowsAccess(V33, 'water', { role: null, route: 'home_network', connected: true });
    expect(unknown.view === 'shown' && unknown.role).toBe('member');
  });
});

describe('the summary and its gaps', () => {
  it('always says it rehearses, and counts what needs a person without real equipment’s own gap', () => {
    const view = homeWorkflowSummaryView(
      SUMMARY,
      access('water', 'owner', 'home_network'),
      HOME_WORKFLOW_NO_NAMES,
      NOW,
      EN,
    );
    expect(view.live).toContain('safety review');
    expect(view.needs).toBe(3);
    expect(view.gapsMore).toBe(1);
    expect(view.feeds[0]?.tone).toBe('warn');
  });

  it('gives a member who makes no repair the person who does, and no button', () => {
    const member = access('water', 'member', 'home_network');
    const [operator, fault, live] = SUMMARY.gaps.map((g) =>
      homeWorkflowGapView(g, 'water', member, HOME_WORKFLOW_NO_NAMES, EN),
    );
    expect(operator?.mine).toBe(false);
    expect(operator?.action).toBeNull();
    expect(fault?.by).not.toBe('');
    expect(fault?.title).toContain('Veg patch');
    expect(live?.action).toBeNull();
    expect(live?.tone).toBe('calm');
  });

  it('gives an admin their repair, and the owner a setup repair only where they can make it', () => {
    const admin = homeWorkflowGapView(
      SUMMARY.gaps[1] as never,
      'water',
      access('water', 'admin', 'whombat'),
      HOME_WORKFLOW_NO_NAMES,
      EN,
    );
    expect(admin.action).toMatchObject({ kind: 'part', part: 'faults' });
    const notSetUp = { gap: 'not_set_up', item: null, path: null, repair: 'set_up', by: 'owner' } as const;
    const home = homeWorkflowGapView(
      notSetUp,
      'water',
      access('water', 'owner', 'home_network'),
      HOME_WORKFLOW_NO_NAMES,
      EN,
    );
    const relay = homeWorkflowGapView(
      notSetUp,
      'water',
      access('water', 'owner', 'whombat'),
      HOME_WORKFLOW_NO_NAMES,
      EN,
    );
    expect(home.action?.kind).toBe('setup');
    expect(relay.action).toBeNull();
    expect(relay.away).not.toBeNull();
  });
});

describe('controls', () => {
  const owner = access('water', 'owner', 'home_network');

  it('offers running controls only while the rehearsal is on, and stopping always', () => {
    const offRun = homeWorkflowControlView(
      { action: 'water.run', zone: 'veg-patch' },
      owner,
      'off',
      HOME_WORKFLOW_NO_NAMES,
      EN,
    );
    const offStop = homeWorkflowControlView(
      { action: 'water.stop_all' },
      owner,
      'off',
      HOME_WORKFLOW_NO_NAMES,
      EN,
    );
    const none = homeWorkflowControlView(
      { action: 'water.stop_all' },
      owner,
      'none',
      HOME_WORKFLOW_NO_NAMES,
      EN,
    );
    const onRun = homeWorkflowControlView(
      { action: 'water.run', zone: 'veg-patch' },
      owner,
      'on',
      HOME_WORKFLOW_NO_NAMES,
      EN,
    );
    expect(offRun).toBeNull();
    expect(offStop?.stop).toBe(true);
    expect(none).toBeNull();
    expect(onRun?.lengths.length).toBeGreaterThan(0);
    expect(onRun?.spoken).toContain('Veg patch');
  });

  it('builds only inputs the contract takes, with a fresh request id each time', () => {
    const request = homeWorkflowRequest();
    expect(RequestId.safeParse(request).success).toBe(true);
    expect(homeWorkflowRequest()).not.toBe(request);
    const run = homeWorkflowControlInput(
      { action: 'water.run', zone: 'veg-patch' },
      { length: 600 },
      12,
      request,
    );
    expect(WorkflowsControlInput.safeParse(run).success).toBe(true);
    expect(run).toMatchObject({ revision: 12, request, seconds: 600 });
    expect(
      homeWorkflowControlInput({ action: 'water.run', zone: 'veg-patch' }, { length: 99_999 }, 12, request),
    ).toBeNull();
    expect(homeWorkflowControlInput({ action: 'water.run', zone: 'veg-patch' }, {}, 12, request)).toBeNull();
    const stop = homeWorkflowControlInput({ action: 'water.stop_all' }, {}, 12, request);
    expect(stop).toEqual({ action: 'water.stop_all', request });
  });

  it('offers a member’s granted controls per row and never clearing a fault', () => {
    const member = access('water', 'member', 'home_network');
    const fault = {
      part: 'faults',
      kind: 'water',
      revision: 12,
      checked: at(0),
      faults: [],
      next: null,
    } as const;
    const items = homeWorkflowItemsOf([SUMMARY, fault as unknown as WorkflowsOutput]);
    const held = homeWorkflowHeld(
      { kind: 'water', controlItems: [{ id: 'veg-patch', name: 'Veg patch', mine: mine(['run', 'hold']) }] },
      NOW,
    );
    const { family, zones } = homeWorkflowFamilyControls(member, 'on', items, HOME_WORKFLOW_NO_NAMES, EN, {
      held,
    });
    expect(family.map((c) => c.offer.action)).toEqual(['water.stop_all']);
    expect(zones[0]?.controls.map((c) => [c.offer.action, c.by])).toEqual([
      ['water.run', 'grant'],
      ['water.hold', 'grant'],
    ]);
    const row = {
      key: 'f',
      glyph: 'alert',
      tone: 'alert',
      title: '',
      detail: '',
      tags: [],
      item: null,
    } as const;
    expect(
      homeWorkflowRowControls(
        row,
        'faults',
        { fault: 'veg-patch-flow', latched: true },
        member,
        'on',
        HOME_WORKFLOW_NO_NAMES,
        EN,
      ),
    ).toEqual([]);
  });

  it('labels each of the owner’s family holds by what it holds, so no two buttons read alike', () => {
    const owner = access('water', 'owner', 'home_network');
    const items = new Map([
      ['supply:tank', { item: 'supply', id: 'tank' } as const],
      ['zone:veg-patch', { item: 'zone', id: 'veg-patch' } as const],
    ]);
    const { family } = homeWorkflowFamilyControls(owner, 'on', items, HOME_WORKFLOW_NO_NAMES, EN);
    const holds = family.filter((c) => c.offer.action === 'water.hold');
    expect(holds).toHaveLength(2);
    expect(new Set(family.map((c) => c.label)).size).toBe(family.length);
    for (const hold of holds) expect(hold.label).toBe(hold.spoken);
    expect(holds.some((h) => h.label.includes('Tank'))).toBe(true);
  });
});

describe('a member’s own grants', () => {
  const member = access('water', 'member', 'home_network');
  const relayed = access('water', 'member', 'whombat');
  // Fern Yard's three zones as the summary lists them: Robin may run and hold the beds; the lawn and herbs are idle.
  const water = (beds: unknown = mine(['run', 'hold'])) =>
    homeWorkflowHeld(
      {
        kind: 'water',
        controlItems: [
          { id: 'beds', name: 'Beds by the shed', mine: beds as never },
          { id: 'lawn', name: 'Lawn by the long hedge', mine: null },
          { id: 'herbs', name: 'Herbs', mine: null },
        ],
      },
      NOW,
    );
  const zonesOf = (
    a: HomeWorkflowsAccess,
    held: ReturnType<typeof homeWorkflowHeld>,
    state = 'on' as const,
  ) =>
    homeWorkflowFamilyControls(a, state, new Map(), homeWorkflowNamesOf({ held }), EN, { held }).zones.map(
      (z) => [z.label, z.controls.map((c) => [c.offer.action, c.by])],
    );

  it('offers nothing per item when the Home box doesn’t list its items, and stopping all watering still', () => {
    expect(homeWorkflowHeld({ kind: 'water' }, NOW)).toBeNull();
    expect(homeWorkflowHeld(null, NOW)).toBeNull();
    const items = new Map([['zone:beds', { item: 'zone', id: 'beds' } as const]]);
    const { family, zones } = homeWorkflowFamilyControls(member, 'on', items, HOME_WORKFLOW_NO_NAMES, EN);
    expect(family.map((c) => c.offer.action)).toEqual(['water.stop_all']);
    expect(zones).toEqual([]);
    expect(
      homeWorkflowControlView(
        { action: 'water.run', zone: 'beds' },
        member,
        'on',
        HOME_WORKFLOW_NO_NAMES,
        EN,
      ),
    ).toBeNull();
  });

  it('lists every configured zone, idle or not, by its saved name, with only the member’s own controls', () => {
    expect(zonesOf(member, water())).toEqual([
      [
        'Beds by the shed',
        [
          ['water.run', 'grant'],
          ['water.hold', 'grant'],
        ],
      ],
      ['Herbs', []],
      ['Lawn by the long hedge', []],
    ]);
    const beds = homeWorkflowFamilyControls(member, 'on', new Map(), HOME_WORKFLOW_NO_NAMES, EN, {
      held: water(),
    }).zones[0];
    expect(beds?.detail).toContain(HOME_WORKFLOWS_WORDS.en['homeWorkflows.grants.ops.run']);
    expect(beds?.detail).toContain('17 March');
  });

  it('offers nothing once the grant ended or before it starts, though the zone still shows', () => {
    const ended = { ops: ['run', 'hold'], from: at(-48 * 60), until: at(-1) };
    const later = { ops: ['run', 'hold'], from: at(1), until: at(60) };
    for (const beds of [ended, later, null]) {
      const held = water(beds);
      expect(zonesOf(member, held)[0]).toEqual(['Beds by the shed', []]);
      expect(homeWorkflowHeldLine(held, { item: 'zone', id: 'beds' }, EN)).toBeNull();
    }
    // A grant that ends between two reads opens nothing after its end, by the app's own clock.
    const soon = homeWorkflowHeld(
      { kind: 'water', controlItems: [{ id: 'beds', name: 'Beds', mine: mine(['run']) }] },
      NOW + 8 * 86_400_000,
    );
    expect(homeWorkflowHeldOpens(soon, 'water', { item: { item: 'zone', id: 'beds' }, ops: ['run'] })).toBe(
      false,
    );
  });

  it('offers only the operations given: a hold without a run, and never a supply or the whole system', () => {
    expect(zonesOf(member, water(mine(['hold'])))[0]).toEqual([
      'Beds by the shed',
      [['water.hold', 'grant']],
    ]);
    const { family } = homeWorkflowFamilyControls(
      member,
      'on',
      new Map([['supply:tank', { item: 'supply', id: 'tank' } as const]]),
      HOME_WORKFLOW_NO_NAMES,
      EN,
      { held: water() },
    );
    expect(family.map((c) => c.offer.action)).toEqual(['water.stop_all']);
  });

  it('never opens what someone else holds, a zone that was replaced, or another family’s grant', () => {
    // Another member's grant on the beds is never in this member's list: it says nothing of it.
    expect(zonesOf(member, water(null))[0]).toEqual(['Beds by the shed', []]);
    // A setup change replaced the beds: the zone the rows still name is gone, and so is the grant.
    const changed = homeWorkflowHeld(
      { kind: 'water', controlItems: [{ id: 'lawn', name: 'Lawn by the long hedge', mine: null }] },
      NOW,
    );
    expect(
      homeWorkflowControlView(
        { action: 'water.run', zone: 'beds' },
        member,
        'on',
        HOME_WORKFLOW_NO_NAMES,
        EN,
        changed,
      ),
    ).toBeNull();
    const climate = homeWorkflowHeld(
      { kind: 'climate', controlItems: [{ id: 'beds', name: null, mine: mine(['override']) }] },
      NOW,
    );
    expect(zonesOf(member, climate)).toEqual([]);
    expect(
      homeWorkflowControlView(
        { action: 'water.run', zone: 'beds' },
        member,
        'on',
        HOME_WORKFLOW_NO_NAMES,
        EN,
        climate,
      ),
    ).toBeNull();
  });

  it('opens a member’s grant only on a local route, and only while the rehearsal runs', () => {
    expect(zonesOf(relayed, water())[0]).toEqual(['Beds by the shed', []]);
    const { family } = homeWorkflowFamilyControls(relayed, 'on', new Map(), HOME_WORKFLOW_NO_NAMES, EN, {
      held: water(),
    });
    expect(family.map((c) => [c.offer.action, c.by])).toEqual([['water.stop_all', 'role']]);
    expect(zonesOf(member, water(), 'off' as never)[0]).toEqual(['Beds by the shed', []]);
  });

  it('says what each zone does once the runs and the queue were read', () => {
    const pages = [
      { part: 'runs', kind: 'water', revision: 12, checked: at(0), runs: [{ zone: 'lawn' }], next: null },
      { part: 'queue', kind: 'water', revision: 12, checked: at(0), queue: [{ zone: 'beds' }], next: null },
    ] as unknown as WorkflowsOutput[];
    for (const [o, lang] of [
      [EN, 'en'],
      [NL, 'nl'],
    ] as const) {
      const words = HOME_WORKFLOWS_WORDS[lang];
      const zones = homeWorkflowFamilyControls(member, 'on', new Map(), HOME_WORKFLOW_NO_NAMES, o, {
        held: water(),
        pages,
      }).zones;
      const detail = (id: string) => zones.find((z) => z.ref.id === id)?.detail ?? '';
      expect(detail('lawn')).toBe(words['homeWorkflows.control.zoneState.running']);
      expect(detail('herbs')).toBe(words['homeWorkflows.control.zoneState.idle']);
      expect(detail('beds')).toContain(words['homeWorkflows.control.zoneState.queued']);
      expect(detail('beds')).not.toMatch(/[{}]/);
    }
    // Without both parts read, nothing is claimed about what a zone does.
    const none = homeWorkflowFamilyControls(member, 'on', new Map(), HOME_WORKFLOW_NO_NAMES, EN, {
      held: water(),
      pages: pages.slice(0, 1),
    }).zones;
    expect(none.find((z) => z.ref.id === 'herbs')?.detail).toBe('');
  });

  it('offers a charger’s pause or charge now as given, ending either with either, and never handing it back', () => {
    const charging = access('charging', 'member', 'own_link');
    const held = homeWorkflowHeld(
      {
        kind: 'charging',
        controlItems: [
          { id: 'drive', name: null, mine: mine(['pause']) },
          { id: 'garage', name: null, mine: null },
        ],
      },
      NOW,
    );
    const row = {
      key: 'c',
      glyph: 'plug',
      tone: 'calm',
      title: '',
      detail: '',
      tags: [],
      item: null,
    } as const;
    const charger = (id: string, over: Record<string, unknown> = {}) =>
      homeWorkflowRowControls(
        row,
        'chargers',
        { charger: id, phase: 'idle', override: null, ...over },
        charging,
        'on',
        HOME_WORKFLOW_NO_NAMES,
        EN,
        held,
      ).map((c) => c.offer);
    expect(charger('drive')).toEqual([{ action: 'charging.override', charger: 'drive', op: 'pause' }]);
    expect(charger('drive', { override: { kind: 'charge_now', until: at(30) } })).toEqual([
      { action: 'charging.override', charger: 'drive', op: 'pause' },
      { action: 'charging.override', charger: 'drive', op: 'end' },
    ]);
    expect(charger('drive', { phase: 'yielded' })).toEqual([]);
    expect(charger('garage', { override: { kind: 'pause', until: at(30) } })).toEqual([]);
    // An admin hands it back by role, as before.
    const admin = homeWorkflowRowControls(
      row,
      'chargers',
      { charger: 'drive', phase: 'yielded', override: null },
      access('charging', 'admin', 'own_link'),
      'on',
      HOME_WORKFLOW_NO_NAMES,
      EN,
      held,
    );
    expect(admin.map((c) => [c.offer.action, c.by])).toEqual([['charging.resume', 'role']]);
  });

  it('offers a climate override only on the equipment given', () => {
    const climate = access('climate', 'member', 'home_network');
    const held = homeWorkflowHeld(
      {
        kind: 'climate',
        controlItems: [
          { id: 'bedroom-valve', name: null, mine: mine(['override']) },
          { id: 'living_valve', name: null, mine: null },
        ],
      },
      NOW,
    );
    const row = {
      key: 'e',
      glyph: 'valve',
      tone: 'calm',
      title: '',
      detail: '',
      tags: [],
      item: null,
    } as const;
    const equipment = (id: string, by: string | null = null) =>
      homeWorkflowRowControls(
        row,
        'equipment',
        { equipment: id, override: by ? { by, until: at(60) } : null },
        climate,
        'on',
        HOME_WORKFLOW_NO_NAMES,
        EN,
        held,
      ).map((c) => [c.offer.action, c.by]);
    expect(equipment('bedroom-valve', 'person')).toEqual([
      ['climate.override', 'grant'],
      ['climate.override', 'grant'],
    ]);
    expect(equipment('living_valve')).toEqual([]);
    expect(homeWorkflowHeldLine(held, { item: 'equipment', id: 'bedroom-valve' }, NL)).toContain(
      HOME_WORKFLOWS_WORDS.nl['homeWorkflows.grants.ops.override'],
    );
  });

  it('leaves the owner’s and an admin’s controls by role, every configured zone with them', () => {
    const owner = access('water', 'owner', 'home_network');
    const listed = water(null);
    const withList = zonesOf(owner, listed);
    expect(withList.map(([label]) => label)).toEqual(['Beds by the shed', 'Herbs', 'Lawn by the long hedge']);
    for (const [, controls] of withList)
      expect(controls).toEqual([
        ['water.run', 'role'],
        ['water.hold', 'role'],
      ]);
    // Without the list, the owner keeps the zones the rows name, as before.
    const items = new Map([['zone:veg-patch', { item: 'zone', id: 'veg-patch' } as const]]);
    const before = homeWorkflowFamilyControls(owner, 'on', items, HOME_WORKFLOW_NO_NAMES, EN).zones;
    expect(before.map((z) => [z.label, z.controls.map((c) => c.by)])).toEqual([
      ['Veg patch', ['role', 'role']],
    ]);
    const admin = access('water', 'admin', 'whombat');
    expect(zonesOf(admin, listed)[0]).toEqual(['Beds by the shed', []]);
  });

  it('names the zones by their saved names for everyone, the owner’s open draft over them', () => {
    const held = water(null);
    const names = homeWorkflowNamesOf({ held });
    expect(homeWorkflowItemLabel({ item: 'zone', id: 'lawn' }, 'water', names, EN)).toBe(
      'Lawn by the long hedge',
    );
    const draft = homeWorkflowNamesOf({
      held,
      setup: [{ section: 'zone', item: { id: 'lawn', name: 'Front lawn' } } as never],
    });
    expect(homeWorkflowItemLabel({ item: 'zone', id: 'lawn' }, 'water', draft, EN)).toBe('Front lawn');
  });

  it('asks a grant exactly what Home asks it for each control', () => {
    const offers: HomeWorkflowControlOffer[] = [
      { action: 'climate.override', equipment: 'bedroom-valve', end: false },
      { action: 'climate.override', equipment: 'bedroom-valve', end: true },
      { action: 'water.run', zone: 'beds' },
      { action: 'water.hold', scope: { kind: 'zone', id: 'beds' } },
      { action: 'water.hold', scope: { kind: 'supply', id: 'tank' } },
      { action: 'water.hold', scope: { kind: 'system' } },
      { action: 'water.release', scope: { kind: 'zone', id: 'beds' } },
      { action: 'water.stop_all' },
      { action: 'water.clear_fault', fault: 'feedback_lost.zone:beds' },
      { action: 'charging.override', charger: 'drive', op: 'pause' },
      { action: 'charging.override', charger: 'drive', op: 'charge_now' },
      { action: 'charging.override', charger: 'drive', op: 'end' },
      { action: 'charging.resume', charger: 'drive' },
      { action: 'climate.switch_off' },
      { action: 'water.switch_off' },
      { action: 'charging.switch_off' },
    ];
    for (const offer of offers) {
      const length = offer.action === 'water.run' ? 600 : 60;
      const input = homeWorkflowControlInput(offer, { length }, 12, homeWorkflowRequest());
      if (!input) throw new Error(`no input for ${offer.action}`);
      const want = homeWorkflowOfferWant(offer);
      const needed = workflowGrantNeeded(input);
      expect(want ? { item: want.item.id, ops: want.ops } : null, offer.action).toEqual(
        needed ? { item: needed.item, ops: needed.ops } : null,
      );
    }
  });
});

describe('rows of each part', () => {
  it('names items by the owner’s names, else by their own id made readable, never by a value id', () => {
    const names = homeWorkflowNamesOf({
      setup: [{ section: 'zone', item: { id: 'veg-patch', name: 'Vegetable beds' } } as never],
      people: { people: [{ person: OWNER, name: 'Sam' }] },
    });
    expect(homeWorkflowItemLabel({ item: 'zone', id: 'veg-patch' }, 'water', names, EN)).toBe(
      'Vegetable beds',
    );
    expect(homeWorkflowIdLabel('front_lawn')).toBe('Front lawn');
    const page = WorkflowsSummary.safeParse(SUMMARY).success;
    expect(page).toBe(true);
    const inputs = {
      part: 'inputs',
      kind: 'water',
      revision: 12,
      checked: at(0),
      inputs: [
        {
          valueId: 'v_soil_7',
          feed: null,
          role: 'feedback',
          usedBy: [{ item: 'zone', id: 'veg-patch' }],
          freshness: 'fresh',
          at: at(-2),
          reading: { kind: 'open', open: false },
        },
      ],
      next: null,
    } as unknown as WorkflowsOutput;
    const [row] = homeWorkflowPartRows(inputs, names, NOW, EN);
    expect(row?.detail).toContain('Vegetable beds');
    expect(`${row?.title} ${row?.detail}`).not.toContain('v_soil_7');
  });

  it('marks every rehearsal record simulated', () => {
    const records = {
      part: 'rehearsal',
      kind: 'climate',
      revision: 3,
      checked: at(0),
      records: [
        {
          at: at(-1),
          item: { item: 'equipment', id: 'hall-valve' },
          valueId: 'v_hall_1',
          command: { op: 'level', percent: 40 },
          reason: 'heat_demand',
          protective: false,
          outcome: 'recorded',
          refusal: null,
          simulated: true,
        },
      ],
      next: null,
    } as unknown as WorkflowsOutput;
    const [row] = homeWorkflowPartRows(records, HOME_WORKFLOW_NO_NAMES, NOW, NL);
    expect(row?.tags.map((t) => t.text)).toContain(
      HOME_WORKFLOWS_WORDS.nl['homeWorkflows.rehearsal.simulated'],
    );
  });
});

describe('the owner’s dry run', () => {
  const preview = (over: Partial<WorkflowPreview>): WorkflowPreview => ({
    status: 'preview',
    kind: 'climate',
    revision: 3,
    draft: 5,
    digest: DIGEST,
    issues: [],
    issuesMore: 0,
    changes: [{ section: 'zone', added: 1, changed: 0, removed: 0 }],
    writes: [],
    writesMore: 0,
    dryRun: [],
    dryRunMore: 0,
    live: { effects: 'simulated', outstanding: ['physical_validation'] },
    confirm: CONFIRM,
    expires: at(5),
    ...over,
  });

  it('lets a save be asked only while the token holds and nothing blocks', () => {
    const items = { zone: [{ section: 'zone', item: { id: 'study' } } as never] };
    expect(homeWorkflowPreviewView(preview({}), items, HOME_WORKFLOW_NO_NAMES, NOW, EN).canSave).toBe(true);
    expect(
      homeWorkflowPreviewView(preview({}), items, HOME_WORKFLOW_NO_NAMES, NOW + 6 * 60_000, EN).canSave,
    ).toBe(false);
    const blocked = preview({
      issues: [{ path: 'zones[0].heating.frostC', code: 'out_of_range', blocking: true }],
      confirm: null,
      expires: null,
    } as never);
    const view = homeWorkflowPreviewView(blocked, items, HOME_WORKFLOW_NO_NAMES, NOW, EN);
    expect(view.canSave).toBe(false);
    expect(view.issues[0]?.where).toContain('Study');
  });

  it('finds a path’s section and item', () => {
    expect(homeWorkflowPathPlace('climate', 'zones[1].heating.frostC')).toEqual({
      section: 'zone',
      index: 1,
      rest: 'heating.frostC',
    });
    expect(homeWorkflowPathPlace('climate', 'nowhere[2]')).toBeNull();
  });
});

describe('grants and payment requests', () => {
  const grant = WorkflowGrantRow.parse({
    grant: 'wg_lawnrunforsamxyz',
    person: ROBIN,
    name: 'Robin',
    role: 'member',
    roleNow: 'member',
    kind: 'water',
    item: 'veg-patch',
    ops: ['run'],
    from: at(-60),
    until: at(7 * 24 * 60),
  });

  it('says a grant pauses when the person’s role changed', () => {
    expect(homeWorkflowGrantView(grant, HOME_WORKFLOW_NO_NAMES, NOW, EN).state).toBe('open');
    const changed = { ...grant, roleNow: 'admin' as const };
    expect(homeWorkflowGrantView(changed, HOME_WORKFLOW_NO_NAMES, NOW, EN).state).toBe('role_changed');
  });

  it('gives only to members, only the family’s operations, and asks for every choice', () => {
    const people = [
      { person: OWNER, role: 'owner' as const },
      { person: ROBIN, role: 'member' as const },
    ];
    const items = [{ item: 'zone' as const, id: 'veg-patch' }];
    expect(
      homeWorkflowGrantChoice(
        'water',
        { person: OWNER, item: 'zone:veg-patch', ops: ['run'], days: 7 },
        items,
        people,
      ),
    ).toEqual({ ok: false, missing: ['person'] });
    const pick = homeWorkflowGrantChoice(
      'water',
      { person: ROBIN, item: 'zone:veg-patch', ops: ['run', 'override'], days: 7 },
      items,
      people,
    );
    expect(pick).toEqual({
      ok: true,
      input: { action: 'set', person: ROBIN, kind: 'water', item: 'veg-patch', ops: ['run'], days: 7 },
    });
    expect(
      homeWorkflowGrantChoice('water', { person: ROBIN, item: null, ops: [], days: null }, items, people),
    ).toEqual({
      ok: false,
      missing: ['item', 'ops', 'days'],
    });
    expect(
      homeWorkflowGrantPeople(
        {
          people: [
            { person: OWNER, name: 'Sam', role: 'owner' },
            { person: ROBIN, name: 'Robin', role: 'member' },
          ],
        },
        EN,
      ).map((p) => p.label),
    ).toEqual(['Robin']);
  });

  it('never offers to settle a withheld request, and writes money in minor units', () => {
    const withheld = PaymentRequestRow.parse({
      request: 'pay-0123456789abcdef',
      charger: 'carport',
      session: 'carport-42-k3x9',
      status: 'withheld',
      energyKwh: null,
      pricePerKwhMinor: 31,
      currency: 'EUR',
      amountMinor: null,
      withheld: 'unmeasured',
      created: at(-120),
      closed: null,
      closedBy: null,
    });
    const view = homeWorkflowPaymentView(withheld, HOME_WORKFLOW_NO_NAMES, NOW, EN);
    expect([view.settle, view.cancel, view.amount]).toEqual([false, true, null]);
    const measured = PaymentRequestRow.parse({
      ...withheld,
      status: 'awaiting_review',
      energyKwh: 16.6,
      amountMinor: 515,
      withheld: null,
    });
    const open = homeWorkflowPaymentView(measured, HOME_WORKFLOW_NO_NAMES, NOW, NL);
    expect([open.settle, open.cancel]).toEqual([true, true]);
    expect(open.amount).toContain('5,15');
    expect(homeWorkflowMoney(515, 'EUR', EN)).toContain('5.15');
    expect(homeWorkflowMoney(500, 'JPY', EN)).toContain('500');
  });
});

describe('figures', () => {
  it('says lengths of time the way people do', () => {
    expect(homeWorkflowDuration(45, EN)).toContain('45');
    expect(homeWorkflowDuration(90 * 60, EN)).toMatch(/1.*30/);
    expect(homeWorkflowDuration(7 * 86_400, NL)).toContain('7');
  });

  it('takes a comma as the decimal sign', () => {
    expect(homeWorkflowNumber('0,5')).toBe(0.5);
    expect(homeWorkflowNumber('1e3')).toBeNull();
    expect(homeWorkflowNumber('')).toBeNull();
  });
});

describe('setup forms', () => {
  it('has fields for every section of every family', () => {
    for (const kind of ['climate', 'water', 'charging'] as const)
      for (const section of homeWorkflowSections(kind))
        expect(homeWorkflowFields(kind, section).length).toBeGreaterThan(0);
  });

  it('never lets a charger’s effects or water’s mode be anything but simulated', () => {
    const charger = homeWorkflowFields('charging', 'charger').find((f) => f.key === 'effects');
    expect(charger).toMatchObject({ kind: 'fixed', value: 'simulated' });
    expect(homeWorkflowFields('water', 'settings').some((f) => f.key === 'mode')).toBe(false);
  });

  it('asks for what is missing before anything is sent', () => {
    const empty = homeWorkflowFormStart('water', 'zone');
    const built = homeWorkflowFormBuild('water', 'zone', empty);
    expect(built.ok).toBe(false);
    if (!built.ok)
      expect(built.problems.some((p) => p.code === 'required' || p.code === 'pattern')).toBe(true);
  });

  it('gives back the item it was made from', () => {
    const start = homeWorkflowFormStart('climate', 'exercise', { timeZone: 'Europe/Amsterdam' });
    const built = homeWorkflowFormBuild('climate', 'exercise', start);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const form = homeWorkflowFormOf('climate', 'exercise', built.put.item);
    if (!form) throw new Error('no form');
    expect(homeWorkflowFormBuild('climate', 'exercise', form)).toEqual(built);
    const later = homeWorkflowFormSet(start, ['durationS'], '9999999');
    expect(homeWorkflowFormGet(later, ['durationS'])).toBe('9999999');
    const wrong = homeWorkflowFormBuild('climate', 'exercise', later);
    expect(wrong.ok).toBe(false);
  });
});

describe('what a water zone’s feedback measures', () => {
  const FLOW = 42;
  const zone = {
    id: 'beds',
    name: 'Beds',
    supplyId: 'well',
    output: { deviceId: 'beds-valve', valueId: 'beds-valve.on', operation: 'switch' },
    feedback: { valueId: 'beds-flow.on', reading: 'on', maxAgeS: 60 },
    maxRunS: 1200,
    maxDailyS: 2400,
    manualHoldS: 3600,
  } as const;
  const flowZone = { ...zone, feedback: { ...zone.feedback, measures: 'flow' } } as const;
  const feedbackKeys = (minor?: number) => {
    const group = homeWorkflowFields('water', 'zone', minor === undefined ? {} : { minor }).find(
      (f) => f.key === 'feedback',
    );
    return group?.kind === 'group' ? group.fields.map((f) => f.key) : [];
  };

  it('is a choice with words of its own from 2.42, and no field below it', () => {
    expect(feedbackKeys(FLOW)).toEqual(['measures', 'valueId', 'reading', 'maxAgeS']);
    expect(feedbackKeys()).toEqual(feedbackKeys(FLOW));
    expect(feedbackKeys(FLOW - 1)).toEqual(['valueId', 'reading', 'maxAgeS']);
    const group = homeWorkflowFields('water', 'zone', { minor: FLOW }).find((f) => f.key === 'feedback');
    const measures = group?.kind === 'group' ? group.fields[0] : null;
    expect(measures).toMatchObject({
      kind: 'choice',
      options: ['position', 'flow'],
      set: 'zoneMeasures',
      absent: 'position',
      explain: true,
    });
    const w = homeWorkflowsWords('nl');
    for (const option of ['position', 'flow'] as const) {
      expect(w.choice.zoneMeasures[option]).toBeTruthy();
      expect(w.choiceHint.zoneMeasures[option]).toBeTruthy();
    }
    expect(homeWorkflowFormMinor({ major: 2, minor: FLOW })).toBe(FLOW);
    expect(homeWorkflowFormMinor({ major: 3, minor: 60 })).toBe(0);
    expect(homeWorkflowFormMinor(null)).toBe(0);
  });

  it('puts a flow switch in the item and reads it back, and a position as before, without the word', () => {
    const o = { minor: FLOW };
    const position = homeWorkflowFormOf('water', 'zone', zone, o);
    expect(homeWorkflowFormGet(position ?? {}, ['feedback', 'measures'])).toBe('position');
    const same = homeWorkflowFormBuild('water', 'zone', position ?? {}, o);
    expect(same).toEqual({ ok: true, put: { section: 'zone', item: zone } });
    if (same.ok) expect(JSON.stringify(same.put.item)).not.toContain('measures');
    const flow = homeWorkflowFormSet(position ?? {}, ['feedback', 'measures'], 'flow');
    const built = homeWorkflowFormBuild('water', 'zone', flow, o);
    expect(built).toEqual({ ok: true, put: { section: 'zone', item: flowZone } });
    expect(
      homeWorkflowFormBuild('water', 'zone', homeWorkflowFormOf('water', 'zone', flowZone, o) ?? {}, o),
    ).toEqual(built);
    // A new zone starts as a valve's position, the Home box's own default, once its feedback is turned on.
    const start = homeWorkflowFormStart('water', 'zone', o);
    expect(start.feedback).toBeNull();
    // An option the contract doesn't have is asked again, never sent.
    const odd = homeWorkflowFormSet(position ?? {}, ['feedback', 'measures'], 'pressure');
    expect(homeWorkflowFormBuild('water', 'zone', odd, o)).toEqual({
      ok: false,
      problems: [{ path: 'feedback.measures', code: 'required' }],
    });
  });

  it('never puts a zone measured by flow in a form below 2.42, so it can’t go back as a position switch', () => {
    const older = { minor: FLOW - 1 };
    expect(homeWorkflowItemEditable('water', 'zone', flowZone, older)).toBe(false);
    expect(homeWorkflowFormOf('water', 'zone', flowZone, older)).toBeNull();
    expect(homeWorkflowItemEditable('water', 'zone', zone, older)).toBe(true);
    expect(homeWorkflowItemEditable('water', 'zone', flowZone, { minor: FLOW })).toBe(true);
    expect(homeWorkflowItemEditable('water', 'supply', flowZone, older)).toBe(true);
    // Below 2.42 a form makes a position switch only, as the older Home box takes it.
    const form = homeWorkflowFormOf('water', 'zone', zone, older);
    expect(homeWorkflowFormBuild('water', 'zone', form ?? {}, older)).toEqual({
      ok: true,
      put: { section: 'zone', item: zone },
    });
  });
});

describe('Dutch', () => {
  it('has every English word, keeping each placeholder', () => {
    const en = HOME_WORKFLOWS_WORDS.en as Record<string, unknown>;
    const nl = HOME_WORKFLOWS_WORDS.nl as Record<string, unknown>;
    // A plural is one leaf with a form per count: each keeps the placeholders.
    const marks = (v: unknown) =>
      [...(typeof v === 'string' ? v : JSON.stringify(v ?? '')).matchAll(/\{(\w+)\}/g)]
        .map((m) => m[1])
        .sort();
    expect(Object.keys(nl).sort()).toEqual(Object.keys(en).sort());
    for (const [key, text] of Object.entries(en))
      expect([key, marks(nl[key] ?? '')]).toEqual([key, marks(text)]);
  });
});
