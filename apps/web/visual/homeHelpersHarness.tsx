/**
 * Home helpers harness (dev only, served by Vite at `/visual/homeHelpers.html`). Draws the Automations tab's helper
 * cards (`features/homeBox/HomeWorkshopHelpers.tsx`) with the app's providers and styles over a stand-in Home box that
 * keeps its helpers in memory, so counters, numbers without a unit and what Bring in did are on one page with
 * controlled data, and the buttons work: counting, setting, a new helper's form, the Bring in filter and Change.
 * Willow Row and everything in it are invented. The column is Home's own (HomeSection's page and body), so 390 and
 * 1440 wide draw as the tab does.
 *
 *   /visual/homeHelpers.html?area=helpers&theme=dark&lang=nl     one area: helpers, admin, offline, older, empty
 *
 * `helpers` is an owner on a Home box at 2.29, `admin` the same for an admin, `offline` the session away, `older` a
 * Home box at 2.28 (the workshop as it was: no counters, no Bring in card) and `empty` a home Bring in never ran on.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import type {
  HomeAppApi,
  HomeRole,
  ImportedHelperRow,
  ImportedHelpersSummary,
  RulesHelperRow,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/app/global.css';
import { Providers } from '../src/app/providers';
import { createAppServices } from '../src/app/services';
import { applyTheme, writeStoredTheme } from '../src/app/theme';
import styles from '../src/features/homeBox/HomeSection.module.css';
import { HomeWorkshopHelpersPanel } from '../src/features/homeBox/HomeWorkshopHelpers';
import { useWebI18n } from '../src/i18n/provider';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const area = params.get('area') ?? 'helpers';
writeStoredTheme(theme);
applyTheme(theme);

/* Willow Row, an invented home ------------------------------------------------------------------------------------ */

const RULES = [
  { rule: 'hr_hallmotionaaaaaa', name: 'Hall light on movement' },
  { rule: 'hr_guestheatingaaaa', name: 'Warm the guest room' },
  { rule: 'hr_pumpwarningaaaaa', name: 'Tell me when the pump runs dry' },
  { rule: 'hr_nightlightsaaaaa', name: 'Lights down at night' },
];
const [HALL, GUEST_HEAT, PUMP, NIGHT_LIGHTS] = RULES.map((r) => r.rule) as [string, string, string, string];

const row = {
  text: null,
  endsAt: null,
  usedBy: [] as string[],
  usedByMore: 0,
  problem: null,
  imported: null,
};

const HELPERS: RulesHelperRow[] = [
  {
    ...row,
    helper: 'guests-tonight',
    value: 'helper.guests-tonight',
    name: 'Guests tonight',
    spec: { kind: 'counter', min: 0, max: 12, step: 1, initial: 0, restore: true },
    reading: { kind: 'count', value: 3 },
    usedBy: [GUEST_HEAT],
    revision: 5,
  },
  {
    ...row,
    helper: 'doorbell-rings',
    value: 'helper.doorbell-rings',
    name: 'Doorbell rings today',
    spec: { kind: 'counter', min: 0, max: 1000, step: 1, initial: 0, restore: false },
    reading: { kind: 'count', value: 0 },
    revision: 2,
    imported: 'ih_doorbellringsaaa',
  },
  {
    ...row,
    helper: 'pump-level',
    value: 'helper.pump-level',
    name: 'Rain barrel pump level',
    spec: { kind: 'number', range: { min: 0, max: 10, step: 0.5, unit: null }, initial: 5 },
    reading: { kind: 'amount', value: 4.5 },
    usedBy: [PUMP],
    revision: 4,
  },
  {
    ...row,
    helper: 'night-mode',
    value: 'helper.night-mode',
    name: 'Night mode',
    spec: { kind: 'toggle', initial: null },
    reading: { kind: 'on', on: false },
    usedBy: [HALL, NIGHT_LIGHTS],
    revision: 3,
    imported: 'ih_nightmodeaaaaaaa',
  },
];

