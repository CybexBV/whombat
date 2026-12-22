/**
 * What stands between the made-up home's rehearsal and real equipment (`workflows.live`), and what its values could be in
 * a setup (`workflows.candidates`), from Home API 2.57 and 2.58. The release is always outstanding here, as on every box
 * of today, so going live is always refused and no answer ever says `live`.
 */
import {
  type ClimateSetupItem,
  type HomeRoute,
  type WaterSetupItem,
  WORKFLOW_CANDIDATES_PAGE_MAX,
  WORKFLOW_LIVE_BLOCKER_BY,
  WORKFLOW_LIVE_BLOCKERS_PAGE_MAX,
  WORKFLOW_LIVE_OUTSTANDING,
  type WorkflowCandidate,
  type WorkflowCheckRow,
  type WorkflowItemRef,
  type WorkflowLiveBlocker,
  type WorkflowLiveBlockerCode,
  type WorkflowsCandidatesInput,
  type WorkflowsCandidatesOutput,
  type WorkflowsLiveInput,
  type WorkflowsLiveOutput,
  workflowGoLiveCheck,
  workflowReadyRouteAllowed,
} from '@whombat/home-api/v2';
import { type Family, iso, page } from './fixtures';
import { readingOf } from './inspect';

const block = (
  blocker: WorkflowLiveBlockerCode,
  item: WorkflowItemRef | null = null,
  check: string | null = null,
): WorkflowLiveBlocker => ({ blocker, item, check, by: WORKFLOW_LIVE_BLOCKER_BY[blocker] });

function blockersOf(state: Family, missing: readonly WorkflowCheckRow[]): WorkflowLiveBlocker[] {
  const out = WORKFLOW_LIVE_OUTSTANDING.map((b) => block(b));
  if (!state.enabled) out.push(block('switched_off'));
  if (state.kind === 'climate')
    for (const s of state.items as ClimateSetupItem[]) {
      if (s.section !== 'equipment') continue;
      if (s.item.id === 'living-valve') out.push(block('other_writer', { item: 'equipment', id: s.item.id }));
      if (s.item.role === 'source' && !s.item.protects?.length)
        out.push(block('no_own_protection', { item: 'equipment', id: s.item.id }));
    }
  if (state.kind === 'water')
    for (const s of state.items as WaterSetupItem[]) {
      if (s.section === 'zone' && !s.item.deviceLimit)
        out.push(block('no_device_limit', { item: 'zone', id: s.item.id }));
      if (s.section === 'supply' && s.item.pump && !s.item.pump.deviceLimit)
        out.push(block('no_device_limit', { item: 'pump', id: s.item.id }));
    }
  for (const r of missing)
    out.push(
      block(
        r.state === 'failed' ? 'check_failed' : r.state === 'changed' ? 'check_changed' : 'check_missing',
        r.item,
        r.check,
      ),
    );
  // One of several sensors of a room missing its check is said once.
  const seen = new Set<string>();
  return out.filter((b) => {
    const key = JSON.stringify(b);
    return !seen.has(key) && !!seen.add(key);
  });
}

export function liveAnswer(
  state: Family,
  missing: readonly WorkflowCheckRow[],
  input: WorkflowsLiveInput,
  route: HomeRoute,
  now: number,
): WorkflowsLiveOutput {
  const { kind } = input;
  const { revision } = state;
  const blockers = blockersOf(state, missing);
  if (!workflowReadyRouteAllowed('workflows.live', route, input))
    return { status: 'refused', why: 'route', revision, blockers: [] };
  if (input.action === 'read') {
    const { rows, next } = page(blockers, input.after, WORKFLOW_LIVE_BLOCKERS_PAGE_MAX);
    return {
      status: 'live_state',
      kind,
      revision,
      digest: state.digest,
      now: state.enabled ? 'rehearsal' : 'off',
      release: { outstanding: [...WORKFLOW_LIVE_OUTSTANDING] },
      blockers: rows,
      total: blockers.length,
      next,
      canGoLive: false,
      since: null,
    };
  }
  if (input.action === 'go_live') {
    const check = workflowGoLiveCheck(input, {
      revision,
      digest: state.digest,
      now: state.enabled ? 'rehearsal' : 'off',
      outstanding: WORKFLOW_LIVE_OUTSTANDING,
      blockers: blockers.length,
    });
    const why = check.do === 'refuse' ? check.why : 'live_blocked';
    return { status: 'refused', why, revision, blockers: why === 'live_blocked' ? blockers.slice(0, 8) : [] };
  }
  if (input.revision !== revision) return { status: 'refused', why: 'stale', revision, blockers: [] };
  return { status: 'switched', kind, revision, now: 'rehearsal', again: true, at: iso(now) };
}

