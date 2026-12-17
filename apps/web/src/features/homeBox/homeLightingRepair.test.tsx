/**
 * The lighting check and Bring in's lights on movement, drawn from stand-ins for the shared hooks (the Home box's side,
 * its checks and its words are `@whombat/client`'s and tested there): nothing is picked for the person; a check asks
 * only for what was picked; a repair shows what it replaces and its switch and saves only once its review lets it;
 * a member, an older Home box and a refusal each say why; Bring in's rows open their automation.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  fillWords,
  type HomeAppApi,
  type HomeLightingRepairOutput,
  homeLightingNames,
  homeLightingWords,
  type LightingImports,
  type LightingRoutine,
} from '@whombat/client/home-box-app';
import type { HomeLightingImportsState, HomeLightingRepair } from '@whombat/client/home-box-app/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HomeLightingCheck, HomeLightingImportsCard } from './HomeLightingRepair';

const RULE = 'hr_hallafterdarkaaa';
const OLD = 'hall-motion.presence';
const NEW = 'hall-motion-2.presence';
const W = homeLightingWords('en');

/** An invented hall light on movement: its sensor went quiet, and one by the stairs would do. */
const ROUTINE: LightingRoutine = {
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

const BODY = {
  kind: 'steps',
  when: [{ on: 'value', value: NEW, test: { is: 'present', present: true } }],
  onlyIf: [],
  do: [{ do: 'set', device: 'hall-lamp', control: 'brightness', value: 70, transitionMs: 1000 }],
  until: {
    when: { on: 'value', value: NEW, test: { is: 'present', present: false }, for: 180 },
    do: [{ do: 'set', device: 'hall-lamp', control: 'brightness', value: 0 }],
  },
};

const REPAIR = {
  status: 'repair',
  rule: RULE,
  draft: {
    draft: 'hd_hallrepairaaaaaa',
    rule: RULE,
    name: 'Hall after dark',
    says: 'When the hall motion by the stairs sees someone, the hall lamp goes on.',
    body: BODY,
    rooms: ['hall'],
    sets: ['hall-lamp.brightness'],
    takesOver: [],
    willBe: 'off',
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
      'hall-lux.illuminance': { name: 'Light level', device: 'Hall light sensor' },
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
const asked: unknown[][] = [];
const importsAsked: unknown[][] = [];

// The components read these hooks; everything else of the module stays as it is.
vi.mock('@whombat/client/home-box-app/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@whombat/client/home-box-app/react')>()),
  useHomeLightingRepair: (...args: unknown[]) => {
    asked.push(args);
    return flow;
  },
  useHomeLightingCompare: () => ({ compare: vi.fn(), reset: vi.fn(), state: { state: 'idle' } }),
  useHomeLightingImports: (...args: unknown[]) => {
    importsAsked.push(args);
    return imports;
  },
  useHomeLedgerOriginal: (_app: unknown, original: string | null) => ({
    data: original === 'lo_hallmotionaaaaaa' ? { original: { name: 'Hall motion light' } } : undefined,
  }),
}));

const APP = {} as HomeAppApi;

function show(
  next: Partial<Record<keyof HomeLightingRepair, unknown>> = {},
  role: 'owner' | 'member' = 'owner',
) {
  flow = { ...BASE, ...acts, ...next } as unknown as HomeLightingRepair;
  const draw = () => (
    <HomeLightingCheck app={APP} rule={RULE} role={role} minor={32} locale="en" names={NAMES} />
  );
  const view = render(draw());
  return {
    ...view,
    again: (more: Partial<Record<keyof HomeLightingRepair, unknown>>) => {
      flow = { ...flow, ...more } as HomeLightingRepair;
      view.rerender(draw());
    },
  };
}

beforeEach(() => {
  for (const fn of Object.values(acts)) fn.mockClear();
  asked.length = 0;
  importsAsked.length = 0;
});