const AT = '2026-12-16T09:12:00+01:00';
const made = { rules: [] as string[], rulesMore: 0, behind: 0, takeover: null, refused: null, at: AT };
const IMPORTED: ImportedHelperRow[] = [
  {
    ...made,
    ref: 'ih_gatecodeaaaaaaaa',
    name: 'Gate code',
    kind: 'text',
    word: null,
    outcome: 'refused',
    usable: false,
    refused: 'text_hidden',
    behind: 1,
    revision: null,
  },
  {
    ...made,
    ref: 'ih_heatingschedulea',
    name: 'Heating schedule',
    kind: 'schedule',
    word: 'heating-schedule',
    outcome: 'refused',
    usable: false,
    refused: 'zone_differs',
    behind: 2,
    revision: null,
  },
  {
    ...made,
    ref: 'ih_guestmodeaaaaaaa',
    name: 'Guest mode',
    kind: 'toggle',
    word: 'guests-tonight',
    outcome: 'word_taken',
    usable: false,
    behind: 1,
    revision: null,
  },
  {
    ...made,
    ref: 'ih_nightmodeaaaaaaa',
    name: 'Night mode',
    kind: 'toggle',
    word: 'night-mode',
    outcome: 'kept_owner_edit',
    usable: true,
    takeover: 'no_writer',
    rules: [HALL, NIGHT_LIGHTS],
    revision: 3,
  },
  {
    ...made,
    ref: 'ih_pumplevelaaaaaaa',
    name: 'Rain barrel pump level',
    kind: 'number',
    word: 'pump-level',
    outcome: 'kept_live',
    usable: false,
    takeover: 'needs_changed',
    rules: [PUMP],
    behind: 1,
    revision: 4,
  },
  {
    ...made,
    ref: 'ih_doorbellringsaaa',
    name: 'Doorbell rings today',
    kind: 'counter',
    word: 'doorbell-rings',
    outcome: 'installed',
    usable: true,
    revision: 2,
  },
  {
    ...made,
    ref: 'ih_kettlecountaaaaa',
    name: 'Kettle boils',
    kind: 'counter',
    word: null,
    outcome: 'with_rules',
    usable: true,
    revision: null,
  },
  {
    ...made,
    ref: 'ih_awaymodeaaaaaaaa',
    name: 'Away mode',
    kind: 'toggle',
    word: 'away-mode',
    outcome: 'unchanged',
    usable: true,
    revision: 1,
  },
];

function summaryOf(rows: readonly ImportedHelperRow[]): ImportedHelpersSummary {
  const outcomes: ImportedHelpersSummary['outcomes'] = {
    installed: 0,
    updated: 0,
    unchanged: 0,
    with_rules: 0,
    kept_owner_edit: 0,
    kept_live: 0,
    word_taken: 0,
    refused: 0,
  };
  for (const r of rows) outcomes[r.outcome] += 1;
  return {
    at: rows.length ? AT : null,
    record: 'ok',
    outcomes,
    attention: rows.filter(needsYou).length,
  };
}

const needsYou = (r: ImportedHelperRow) => !r.usable || r.takeover !== null;
/** Few to a page, so Show more is drawn too. */
const PAGE = 6;

/**
 * A Home box in memory: answers the reads the cards make and keeps what is set, saved and removed, the way the Home
 * box's own call would answer an owner. Anything else is refused as it would be.
 */
