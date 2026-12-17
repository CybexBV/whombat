/**
 * The lighting check and Bring in's lights on movement on the phone, drawn from stand-ins for the shared hooks (the Home
 * box's side, its checks and its words are `@whombat/client`'s and tested there): nothing is picked for the person, a
 * check asks only for what was picked, a repair saves only once its review lets it, a refusal says why, and Bring in's
 * rows open their automation. A member reads nothing.
 */
import {
  fillWords,
  type HomeAppApi,
  type HomeLightingRepairOutput,
  homeLightingFailureText,
  homeLightingNames,
  homeLightingWords,
  type LightingImports,
  type LightingRoutine,
} from '@whombat/client/home-box-app';
import type { HomeLightingImportsState, HomeLightingRepair } from '@whombat/client/home-box-app/react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { HomeLightingCheck, HomeLightingImportsCard } from './HomeLightingRepair';
import type { HomeRulesHere } from './rulesHere';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// The page's other Whombats aren't part of this card; their host module loads the native app.
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const RULE = 'hr_hallafterdarkaaa';
const OLD = 'hall-motion.presence';
const NEW = 'hall-motion-2.presence';
const W = homeLightingWords('en');
const O = { locale: 'en' };

/** An invented hall light on movement: its sensor went quiet, and one by the stairs would do. */
const ROUTINE = {
  kind: 'occupancy',
  rule: RULE,
  name: 'Hall after dark',
  on: true,
  room: 'hall',
  guards: [{ kind: 'level', value: 'hall-lux.illuminance', test: 'below', than: 20 }],
  hold: null,
  problems: [
    {
      slot: 'occupancy',
      value: OLD,
      scene: null,
      why: 'stale',
      route: null,
      option: null,
      candidates: [{ value: NEW, name: 'Hall motion by the stairs' }],
      candidatesMore: 0,
    },
  ],
  problemsMore: 0,
  digest: '0123456789abcdef0123456789abcdef',
  occupancy: [OLD],
  quietOn: [OLD],
  quietSeconds: 180,
  onSteps: [{ kind: 'set', value: 'hall-lamp.brightness', transitionMs: 1000, minLevel: null }],
  offSteps: [{ kind: 'set', value: 'hall-lamp.brightness', transitionMs: null, minLevel: null }],
} as LightingRoutine;

const REPAIR = {
  status: 'repair',
  rule: RULE,
  draft: {
    draft: 'hd_hallrepairaaaaaa',
    rule: RULE,
    name: 'Hall after dark',
    says: 'When the hall motion by the stairs sees someone, the hall lamp goes on.',
    body: { kind: 'steps', when: [], onlyIf: [], do: [] },
    rooms: ['hall'],
    sets: ['hall-lamp.brightness'],
    takesOver: [],
    willBe: 'on',
    by: { who: 'person', name: 'Sam Example' },
    until: '2026-12-17T19:00:00+01:00',
  },
  replaced: [{ from: OLD, to: NEW }],
  routine: { ...ROUTINE, problems: [], occupancy: [NEW], quietOn: [NEW] },
  differences: [],
} as unknown as HomeLightingRepairOutput;

const NAMES = homeLightingNames({
  value: (id) =>
    ({
      [OLD]: { name: 'Presence', device: 'Hall motion' },
      [NEW]: { name: 'Presence', device: 'Hall motion by the stairs' },
      'hall-lamp.brightness': { name: 'Brightness', device: 'Hall lamp' },
    })[id] ?? null,
  device: () => null,
});

const acts = {
  read: vi.fn(),
  pick: vi.fn(),
  check: vi.fn(),
  back: vi.fn(),
  save: vi.fn(),
  reviewAgain: vi.fn(),
};

const BASE = {
  phase: 'routine',
  routine: ROUTINE,
  gaps: null,
  picks: new Map<string, string>(),
  repair: null,
  notice: null,
  failure: null,
  saved: null,
  replace: null,
  canCheck: false,
  review: { state: 'idle' },
  reviewed: null,
  canSave: false,
} as const;

let flow: HomeLightingRepair;
let imports: { imports: HomeLightingImportsState; restarted: boolean; more: () => void; again: () => void };
const importsAsked: unknown[][] = [];

// The components read these hooks; everything else of the module stays as it is.
vi.mock('@whombat/client/home-box-app/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@whombat/client/home-box-app/react')>()),
  useHomeLightingRepair: () => flow,
  useHomeLightingCompare: () => ({ compare: vi.fn(), reset: vi.fn(), state: { state: 'idle' } }),
  useHomeLightingImports: (...args: unknown[]) => {
    importsAsked.push(args);
    return imports;
  },
  useHomeRules: () => ({ data: { rules: [{ rule: RULE, name: 'Hall after dark', kind: 'steps' }] } }),
  useHomeLedgerOriginal: (_app: unknown, original: string | null) => ({
    data: original === 'lo_hallmotionaaaaaa' ? { original: { name: 'Hall motion light' } } : undefined,
  }),
}));

