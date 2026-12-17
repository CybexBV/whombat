/**
 * Lighting repair harness (dev only, served by Vite at `/visual/homeLightingRepair.html`). Draws an automation's
 * lighting check (`features/homeBox/HomeLightingRepair.tsx`) and the switch-over page's card of Bring in's lights on
 * movement with the app's providers and styles, over a stand-in Home box that keeps one routine in memory: its sensor
 * went quiet, a repair swaps in the one by the stairs, its review is read whole and Save keeps the automation's switch.
 * Birch Lane and everything in it are invented. The column is Home's own (HomeSection's page and body), so 390 and 1440
 * wide draw as the automation page does.
 *
 *   /visual/homeLightingRepair.html?area=routine&theme=dark&lang=nl
 *
 * Areas: `routine` (an owner on a Home box at 2.32), `admin` (the same for an admin), `notLighting` (an automation Home
 * doesn't read as a routine), `offline` (the session away), `member` (a member: nothing shows), `older` (a Home box at
 * 2.31: nothing shows) and `empty` (a home Bring in never read lights on movement in).
 */
import { QueryClientProvider } from '@tanstack/react-query';
import {
  type HomeAppApi,
  type HomeRole,
  homeLightingNames,
  homeLightingRenamed,
  type LightingImports,
  type LightingReplace,
  type LightingRoutine,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/app/global.css';
import { Providers } from '../src/app/providers';
import { createAppServices } from '../src/app/services';
import { applyTheme, writeStoredTheme } from '../src/app/theme';
import { HomeLightingCheck, HomeLightingImportsCard } from '../src/features/homeBox/HomeLightingRepair';
import styles from '../src/features/homeBox/HomeSection.module.css';
import { useWebI18n } from '../src/i18n/provider';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const area = params.get('area') ?? 'routine';
writeStoredTheme(theme);
applyTheme(theme);

/* Birch Lane, an invented home ------------------------------------------------------------------------------------ */

const HALL = 'hr_birchhallnightaa';
const PORCH = 'hr_birchporchlighta';
const SHED = 'hr_birchshedbuttona';
const OLD = 'hall-motion.presence';
const NEW = 'stairs-motion.presence';
const OTHER = 'porch-motion.presence';

const RULES = [
  { rule: HALL, name: 'Hall light at night', kind: 'steps' },
  { rule: PORCH, name: 'Porch light on arrival', kind: 'steps' },
  { rule: SHED, name: 'Shed button', kind: 'steps' },
];

const VALUES: Record<string, { name: string; device: string }> = {
  [OLD]: { name: 'Presence', device: 'Hall motion' },
  [NEW]: { name: 'Presence', device: 'Stairs motion' },
  [OTHER]: { name: 'Presence', device: 'Porch motion' },
  'hall-lux.illuminance': { name: 'Light level', device: 'Hall light sensor' },
  'hall-lamp.brightness': { name: 'Brightness', device: 'Hall lamp' },
};
const NAMES = homeLightingNames(
  { value: (id) => VALUES[id] ?? null, device: () => null },
  [],
  RULES.map(({ rule, name }) => ({ rule, name })),
);

const BODY = {
  kind: 'steps',
  when: [{ on: 'value', value: OLD, test: { is: 'present', present: true } }],
  onlyIf: [
    { if: 'value', value: 'hall-lux.illuminance', test: { is: 'below', than: 25 } },
    { if: 'time', from: '00:00', to: '24:00', months: [1, 2, 3, 10, 11, 12] },
  ],
  do: [
    { do: 'set', device: 'hall-lamp', control: 'brightness', value: 55, transitionMs: 1500, minLevel: 10 },
  ],
  until: {
    when: { on: 'value', value: OLD, test: { is: 'present', present: false }, for: 180 },
    do: [{ do: 'set', device: 'hall-lamp', control: 'brightness', value: 0, transitionMs: 3000 }],
  },
};

function routineOf(motion: string, digest: string, stale: boolean): LightingRoutine {
  return {
    kind: 'occupancy',
    rule: HALL,
    name: 'Hall light at night',
    on: true,
    room: 'hall',
    guards: [
      { kind: 'level', value: 'hall-lux.illuminance', test: 'below', than: 25 },
      { kind: 'season', months: [1, 2, 3, 10, 11, 12] },
    ],
    hold: { seconds: 900, scope: 'device' },
    problems: stale
      ? [
          {
            slot: 'occupancy',
            value: motion,
            scene: null,
            why: 'stale',
            route: null,
            option: null,
            candidates: [
              { value: NEW, name: 'Stairs motion' },
              { value: OTHER, name: 'Porch motion' },
            ],
            candidatesMore: 0,
          },
          {
            slot: 'light',
            value: 'hall-lamp.brightness',
            scene: null,
            why: 'option',
            route: 'D1',
            option: 'min_level',
            candidates: [],
            candidatesMore: 0,
          },
        ]
      : [],
    problemsMore: 0,
    digest,
    occupancy: [motion],
    quietOn: [motion],
    quietSeconds: 180,
    onSteps: [{ kind: 'set', value: 'hall-lamp.brightness', transitionMs: 1500, minLevel: 10 }],
    offSteps: [{ kind: 'set', value: 'hall-lamp.brightness', transitionMs: 3000, minLevel: null }],
  } as LightingRoutine;
}

const IMPORTS: LightingImports = {
  at: '2026-12-15T10:20:00+01:00',
  total: 3,
  joined: 1,
  routed: 1,
  stays: 1,
  items: [
    { original: 'lo_birchhallmotiona', outcome: 'joined', rule: HALL, route: null, code: null },
    { original: 'lo_birchgaragemotio', outcome: 'routed', rule: null, route: 'R3', code: 'run_mode' },
    { original: 'lo_birchcellarmotio', outcome: 'stays', rule: null, route: null, code: 'shared_id' },
  ],
  next: null,
} as LightingImports;

const ORIGINALS: Record<string, string> = {
  lo_birchhallmotiona: 'Hall motion light',
  lo_birchgaragemotio: 'Garage light on movement',
  lo_birchcellarmotio: 'Cellar light on movement',
};

const DIGEST_OLD = '5d1c9e0b7a3f2e48c6b1d07f9e2a3c41';
const DIGEST_NEW = '8e3a1f60b2c4d7e95a0b1c2d3e4f5a6b';

/**
 * A Home box in memory: answers what the cards read as the Home box would answer an owner or admin, checks a repair's
 * digest and choices again, reviews the draft whole and keeps what Save saves. Anything else is refused as it would be.
 */
function standIn(options: {
  notLighting: boolean;
  offline: boolean;
  imports: LightingImports | null;
}): HomeAppApi {
  let body: unknown = BODY;
  let routine = routineOf(OLD, DIGEST_OLD, true);
  let draft: { body: unknown; until: string } | null = null;
  const refused = (why: string, value: string | null = null, digest: string | null = null) => ({
    status: 'refused',
    why,
    rule: HALL,
    value,
    digest,
  });
  const detail = () => ({
    rule: HALL,
    name: 'Hall light at night',
    on: true,
    body,
    takesOver: [],
    rooms: ['hall'],
    says: 'When someone moves in the hall after dark, the hall lamp fades up.',
  });
  const lighting = (input: Record<string, unknown>) => {
    switch (input.action) {
      case 'routine':
        if (options.notLighting || input.rule === SHED)
          return {
            status: 'not_lighting',
            rule: input.rule,
            gaps: [
              { code: 'flow_step', route: 'R4', part: 'do', index: 1 },
              { code: 'run_mode', route: 'R3', part: 'when', index: null },
            ],
            gapsMore: 0,
          };
        return { status: 'routine', routine };
      case 'compare':
        if (input.a === SHED) return { status: 'not_lighting', rule: SHED, gaps: [], gapsMore: 0 };
        return { status: 'compare', a: input.a, b: input.b, same: false, differences: ['hold', 'onSteps'] };
      case 'repair': {
        if (input.seen !== routine.digest) return refused('changed', null, routine.digest);
        const replace = input.replace as LightingReplace[];
        for (const r of replace) {
          const offered = routine.problems.some(
            (p) => p.value === r.from && p.candidates.some((c) => c.value === r.to),
          );
          if (!offered) return refused('not_candidate', r.to);
        }
        const until = new Date(Date.now() + 10 * 60_000).toISOString();
        draft = { body: homeLightingRenamed(body, replace), until };
        const to = replace[0]?.to ?? NEW;
        return {
          status: 'repair',
          rule: HALL,
          draft: {
            draft: 'hd_birchhallrepaira',
            rule: HALL,
            name: 'Hall light at night',
            says: 'When someone moves on the stairs after dark, the hall lamp fades up.',
            body: draft.body,
            rooms: ['hall'],
            sets: ['hall-lamp.brightness'],
            takesOver: [],
            willBe: 'on',
            by: { who: 'person', name: 'Robin Example' },
            until,
          },
          replaced: replace,
          routine: { ...routineOf(to, DIGEST_NEW, false), problems: [] },
          differences: [],
        };
      }
      case 'imports':
        return { status: 'imports', imports: options.imports };
      default:
        return refused('not_found');
    }
  };
  const write = (order: number) => ({
    order,
    path: order === 0 ? 'actions[0]' : 'actions[1].actions[0]',
    when: order === 0 ? [] : [{ at: 'actions[1]', guard: 'until' }],
    issue: null,
    kind: 'write',
    operation: 'brightness',
    terms: { privilege: 'everyday', retry: 'same_value', feedback: 'reading', unit: '%' },
    device: 'hall-lamp',
    value: 'hall-lamp.brightness',
    inScene: null,
  });
  const review = () => ({
    status: 'review',
    review: {
      of: { of: 'draft', draft: 'hd_birchhallrepaira' },
      at: new Date().toISOString(),
      catalogue: 2,
      digest: 'b1c4b1c4b1c4b1c4b1c4b1c4b1c4b1c4',
      complete: true,
      accepts: true,
      counts: { effects: 2, writes: 2, scenes: 0, quiet: 0, waits: 0, other: 0, issues: 0, blocking: 0 },
      partialScenes: [],
      partialScenesMore: 0,
      held: null,
      grant: {
        catalogue: 2,
        digest: 'c0c0a0b0c0d0e0f00102030405060708',
        operations: [{ operation: 'brightness', digest: '0a0b0c0d0e0f00112233445566778899' }],
      },
      from: 0,
      effects: [write(0), write(1)],
      next: null,
    },
  });
  const unreachable = () =>
    Object.assign(new Error('unreachable'), { code: 'unreachable', since: new Date().toISOString() });
  const call = async (name: string, input: Record<string, unknown>) => {
    // A short wait, so what reads shows for a moment as it does on a real Home box.
    await new Promise((r) => setTimeout(r, 120));
    switch (name) {
      case 'rules.lighting':
        return lighting(input);
      case 'rule':
        return detail();
      case 'rules':
        return { rules: RULES, total: RULES.length, next: null };
      case 'rules.operations':
        return review();
      case 'rules.save':
        if (!draft) return refused('not_found');
        body = draft.body;
        draft = null;
        routine = routineOf(NEW, DIGEST_NEW, false);
        return detail();
      case 'migration.ledger': {
        const original = String(input.original ?? '');
        const named = ORIGINALS[original];
        if (!named) return { status: 'refused', why: 'not_found', revision: 1 };
        return { status: 'original', original: { original, name: named } };
      }
      default:
        throw unreachable();
    }
  };
  return {
    call: call as HomeAppApi['call'],
    // The session as the cards see it: away from the start in `offline`.
    reviewSession: () => (options.offline ? null : () => true),
  };
}

const SETUP: Record<
  string,
  { minor: number; role: HomeRole; notLighting: boolean; offline: boolean; imports: LightingImports | null }
> = {
  routine: { minor: 32, role: 'owner', notLighting: false, offline: false, imports: IMPORTS },
  admin: { minor: 32, role: 'admin', notLighting: false, offline: false, imports: IMPORTS },
  notLighting: { minor: 32, role: 'owner', notLighting: true, offline: false, imports: IMPORTS },
  offline: { minor: 32, role: 'owner', notLighting: false, offline: true, imports: IMPORTS },
  member: { minor: 32, role: 'member', notLighting: false, offline: false, imports: IMPORTS },
  older: { minor: 31, role: 'owner', notLighting: false, offline: false, imports: IMPORTS },
  empty: { minor: 32, role: 'owner', notLighting: false, offline: false, imports: null },
};
const setup = SETUP[area] ?? (SETUP.routine as (typeof SETUP)[string]);

function Page() {
  const { language } = useWebI18n();
  const [app] = useState(() => standIn(setup));
  const [client] = useState(() => makeHomeBoxQueryClient());
  const [opened, setOpened] = useState<string | null>(null);
  return (
    <QueryClientProvider client={client}>
      <div
        className={styles.scroll}
        data-home-lighting-area={area}
        data-home-lighting-opened={opened ?? undefined}
      >
        <div className={styles.page}>
          <div className={styles.body}>
            <HomeLightingCheck
              app={app}
              rule={HALL}
              role={setup.role}
              minor={setup.minor}
              locale={language}
              timeZone="Europe/Amsterdam"
              names={NAMES}
              operationNames={{
                device: (id) => (id === 'hall-lamp' ? 'Hall lamp' : null),
                scene: () => null,
                rule: (id) => RULES.find((r) => r.rule === id)?.name ?? null,
              }}
              others={RULES.filter((r) => r.rule !== HALL).map(({ rule, name }) => ({ rule, name }))}
              onOpenRule={setOpened}
            />
            <HomeLightingImportsCard
              app={app}
              role={setup.role}
              minor={setup.minor}
              locale={language}
              ruleName={(id) => RULES.find((r) => r.rule === id)?.name ?? null}
              onOpenRule={setOpened}
            />
          </div>
        </div>
      </div>
    </QueryClientProvider>
  );
}

function Harness() {
  const [services] = useState(() => createAppServices({ fixtures: true }));
  return (
    <Providers services={services}>
      <Page />
    </Providers>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');
createRoot(root).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
);
