/**
 * Fern Yard, an invented home, as its Home box at 2.33 answers the workflows harness (`homeWorkflowsHarness.tsx`): a
 * veg patch, a lawn and beds on a rain-tank pump; two heated rooms; a charger on the drive and one in the garage.
 * Everything is a rehearsal on simulated equipment, as Home's contract says; nothing here reaches a device, a payment
 * service or anyone's data. No DOM here, so a check can ask it everything the page asks.
 */
import type { HomeAppApi, WorkflowKind } from '@whombat/client/home-box-app';

/* People and setups ------------------------------------------------------------------------------------- */

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const ahead = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const LIVE = {
  effects: 'simulated',
  outstanding: ['independent_safety_review', 'physical_validation'],
} as const;
const DIGEST: Record<WorkflowKind, string> = {
  climate: '4c7e1a9b2d5f8e0a3c6b9d2e5f8a1b4c',
  water: '9e3b7d1c5a8f2e6b0d4c8a2f6e1b5d9c',
  charging: '2a6d0e4b8c1f5a9d3e7b1c5f9a3d7e1b',
};
export const SAM = 'hp_fernyardownerabc';
const ROBIN = 'hp_fernyardmemberxy';
const KIT = 'hp_fernyardadminkit';
const PEOPLE = {
  you: SAM,
  people: [
    { person: SAM, name: 'Sam Fernhout', role: 'owner', since: ago(60 * 24 * 400), ways: null },
    {
      person: ROBIN,
      name: 'Robin de Vries-Oosterhout',
      role: 'member',
      since: ago(60 * 24 * 90),
      ways: null,
    },
    { person: KIT, name: 'Kit', role: 'admin', since: ago(60 * 24 * 30), ways: null },
  ],
};

type Setup = 'none' | 'off' | 'on';
type States = Readonly<Record<WorkflowKind, Setup>>;

/** Each family's setup in an area: `setup` has water saved but switched off and nothing else; the rest rehearse. */
export function fernYardStates(area: string): States {
  return area === 'setup'
    ? { climate: 'none', water: 'off', charging: 'none' }
    : { climate: 'on', water: 'on', charging: 'on' };
}

const gapsOf = (kind: WorkflowKind, setup: Setup) => {
  const live = { gap: 'live_blocked', item: null, path: null, repair: 'code_release', by: 'nobody' };
  if (setup === 'none')
    return [{ gap: 'not_set_up', item: null, path: null, repair: 'set_up', by: 'owner' }, live];
  if (setup === 'off')
    return [{ gap: 'switched_off', item: null, path: null, repair: 'switch_on', by: 'owner' }, live];
  if (kind === 'water')
    return [
      {
        gap: 'input_stale',
        item: { item: 'system', id: null },
        path: null,
        repair: 'check_input',
        by: 'admin',
      },
      {
        gap: 'fault_latched',
        item: { item: 'zone', id: 'lawn' },
        path: null,
        repair: 'clear_fault',
        by: 'admin',
      },
      live,
    ];
  if (kind === 'charging')
    return [
      {
        gap: 'input_not_granted',
        item: { item: 'system', id: null },
        path: null,
        repair: 'grant_input',
        by: 'operator',
      },
      live,
    ];
  return [live];
};

/**
 * Every configured item a grant can open, as Home lists them in each summary: the beds, idle, among the zones. Robin
 * (the `grant` area, a member at home) may water and hold the beds for a month and pause the drive's charger; nobody
 * else holds anything, and nobody sees anyone else's grant.
 */
const controlItems = (kind: WorkflowKind, area: string) => {
  const robin = area === 'grant';
  const mine = (ops: string[]) =>
    robin ? { ops, from: ago(60 * 24 * 3), until: ahead(60 * 24 * 27) } : null;
  if (kind === 'water')
    return [
      { id: 'veg-patch', name: 'Veg patch', mine: null },
      { id: 'lawn', name: 'Lawn by the long hedge', mine: null },
      { id: 'beds', name: 'Beds under the kitchen window', mine: mine(['run', 'hold']) },
    ];
  if (kind === 'climate')
    return [
      { id: 'living-valve', name: null, mine: null },
      { id: 'bedroom-valve', name: null, mine: null },
      { id: 'heat-pump', name: null, mine: null },
    ];
  return [
    { id: 'drive', name: null, mine: mine(['pause']) },
    { id: 'garage', name: null, mine: null },
  ];
};

