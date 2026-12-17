/**
 * Rule burst harness (dev only, served by Vite at `/visual/homeRuleBurst.html`). Draws a room's automations
 * (`RoomRules`) and an automation's page (`RulePage`) of `features/homeBox/HomeRules.tsx` with the app's providers and
 * styles over a stand-in Home box that keeps Willow Court's routines in memory (`homeRuleBurstWorld.ts`): rows and pages
 * as a Home box at 2.37 answers them, each with its burst, and a switch on refused for a routine over a limit, as the
 * Home box refuses it. The column is Home's own (HomeSection's page and body), so 390 and 1440 wide draw as the tab and
 * the page do.
 *
 *   /visual/homeRuleBurst.html?area=list&theme=dark&lang=nl
 *
 * Areas: `list` (an owner reads the porch's automations), `member` (the same for a member), `page` (an owner on the
 * porch welcome, switched on before the update), `pageOff` (an owner on the garden path lights, over one device's limit
 * in its undo part), `locked` (an owner on the front door scene, which can't be changed here) and `older` (a Home box at
 * 2.36, which names no burst).
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { homeBoxWords, homeRuleNames } from '@whombat/client/home-box';
import { parseHomeV2Output } from '@whombat/client/home-box/v2';
import type { HomeAppApi, HomeRole } from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient, useHomeRuleSwitch, useHomeRules } from '@whombat/client/home-box-app/react';
import { StrictMode, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/app/global.css';
import { Providers } from '../src/app/providers';
import { createAppServices } from '../src/app/services';
import { applyTheme, writeStoredTheme } from '../src/app/theme';
import { RoomRules, RulePage } from '../src/features/homeBox/HomeRules';
import styles from '../src/features/homeBox/HomeSection.module.css';
import { type HomeRulesHere, RulesContext } from '../src/features/homeBox/homeRulesContext';
import { useWebI18n } from '../src/i18n/provider';
import { useLocaleWords } from '../src/i18n/words';
import { DOOR, PATH, PORCH, ROOM, ROOMS, SCENES, willowCourt } from './homeRuleBurstWorld';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const area = params.get('area') ?? 'list';
writeStoredTheme(theme);
applyTheme(theme);

const SETUP: Record<string, { minor: number; role: HomeRole; page: string | null }> = {
  list: { minor: 37, role: 'owner', page: null },
  member: { minor: 37, role: 'member', page: null },
  page: { minor: 37, role: 'owner', page: PORCH },
  pageOff: { minor: 37, role: 'owner', page: PATH },
  locked: { minor: 37, role: 'owner', page: DOOR },
  older: { minor: 36, role: 'owner', page: null },
};
const setup = SETUP[area] ?? (SETUP.list as (typeof SETUP)[string]);

/** The review a switch on or the page's card reads: one write per lamp the routine sets, accepted. */
function review(rule: string, sets: readonly string[]) {
  const scene = SCENES[rule];
  const writes = rule === PATH ? ['path-bank.brightness-1', ...sets] : sets;
  const effects = writes.map((value, step) => ({
    order: step + (scene ? 1 : 0),
    path: scene ? `actions[0].scene[${step}]` : `actions[${step}]`,
    when: rule === PATH && step > 0 ? [{ at: 'actions[0]', guard: 'until', index: null }] : [],
    issue: null,
    kind: 'write',
    operation: 'brightness',
    terms: { privilege: 'everyday', retry: 'same_value', feedback: 'reading', unit: '%' },
    device: value.slice(0, value.lastIndexOf('.')),
    value,
    inScene: scene ? { scene, step } : null,
  }));
  const steps = scene
    ? [{ order: 0, path: 'actions[0]', when: [], issue: null, kind: 'scene', scene }, ...effects]
    : effects;
  return {
    status: 'review',
    review: {
      of: { of: 'rule', rule },
      at: new Date().toISOString(),
      catalogue: 2,
      digest: 'b1c4b1c4b1c4b1c4b1c4b1c4b1c4b1c4',
      complete: true,
      accepts: true,
      counts: {
        effects: steps.length,
        writes: writes.length,
        scenes: scene ? 1 : 0,
        quiet: 0,
        waits: 0,
        other: 0,
        issues: 0,
        blocking: 0,
      },
      partialScenes: [],
      partialScenesMore: 0,
      held: null,
      grant: {
        catalogue: 2,
        digest: 'c0c0a0b0c0d0e0f00102030405060708',
        operations: [{ operation: 'brightness', digest: '0a0b0c0d0e0f00112233445566778899' }],
      },
      from: 0,
      effects: steps,
      next: null,
    },
  };
}