describe('the lighting check', () => {
  it('draws the routine and its problem, picks nothing for the person and checks only what they picked', async () => {
    const user = userEvent.setup();
    const { container, again } = show();
    expect(container.querySelector('[data-home-lighting="routine"]')).not.toBeNull();
    expect(container.querySelector('[data-home-lighting-facts]')).not.toBeNull();
    expect(container.querySelector('[data-home-lighting-problem="stale"]')).not.toBeNull();
    const choose = container.querySelector(`[data-home-lighting-choose="${OLD}"]`) as HTMLElement;
    expect((within(choose).getByRole('radio', { name: W.fix.keep }) as HTMLInputElement).checked).toBe(true);
    const check = screen.getByRole('button', { name: W.fix.check });
    expect((check as HTMLButtonElement).disabled).toBe(true);

    await user.click(within(choose).getByRole('radio', { name: 'Hall motion by the stairs' }));
    expect(acts.pick).toHaveBeenCalledWith(OLD, NEW);
    again({ picks: new Map([[OLD, NEW]]), canCheck: true });
    expect(
      (within(choose).getByRole('radio', { name: 'Hall motion by the stairs' }) as HTMLInputElement).checked,
    ).toBe(true);
    await user.click(screen.getByRole('button', { name: W.fix.check }));
    expect(acts.check).toHaveBeenCalledTimes(1);
    expect(acts.save).not.toHaveBeenCalled();
  });

  it('shows what a repair replaces and its switch, and saves only once its review lets it', async () => {
    const user = userEvent.setup();
    const { container, again } = show({
      phase: 'draft',
      repair: REPAIR,
      picks: new Map([[OLD, NEW]]),
      review: { state: 'reading', review: null, restarted: false },
    });
    const repair = container.querySelector('[data-home-lighting-repair]') as HTMLElement;
    // The review starts at its heading, so a screen reader hears where it is.
    expect(document.activeElement).toBe(within(repair).getByRole('heading', { name: W.repair.title }));
    expect(repair.querySelector(`[data-home-lighting-replaced="${OLD}>${NEW}"]`)).not.toBeNull();
    expect(repair.querySelector('[data-home-lighting-switch="off"]')).not.toBeNull();
    expect((screen.getByRole('button', { name: W.repair.save }) as HTMLButtonElement).disabled).toBe(true);

    again({ canSave: true, reviewed: 'c0ffee00c0ffee00c0ffee00c0ffee00' });
    await user.click(screen.getByRole('button', { name: W.repair.save }));
    expect(acts.save).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: W.repair.back }));
    expect(acts.back).toHaveBeenCalledTimes(1);
  });

  it('says why, as an alert, when Home refuses or the save got no answer', () => {
    const { container, again } = show({ phase: 'failed', routine: null, failure: 'notAllowed' });
    expect(container.querySelector('[data-home-lighting-failure="notAllowed"]')?.getAttribute('role')).toBe(
      'alert',
    );
    again({ phase: 'routine', routine: ROUTINE, failure: null, notice: { code: 'saveUnsure' } });
    expect(container.querySelector('[data-home-lighting-notice="saveUnsure"]')?.getAttribute('role')).toBe(
      'alert',
    );
  });

  it('lists why an automation is no lighting routine, with nothing to repair', () => {
    const { container } = show({
      phase: 'not_lighting',
      routine: null,
      gaps: { rule: RULE, gaps: [{ code: 'flow_step', route: 'R4', part: 'do', index: 1 }], gapsMore: 0 },
    });
    expect(container.querySelector('[data-home-lighting-gap="R4"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: W.fix.check })).toBeNull();
  });

  it('reads nothing for a member or a Home box below 2.32, and shows nothing', () => {
    const member = show({}, 'member');
    expect(member.container.querySelector('[data-home-lighting]')).toBeNull();
    expect(asked.at(-1)?.[2]).toBe(false);
    member.unmount();
    flow = { ...BASE, ...acts } as unknown as HomeLightingRepair;
    const older = render(
      <HomeLightingCheck app={APP} rule={RULE} role="owner" minor={31} locale="en" names={NAMES} />,
    );
    expect(older.container.querySelector('[data-home-lighting]')).toBeNull();
    expect(asked.at(-1)?.[2]).toBe(false);
  });

  it('Check again reads the routine again', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: W.card.again }));
    expect(acts.read).toHaveBeenCalledTimes(1);
  });
});

describe("Bring in's lights on movement", () => {
  const PAGE: LightingImports = {
    at: '2026-12-16T09:00:00+01:00',
    total: 2,
    joined: 1,
    routed: 0,
    stays: 1,
    items: [
      { original: 'lo_hallmotionaaaaaa', outcome: 'joined', rule: RULE, route: null, code: null },
      { original: null, outcome: 'stays', rule: null, route: null, code: 'shared_id' },
    ],
    next: 'p2',
  } as LightingImports;

  it('names each light, opens the automation it became and reads more on request', async () => {
    const user = userEvent.setup();
    const onOpenRule = vi.fn();
    const more = vi.fn();
    imports = { imports: { state: 'ready', imports: PAGE }, restarted: false, more, again: vi.fn() };
    const { container } = render(
      <HomeLightingImportsCard
        app={APP}
        role="admin"
        minor={32}
        locale="en"
        ruleName={() => null}
        onOpenRule={onOpenRule}
      />,
    );
    expect(container.querySelectorAll('[data-home-lighting-import]')).toHaveLength(2);
    expect(container.querySelector('[data-home-lighting-import="stays"]')?.textContent).toContain(
      W.imports.outcome.stays,
    );
    await user.click(
      screen.getByRole('button', { name: fillWords(W.imports.openNamed, { name: 'Hall motion light' }) }),
    );
    expect(onOpenRule).toHaveBeenCalledWith(RULE);
    await user.click(screen.getByRole('button', { name: W.imports.more }));
    expect(more).toHaveBeenCalledTimes(1);
  });

  it('reads nothing for a member', () => {
    imports = { imports: { state: 'idle' }, restarted: false, more: vi.fn(), again: vi.fn() };
    const { container } = render(
      <HomeLightingImportsCard
        app={APP}
        role="member"
        minor={32}
        locale="en"
        ruleName={() => null}
        onOpenRule={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-home-lighting-imports]')).toBeNull();
    expect(importsAsked.at(-1)?.[1]).toBe(false);
  });
});