const APP = {} as HomeAppApi;

function set(next: Partial<Record<keyof HomeLightingRepair, unknown>> = {}) {
  flow = { ...BASE, ...acts, ...next } as unknown as HomeLightingRepair;
}

const check = () => <HomeLightingCheck app={APP} rule={RULE} o={O} names={NAMES} />;

function radios(all: (type: string) => ReactTestInstance[]) {
  return all('Pressable').filter((node) => node.props.accessibilityRole === 'radio');
}

beforeEach(() => {
  for (const fn of Object.values(acts)) fn.mockClear();
  importsAsked.length = 0;
});

describe('the lighting check on the phone', () => {
  it('picks nothing for the person and checks only what they picked', async () => {
    set();
    const phone = await renderOnPhone(check());
    expect(phone.texts()).toContain(W.card.title);
    const [keep, stairs] = radios(phone.all);
    expect(keep?.props.accessibilityLabel).toBe(W.fix.keep);
    expect(keep?.props.accessibilityState.checked).toBe(true);
    expect(phone.buttons().find((b) => b.label === W.fix.check)?.disabled).toBe(true);

    await act(async () => stairs?.props.onPress());
    expect(acts.pick).toHaveBeenCalledWith(OLD, NEW);
    set({ picks: new Map([[OLD, NEW]]), canCheck: true });
    await phone.rerender(check());
    expect(radios(phone.all)[1]?.props.accessibilityState.checked).toBe(true);
    await phone
      .buttons()
      .find((b) => b.label === W.fix.check)
      ?.press();
    expect(acts.check).toHaveBeenCalledTimes(1);
    expect(acts.save).not.toHaveBeenCalled();
  });

  it('saves a checked repair only once its review lets it', async () => {
    set({ phase: 'draft', repair: REPAIR, review: { state: 'reading', review: null, restarted: false } });
    const phone = await renderOnPhone(check());
    expect(phone.texts()).toContain(W.repair.title);
    expect(phone.buttons().find((b) => b.label === W.repair.save)?.disabled).toBe(true);

    set({ phase: 'draft', repair: REPAIR, canSave: true, reviewed: 'c0ffee00c0ffee00c0ffee00c0ffee00' });
    await phone.rerender(check());
    await phone
      .buttons()
      .find((b) => b.label === W.repair.save)
      ?.press();
    expect(acts.save).toHaveBeenCalledTimes(1);
    await phone
      .buttons()
      .find((b) => b.label === W.repair.back)
      ?.press();
    expect(acts.back).toHaveBeenCalledTimes(1);
  });

  it('says why it can’t check', async () => {
    set({ phase: 'failed', routine: null, failure: 'unsupported' });
    const phone = await renderOnPhone(check());
    expect(phone.texts()).toContain(homeLightingFailureText('unsupported', O));
    expect(phone.buttons().some((b) => b.label === W.fix.check)).toBe(false);
  });
});

describe("Bring in's lights on movement on the phone", () => {
  const PAGE = {
    at: '2026-12-16T09:00:00+01:00',
    total: 2,
    joined: 1,
    routed: 0,
    stays: 1,
    items: [
      { original: 'lo_hallmotionaaaaaa', outcome: 'joined', rule: RULE, route: null, code: null },
      { original: null, outcome: 'stays', rule: null, route: null, code: 'shared_id' },
    ],
    next: null,
  } as LightingImports;
  const here = (role: 'owner' | 'member') =>
    ({ app: APP, role, minor: 32, may: role === 'owner' }) as HomeRulesHere;

  it('names each light and opens the automation it became', async () => {
    imports = { imports: { state: 'ready', imports: PAGE }, restarted: false, more: vi.fn(), again: vi.fn() };
    const onOpenRule = vi.fn();
    const phone = await renderOnPhone(
      <HomeLightingImportsCard rules={here('owner')} o={O} onOpenRule={onOpenRule} />,
    );
    expect(phone.texts()).toContain('Hall motion light');
    await phone
      .buttons()
      .find((b) => b.label === fillWords(W.imports.openNamed, { name: 'Hall motion light' }))
      ?.press();
    expect(onOpenRule).toHaveBeenCalledWith(RULE);
  });

  it('reads nothing for a member', async () => {
    imports = { imports: { state: 'idle' }, restarted: false, more: vi.fn(), again: vi.fn() };
    const phone = await renderOnPhone(
      <HomeLightingImportsCard rules={here('member')} o={O} onOpenRule={vi.fn()} />,
    );
    expect(phone.texts()).not.toContain(W.imports.title);
    expect(importsAsked.at(-1)?.[1]).toBe(false);
  });
});