/* What Home found ------------------------------------------------------------------------------------------------- */

type Found = readonly [
  value: string,
  en: string,
  nl: string,
  room: string | null,
  dutchRoom: string | null,
  more?: Partial<WorkflowCandidate>,
];

const LIVING = ['Living room', 'Woonkamer'] as const;
const BED = ['Bedroom', 'Slaapkamer'] as const;
const STUDY = ['Study', 'Studeerkamer'] as const;
const PLANT = ['Utility room', 'Bijkeuken'] as const;
const GARDEN = ['Garden', 'Tuin'] as const;

const FOUND: Readonly<Record<'climate' | 'water', Readonly<Record<string, readonly Found[]>>>> = {
  climate: {
    valve: [
      [
        'living-valve.position',
        'Living room loop',
        'Groep woonkamer',
        ...LIVING,
        {
          op: 'level',
          measuredBy: 'living-valve.measured',
          writers: ['floor_rule'],
          issues: ['other_writer'],
        },
      ],
      [
        'bedroom-valve.position',
        'Bedroom loop',
        'Groep slaapkamer',
        ...BED,
        { op: 'level', measuredBy: 'bedroom-valve.measured' },
      ],
      [
        'loop-relay.on-2',
        'Study loop',
        'Groep studeerkamer',
        ...STUDY,
        { op: 'switch', measuredBy: 'loop-relay.contact-2' },
      ],
      [
        'upstairs-supply.position',
        'Upstairs supply valve',
        'Aanvoerklep boven',
        ...PLANT,
        { op: 'level', measuredBy: 'upstairs-supply.measured' },
      ],
      [
        'towel-rail.position',
        'Towel rail',
        'Handdoekradiator',
        'Bathroom',
        'Badkamer',
        { op: 'level', issues: ['not_writable'] },
      ],
    ],
    source: [
      [
        'heat-pump.on',
        'Heat pump',
        'Warmtepomp',
        ...PLANT,
        { op: 'switch', measuredBy: 'heat-pump.running' },
      ],
    ],
    circulator: [
      [
        'floor-pump.on',
        'Floor pump',
        'Vloerpomp',
        ...PLANT,
        { op: 'switch', measuredBy: 'floor-pump.running' },
      ],
    ],
    fan: [
      [
        'extract.level',
        'Extractor fan',
        'Afzuiging',
        'Bathroom',
        'Badkamer',
        { op: 'level', measuredBy: 'extract.speed' },
      ],
    ],
    selector: [
      [
        'heat-pump.heat-cool',
        'Heat pump',
        'Warmtepomp',
        ...PLANT,
        { op: 'mode', measuredBy: 'heat-pump.running-mode' },
      ],
    ],
    temperature: [
      ['living-sensor.temperature', 'Living room sensor', 'Sensor woonkamer', ...LIVING],
      ['hall-sensor.temperature', 'Hall sensor', 'Sensor gang', 'Hall', 'Gang'],
      ['bedroom-wall.temperature', 'Bedroom thermostat', 'Thermostaat slaapkamer', ...BED],
      ['study-wall.temperature', 'Study thermostat', 'Thermostaat studeerkamer', ...STUDY],
    ],
    humidity: [
      ['living-sensor.humidity', 'Living room sensor', 'Sensor woonkamer', ...LIVING],
      ['bedroom-wall.humidity', 'Bedroom thermostat', 'Thermostaat slaapkamer', ...BED],
      ['study-wall.humidity', 'Study thermostat', 'Thermostaat studeerkamer', ...STUDY],
    ],
    surface: [
      ['floor-probe.temperature', 'Floor probe', 'Vloervoeler', ...LIVING],
      ['bedroom-floor.temperature', 'Bedroom floor', 'Vloer slaapkamer', ...BED],
      ['study-floor.temperature', 'Study floor', 'Vloer studeerkamer', ...STUDY],
    ],
    supply_temperature: [['floor-supply.temperature', 'Floor supply', 'Aanvoer vloer', ...PLANT]],
    setpoint: [['living-thermostat.set-to', 'Living room thermostat', 'Thermostaat woonkamer', ...LIVING]],
    mode: [['heat-pump.running-mode', 'Heat pump', 'Warmtepomp', ...PLANT]],
    outdoor: [['garden-air.temperature', 'Garden thermometer', 'Thermometer tuin', ...GARDEN]],
    interlock: [['balcony.open', 'Balcony door', 'Balkondeur', ...BED]],
  },
  water: {
    valve: [
      [
        'beds-valve.on',
        'Flower beds valve',
        'Klep bloembedden',
        ...GARDEN,
        { op: 'switch', measuredBy: 'beds-flow.on', ownLimit: 'with_open' },
      ],
      [
        'lawn-valve.on',
        'Lawn valve',
        'Klep gazon',
        ...GARDEN,
        { op: 'switch', measuredBy: 'lawn-flow.on', ownLimit: 'none' },
      ],
      [
        'herbs-valve.on',
        'Herbs valve',
        'Klep kruidentuin',
        ...GARDEN,
        { op: 'switch', measuredBy: 'herbs-flow.on', ownLimit: 'setting' },
      ],
      [
        'garden-main.on',
        'Garden main valve',
        'Hoofdklep tuin',
        ...GARDEN,
        { op: 'switch', measuredBy: 'garden-main.open', ownLimit: 'none' },
      ],
      [
        'pond-valve.on',
        'Pond valve',
        'Klep vijver',
        ...GARDEN,
        { op: 'switch', ownLimit: 'none', issues: ['not_writable'] },
      ],
    ],
    pump: [
      [
        'well-pump.on',
        'Well pump',
        'Putpomp',
        ...GARDEN,
        { op: 'switch', measuredBy: 'well-pump.power', ownLimit: 'none' },
      ],
    ],
    position: [
      ['garden-main.open', 'Garden main valve', 'Hoofdklep tuin', ...GARDEN],
      ['beds-flow.on', 'Flower beds flow', 'Stroming bloembedden', ...GARDEN],
      ['lawn-flow.on', 'Lawn flow', 'Stroming gazon', ...GARDEN],
      ['herbs-flow.on', 'Herbs flow', 'Stroming kruidentuin', ...GARDEN],
    ],
    flow: [
      ['beds-flow.on', 'Flower beds flow', 'Stroming bloembedden', ...GARDEN],
      ['lawn-flow.on', 'Lawn flow', 'Stroming gazon', ...GARDEN],
    ],
    meter: [['garden-meter.volume', 'Garden water meter', 'Watermeter tuin', ...GARDEN]],
    pump_power: [['well-pump.power', 'Well pump', 'Putpomp', ...GARDEN]],
    outdoor: [['garden-air.temperature', 'Garden thermometer', 'Thermometer tuin', ...GARDEN]],
    rain: [],
    interlock: [['well.low', 'Low water in the well', 'Laag water in de put', ...GARDEN]],
  },
};