/**
 * The stand-in Home box: Willow Court's routines, their pages (with no runs yet), the switch and the review, as the
 * Home box answers an owner or member. Anything else is turned away as a Home box turns away a call it doesn't know.
 */
function standIn(): HomeAppApi {
  const world = willowCourt({ bursts: setup.minor >= 37 });
  const refuse = (error: Record<string, unknown>) => Object.assign(new Error(String(error.code)), error);
  const call = async (name: string, input: Record<string, unknown>) => {
    // A short wait, so what reads shows for a moment as it does on a real Home box.
    await new Promise((r) => setTimeout(r, 60));
    switch (name) {
      case 'rules': {
        const rows = world.rows();
        return { rules: rows, total: rows.length, next: null };
      }
      case 'rule': {
        const detail = world.detail(input.rule);
        if (!detail) throw refuse({ code: 'not_found' });
        return detail;
      }
      case 'rules.runs':
        return { runs: [], next: null };
      case 'rules.switch': {
        const out = world.switch(input.rule, input.on === true);
        if (out.error) throw refuse(out.error);
        return out.row;
      }
      case 'rules.operations': {
        const of = input.of as { rule?: string } | undefined;
        const detail = world.detail(of?.rule);
        if (!detail) return { status: 'refused', why: 'not_found' };
        return review(detail.rule, detail.sets);
      }
      case 'scenes':
        return { scenes: [], next: null };
      default:
        throw refuse({ code: 'unknown_call' });
    }
  };
  return {
    call: async (name, input) =>
      parseHomeV2Output(name, { ok: true, output: await call(name, input as Record<string, unknown>) }),
    reviewSession: () => () => true,
  };
}

function Page() {
  const { language } = useWebI18n();
  const w = useLocaleWords(homeBoxWords);
  const [app] = useState(standIn);
  const may = setup.role !== 'member';
  const switching = useHomeRuleSwitch(app, { reviews: may && setup.minor >= 28 });
  const rules = useHomeRules(app);
  const r = useMemo<HomeRulesHere>(
    () => ({
      app,
      base: '/homebox/harness',
      role: setup.role,
      minor: setup.minor,
      may,
      home: 'Willow Court',
      o: { locale: language, timeZone: 'Europe/Amsterdam', names: homeRuleNames([], ROOMS), agent: null },
      roomOrder: ROOMS.map((room) => room.id),
      rooms: ROOMS,
      devices: [],
      rules,
      switching,
    }),
    [app, language, may, rules, switching],
  );
  return (
    <div className={styles.scroll} data-home-rule-burst-area={area}>
      <div className={styles.page}>
        <RulesContext.Provider value={r}>
          {setup.page ? (
            <RulePage rule={setup.page} w={w} banner={null} />
          ) : (
            <div className={styles.body}>
              <RoomRules room={ROOM} />
            </div>
          )}
        </RulesContext.Provider>
      </div>
    </div>
  );
}

function Tab() {
  const [client] = useState(() => makeHomeBoxQueryClient());
  return (
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>
  );
}

function Harness() {
  const [services] = useState(() => createAppServices({ fixtures: true }));
  const [router] = useState(() =>
    createRouter({
      routeTree: createRootRoute({ component: Tab }),
      history: createMemoryHistory({ initialEntries: ['/'] }),
      notFoundMode: 'root',
    }),
  );
  return (
    <Providers services={services}>
      <RouterProvider router={router} />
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