function standIn(minor: number, imported: readonly ImportedHelperRow[]): HomeAppApi {
  let helpers = HELPERS.map((h) => ({ ...h }));
  let undos = 0;
  const workshopRow = (h: RulesHelperRow) =>
    Object.fromEntries(Object.entries(h).filter(([k]) => k !== 'imported'));
  const refused = (why: string) => ({ status: 'refused', why, usedBy: [] });
  const call = async (name: string, input: Record<string, unknown>) => {
    if (name === 'rules') return { rules: RULES, total: RULES.length, next: null };
    if (name !== 'rules.workshop' && name !== 'rules.helpers') return refused('not_editable');
    if (name === 'rules.helpers' && minor < 29) return refused('not_editable');
    switch (input.action) {
      case 'sources':
        return { status: 'sources', sources: [], next: null };
      case 'helpers': {
        // The workshop of 2.21 never names counters or numbers without a unit.
        const shown =
          name === 'rules.helpers'
            ? helpers
            : helpers
                .filter(
                  (h) =>
                    h.spec.kind !== 'counter' && !(h.spec.kind === 'number' && h.spec.range.unit === null),
                )
                .map(workshopRow);
        return { status: 'helpers', helpers: shown, next: null };
      }
      case 'imported': {
        const all = input.attention ? imported.filter(needsYou) : imported;
        const from = typeof input.after === 'string' ? Number(input.after.slice(1)) : 0;
        const rows = all.slice(from, from + PAGE);
        const next = from + PAGE < all.length ? `p${from + PAGE}` : null;
        return { status: 'imported', summary: summaryOf(imported), rows, next };
      }
      case 'helper.set': {
        const at = helpers.findIndex((h) => h.helper === input.helper);
        const old = helpers[at];
        if (!old) return refused('unknown_helper');
        const to = input.to as {
          kind: string;
          on?: boolean;
          value?: number;
          change?: { do: string; value?: number };
        };
        const was = old.reading;
        let reading: RulesHelperRow['reading'] = was;
        if (old.spec.kind === 'counter' && to.change && was?.kind === 'count') {
          const { min, max, step, initial } = old.spec;
          const now = was.value;
          const value =
            to.change.do === 'increment'
              ? now + step
              : to.change.do === 'decrement'
                ? now - step
                : to.change.do === 'reset'
                  ? initial
                  : (to.change.value ?? now);
          if (value < min || value > max) return refused('not_editable');
          reading = { kind: 'count', value };
        } else if (old.spec.kind === 'toggle' && typeof to.on === 'boolean')
          reading = { kind: 'on', on: to.on };
        else if (old.spec.kind === 'number' && typeof to.value === 'number')
          reading = old.spec.range.unit === null ? { kind: 'amount', value: to.value } : was;
        const next = { ...old, reading };
        helpers = helpers.with(at, next);
        return { status: 'helper', helper: next, request: input.request, again: false };
      }
      case 'helper.save':
      case 'helper.remove':
        if (input.action === 'helper.remove') helpers = helpers.filter((h) => h.helper !== input.helper);
        undos += 1;
        return {
          status: 'saved',
          saved: { what: 'helper', helper: String(input.helper) },
          undo: `un_harness_${String(undos).padStart(4, '0')}`,
          undoUntil: '2099-01-01T12:30:00+01:00',
        };
      case 'undo':
        return { status: 'undone' };
      default:
        return refused('not_editable');
    }
  };
  return { call: call as HomeAppApi['call'] };
}

const SETUP: Record<
  string,
  { minor: number; role: HomeRole; offline: boolean; imported: ImportedHelperRow[] }
> = {
  helpers: { minor: 29, role: 'owner', offline: false, imported: IMPORTED },
  admin: { minor: 29, role: 'admin', offline: false, imported: IMPORTED },
  offline: { minor: 29, role: 'owner', offline: true, imported: IMPORTED },
  older: { minor: 28, role: 'owner', offline: false, imported: [] },
  empty: { minor: 29, role: 'owner', offline: false, imported: [] },
};
const setup = SETUP[area] ?? (SETUP.helpers as (typeof SETUP)[string]);

function Tab() {
  const { language } = useWebI18n();
  const [app] = useState(() => standIn(setup.minor, setup.imported));
  const [client] = useState(() => makeHomeBoxQueryClient());
  return (
    <QueryClientProvider client={client}>
      <div className={styles.scroll} data-home-helpers-area={area}>
        <div className={styles.page}>
          <div className={styles.body}>
            <HomeWorkshopHelpersPanel
              app={app}
              locale={language}
              role={setup.role}
              minor={setup.minor}
              offline={setup.offline}
              timeZone="Europe/Amsterdam"
            />
          </div>
        </div>
      </div>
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