const summary = (kind: WorkflowKind, states: States, area: string) => {
  const setup = states[kind];
  const gaps = gapsOf(kind, setup);
  const on = setup === 'on';
  return {
    part: 'summary',
    kind,
    revision: 41,
    checked: ago(0.2),
    setup,
    digest: setup === 'none' ? null : DIGEST[kind],
    live: LIVE,
    step: on ? { at: ago(0.5), outcome: 'ran' } : setup === 'off' ? { at: ago(3), outcome: 'off' } : null,
    feeds:
      kind === 'water' && on
        ? [{ feed: 'weather', needed: true, granted: true, sources: 1, freshness: 'stale', at: ago(50) }]
        : kind === 'charging' && on
          ? [{ feed: 'tariff', needed: true, granted: false, sources: 0, freshness: 'not_granted', at: null }]
          : [],
    counts: {
      gaps: gaps.length,
      staleInputs: kind === 'water' && on ? 1 : 0,
      activeInterlocks: 0,
      holds: kind === 'climate' && on ? 1 : 0,
      faults: kind === 'water' && on ? 1 : 0,
      queued: kind === 'water' && on ? 1 : 0,
      running: kind === 'water' && on ? 1 : 0,
    },
    gaps,
    controlItems: setup === 'none' ? [] : controlItems(kind, area),
  };
};

const pageOf = (kind: WorkflowKind, part: string, key: string, rows: unknown[]) => ({
  part,
  kind,
  revision: 41,
  checked: ago(0.2),
  [key]: rows,
  next: null,
});

const feedback = (zone: string, minutes: number, freshness = 'fresh') => ({
  valueId: `${zone}-valve.flow`,
  feed: null,
  role: 'feedback',
  usedBy: [{ item: 'zone', id: zone }],
  freshness,
  at: ago(minutes),
  // A reading comes only while it is fresh.
  reading: freshness === 'fresh' ? { kind: 'open', open: zone === 'veg-patch' } : null,
});

function rowsOf(kind: WorkflowKind, part: string, states: States): unknown[] {
  if (states[kind] !== 'on') return [];
  if (kind === 'water') {
    switch (part) {
      case 'queue':
        return [
          {
            entry: 'k2-9f3a1c7e',
            zone: 'beds',
            supply: 'tank',
            seconds: 600,
            source: 'manual',
            program: null,
            by: ROBIN,
            queued: ago(1),
          },
        ];
      case 'runs':
        return [
          { run: 'k1-4e2b9d0a', zone: 'veg-patch', phase: 'running', stopReason: null, simulated: true },
        ];
      case 'faults':
        return [
          {
            fault: 'feedback_lost.zone:lawn',
            kind: 'feedback_lost',
            scope: { kind: 'zone', id: 'lawn' },
            latched: true,
            opened: ago(95),
          },
        ];
      case 'inputs':
        return [
          {
            valueId: null,
            feed: 'weather',
            role: 'weather',
            usedBy: [{ item: 'system', id: null }],
            freshness: 'stale',
            at: ago(50),
            reading: null,
          },
          feedback('veg-patch', 1),
          feedback('lawn', 95, 'stale'),
          feedback('beds', 2),
        ];
      case 'history':
        return [
          {
            at: ago(60 * 14),
            run: 'k0-1b2c3d4e',
            zone: 'beds',
            program: 'mornings',
            source: 'program',
            outcome: 'completed',
            reason: 'completed',
            ranS: 900,
            simulated: true,
          },
        ];
      default:
        return [];
    }
  }
  if (kind === 'climate') {
    switch (part) {
      case 'zones':
        return [
          {
            zone: 'living',
            sensors: 'ok',
            heat: true,
            cool: false,
            frost: false,
            overheat: false,
            dewBlocked: false,
          },
          {
            zone: 'bedroom',
            sensors: 'contradictory',
            heat: false,
            cool: false,
            frost: false,
            overheat: false,
            dewBlocked: false,
          },
        ];
      case 'holds':
        return [
          { item: { item: 'equipment', id: 'bedroom-valve' }, hold: 'override', until: ahead(180), by: KIT },
        ];
      case 'rehearsal':
        return [
          {
            at: ago(1),
            item: { item: 'equipment', id: 'heat-pump' },
            valueId: 'heat-pump.on',
            command: { op: 'switch', on: true },
            reason: 'comfort_heat',
            protective: false,
            outcome: 'recorded',
            refusal: null,
            simulated: true,
          },
        ];
      default:
        return [];
    }
  }
  switch (part) {
    case 'chargers':
      return [
        {
          charger: 'drive',
          enabled: true,
          phase: 'active',
          session: { opened: ago(40), firstStart: ago(35), energyKwh: 4.2, measured: true, starts: 1 },
          blocks: [],
          override: null,
          confirmedCurrentA: 10,
          stopReason: null,
          simulated: true,
        },
        {
          charger: 'garage',
          enabled: true,
          phase: 'idle',
          session: null,
          blocks: ['tariff_high', 'supply_headroom'],
          override: { kind: 'pause', until: ahead(120) },
          confirmedCurrentA: null,
          stopReason: null,
          simulated: true,
        },
      ];
    default:
      return [];
  }
}