export function candidatesAnswer(
  input: WorkflowsCandidatesInput,
  route: HomeRoute,
  now: number,
  nl: boolean,
): WorkflowsCandidatesOutput {
  if (!workflowReadyRouteAllowed('workflows.candidates', route, input))
    return { status: 'refused', why: 'route' };
  const all = (FOUND[input.kind][input.for] ?? []).map(([valueId, en, dutch, room, dutchRoom, more]) => {
    const reading = readingOf(valueId);
    return {
      valueId,
      deviceId: valueId.split('.')[0] ?? valueId,
      device: nl ? dutch : en,
      room: nl ? dutchRoom : room,
      reading,
      at: reading ? iso(now) : null,
      op: null,
      measuredBy: null,
      writers: [],
      ownLimit: null,
      issues: [],
      ...more,
    } satisfies WorkflowCandidate;
  });
  // What is in the same room as the item comes first.
  const near = all.find((c) => c.deviceId === input.near)?.room ?? null;
  const ranked = near ? [...all.filter((c) => c.room === near), ...all.filter((c) => c.room !== near)] : all;
  const { rows, next } = page(ranked, input.after, WORKFLOW_CANDIDATES_PAGE_MAX);
  return { status: 'candidates', kind: input.kind, for: input.for, candidates: rows, next };
}