const GRANTS = [
  {
    grant: 'wg_robinbedsaaaaaaa',
    person: ROBIN,
    name: 'Robin de Vries-Oosterhout',
    role: 'member',
    roleNow: 'member',
    kind: 'water',
    item: 'beds',
    ops: ['run', 'hold'],
    from: ago(60 * 24 * 3),
    until: ahead(60 * 24 * 27),
  },
  {
    grant: 'wg_kitdriveaaaaaaaa',
    person: KIT,
    name: 'Kit',
    role: 'member',
    roleNow: 'admin',
    kind: 'charging',
    item: 'drive',
    ops: ['pause'],
    from: ago(60 * 24 * 10),
    until: ahead(60 * 24 * 20),
  },
];

const PAYMENTS = [
  {
    request: 'pay-3fa9c1d27e5b8a04',
    charger: 'drive',
    session: 'drive-14-mj0q2x7c',
    status: 'awaiting_review',
    energyKwh: 18.346,
    pricePerKwhMinor: 28,
    currency: 'EUR',
    amountMinor: 514,
    withheld: null,
    created: ago(60 * 9),
    closed: null,
    closedBy: null,
  },
  {
    request: 'pay-81c0e4b79d2a6f35',
    charger: 'drive',
    session: 'drive-13-mj01a9k2',
    status: 'withheld',
    energyKwh: null,
    pricePerKwhMinor: 28,
    currency: 'EUR',
    amountMinor: null,
    withheld: 'unmeasured',
    created: ago(60 * 33),
    closed: null,
    closedBy: null,
  },
];

/* The water setup the owner edits: a tank pump and two zones, as Home's contract types them. */
const TANK = {
  id: 'tank',
  name: 'Rain tank',
  meter: {
    valueId: 'garden-meter.volume',
    maxAgeS: 60,
    confirmLitres: 2,
    windowS: 30,
    maxLitresPerMinute: 40,
    leakLitres: 0.5,
    stopWindowS: 20,
  },
  pump: {
    output: { deviceId: 'tank-pump', valueId: 'tank-pump.on', operation: 'switch' },
    power: { valueId: 'tank-pump.power', runningMinW: 300, stoppedMaxW: 20, maxAgeS: 60 },
    maxRunS: 1800,
    minRestS: 60,
  },
};
const zone = (id: string, name: string) => ({
  id,
  name,
  supplyId: 'tank',
  output: { deviceId: `${id}-valve`, valueId: `${id}-valve.on`, operation: 'switch' },
  feedback: { valueId: `${id}-valve.flow`, reading: 'on', maxAgeS: 60 },
  maxRunS: 1200,
  maxDailyS: 2400,
  manualHoldS: 3600,
});
const SAVED_ITEMS = [
  { section: 'supply', item: TANK },
  { section: 'zone', item: zone('veg-patch', 'Veg patch') },
  { section: 'zone', item: zone('lawn', 'Lawn by the long hedge') },
];

/** Fern Yard's Home box at 2.33 for one area: what it answers, checked by the client against Home's contract. */
export function fernYard(area: string): HomeAppApi {
  const states = fernYardStates(area);
  let draft: { version: number; items: { section: string; item: { id?: string } }[] } | null = null;
  let revision = 41;
  const draftAnswer = (replaced = false) => {
    const counts = new Map<string, number>();
    for (const it of draft?.items ?? []) counts.set(it.section, (counts.get(it.section) ?? 0) + 1);
    return {
      status: 'draft',
      kind: 'water',
      draft: draft?.version ?? 1,
      base: { revision, digest: DIGEST.water },
      changed: ago(0),
      counts: [...counts].map(([section, items]) => ({ section, items })),
      replaced,
    };
  };
  const refused = (why: string) => ({ status: 'refused', why, revision, issues: [] });
  const call = async (name: string, input: Record<string, unknown>) => {
    const kind = input.kind as WorkflowKind;
    switch (name) {
      case 'people':
        return PEOPLE;
      case 'workflows':
        if (input.part === 'summary') return summary(kind, states, area);
        if (input.part === 'rehearsal')
          return pageOf(kind, 'rehearsal', 'records', rowsOf(kind, 'rehearsal', states));
        return pageOf(kind, String(input.part), String(input.part), rowsOf(kind, String(input.part), states));
      case 'workflows.control':
        return {
          status: 'done',
          action: input.action,
          request: input.request,
          again: false,
          revision: ++revision,
          at: ago(0),
          entry: null,
          until: null,
        };
      case 'workflows.grants':
        if (input.action === 'list') return { status: 'grants', revision: 3, grants: GRANTS, next: null };
        return { status: 'refused', why: 'stale', revision: 3 };
      case 'workflows.payments':
        if (input.action === 'list') {
          const open = PAYMENTS.filter((p) => p.closed === null);
          const rows = input.filter === 'closed' ? [] : open;
          return { status: 'requests', revision: 5, connection: 'none', requests: rows, next: null };
        }
        return { status: 'refused', why: 'stale', revision: 5 };
      case 'workflows.setup': {
        if (kind !== 'water') return refused('no_draft');
        switch (input.action) {
          case 'read':
            if (!draft) return refused('no_draft');
            return {
              status: 'items',
              kind: 'water',
              draft: draft.version,
              items: draft.items.filter((it) => it.section === input.section),
              next: null,
            };
          case 'open': {
            const replaced = draft !== null;
            draft = { version: 1, items: input.from === 'saved' ? [...SAVED_ITEMS] : [] };
            return draftAnswer(replaced);
          }
          case 'put': {
            if (!draft || input.draft !== draft.version) return refused('draft_moved');
            const put = input.put as { section: string; item: { id?: string } };
            draft = {
              version: draft.version + 1,
              items: [
                ...draft.items.filter((it) => it.section !== put.section || it.item.id !== put.item.id),
                put,
              ],
            };
            return draftAnswer();
          }
          case 'remove': {
            if (!draft || input.draft !== draft.version) return refused('draft_moved');
            const gone = input.remove as { section: string; id: string };
            draft = {
              version: draft.version + 1,
              items: draft.items.filter((it) => it.section !== gone.section || it.item.id !== gone.id),
            };
            return draftAnswer();
          }
          case 'preview':
            if (!draft) return refused('no_draft');
            return {
              status: 'preview',
              kind: 'water',
              revision,
              draft: draft.version,
              digest: DIGEST.water,
              issues: [{ path: 'zone[1].feedback', code: 'not_ready', blocking: false }],
              issuesMore: 0,
              changes: [{ section: 'zone', added: 0, changed: 1, removed: 0 }],
              writes: [
                {
                  item: { item: 'zone', id: 'veg-patch' },
                  valueId: 'veg-patch-valve.on',
                  op: 'switch',
                  measuredBy: ['veg-patch-valve.flow'],
                },
              ],
              writesMore: 0,
              dryRun: [
                {
                  item: { item: 'zone', id: 'veg-patch' },
                  valueId: 'veg-patch-valve.on',
                  command: { op: 'switch', on: false },
                  reason: 'frost',
                  protective: true,
                },
              ],
              dryRunMore: 0,
              live: LIVE,
              confirm: '0d9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c',
              expires: ahead(5),
            };
          case 'save':
            draft = null;
            revision += 1;
            return {
              status: 'saved',
              kind: 'water',
              revision,
              digest: DIGEST.water,
              enabled: false,
              again: false,
              undo: 'wu_ZmVybi15YXJkLXdhdGVyMQ',
              undoUntil: ahead(10),
            };
          case 'discard':
            draft = null;
            return { status: 'discarded', kind: 'water' };
          default:
            return refused('stale');
        }
      }
      default:
        throw new Error(`the harness doesn’t answer ${name}`);
    }
  };
  return { call: call as HomeAppApi['call'] };
}
