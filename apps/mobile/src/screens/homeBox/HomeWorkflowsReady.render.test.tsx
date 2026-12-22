/**
 * Climate by room (Home API 2.57) and watering by place (2.58) on the phone, drawn in the light and the dark theme over
 * the apps' own made-up Home box: the page says that it rehearses and what Home would do; stopping all watering is one
 * press for everyone, also when nothing else could be read; a room is made warmer for a while; a check is walked through
 * at the equipment while Home only watches; a missing release is nobody's to clear and offers no switch; a setup starts
 * from what Home found and is chosen by name; below those minors nothing of it shows. Dutch too.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import {
  type HomeAppApi,
  type HomeRole,
  homeWorkflowReadyWords,
  homeWorkflowsWords,
  type WorkflowKind,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { HomeWorkflowsPlace } from '../../homeBoxApp/workflowsHere';
import { memoryStore, STORAGE_KEYS } from '../../lib/kv';
import { renderOnPhone } from '../../test/render';
import { ThemeProvider } from '../../theme/theme';
import { HomeWorkflows, HomeWorkflowsCard } from './HomeWorkflows';

const navigate = vi.hoisted(() => vi.fn());
vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/place', () => ({ PlaceState: () => null }));
vi.mock('../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate, goBack: vi.fn(), push: vi.fn(), canGoBack: () => true }),
}));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const W = homeWorkflowsWords('en');
const R = homeWorkflowReadyWords('en');
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Call = (name: string, input: Record<string, unknown>) => Promise<unknown>;
type Theme = 'light' | 'dark';

function home(
  o: {
    role?: HomeRole;
    route?: string;
    minor?: number;
    lang?: 'en' | 'nl';
    only?: (name: string) => boolean;
  } = {},
) {
  const { role = 'owner', route = 'home_network', minor = 60, lang = 'en' } = o;
  const { session } = createFakeHomeApp({ as: role, minor, lang, route: 'home_network' });
  const sent: { name: string; input: Record<string, unknown> }[] = [];
  const call: Call = async (name, input) => {
    sent.push({ name, input });
    if (o.only && !o.only(name)) throw new Error('nothing comes');
    return (session.call as unknown as Call)(name, input);
  };
  const place = {
    app: { call: call as HomeAppApi['call'] },
    box: 'hb_fern',
    version: { major: 2, minor },
    role,
    route,
    connected: true,
    session: `${role}|${route}`,
  } as HomeWorkflowsPlace;
  return {
    place,
    controls: () => sent.filter((s) => s.name === 'workflows.control').map((s) => s.input),
    sent,
  };
}

async function draw(theme: Theme, place: HomeWorkflowsPlace, kind: WorkflowKind | 'card', locale = 'en') {
  const o = { locale, timeZone: 'Europe/Amsterdam' };
  return renderOnPhone(
    <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: theme })}>
      <QueryClientProvider client={makeHomeBoxQueryClient()}>
        {kind === 'card' ? (
          <HomeWorkflowsCard place={place} o={o} onOpen={() => {}} />
        ) : (
          <HomeWorkflows place={place} o={o} kind={kind} onKind={() => {}} />
        )}
      </QueryClientProvider>
    </ThemeProvider>,
  );
}

async function until(screen: Drawn, check: () => boolean, ms = 6000) {
  for (let waited = 0; waited < ms && !check(); waited += 25) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await screen.settle();
  }
  if (!check()) throw new Error(`still waiting: ${screen.texts().join(' | ')}`);
}

const buttons = (screen: Drawn, role = 'button') =>
  screen.all('Pressable').filter((n) => n.props.accessibilityRole === role);
const find = (screen: Drawn, label: string | RegExp, role = 'button') =>
  buttons(screen, role).find((n) => {
    const said = String(n.props.accessibilityLabel ?? '');
    return typeof label === 'string' ? said === label : label.test(said);
  });
async function press(screen: Drawn, label: string | RegExp, role = 'button') {
  await until(screen, () => !!find(screen, label, role) && !find(screen, label, role)?.props.disabled);
  await act(async () => {
    find(screen, label, role)?.props.onPress?.({});
  });
  await screen.settle();
}
const has = (screen: Drawn, text: string) => screen.texts().some((t) => t.includes(text));

describe.each<Theme>(['light', 'dark'])('climate and water from 2.57 and 2.58 on the phone, %s', (theme) => {
  it('starts with the rooms and what Home would do, and makes one warmer for a while', async () => {
    const { place, controls } = home();
    const screen = await draw(theme, place, 'climate');
    try {
      await until(screen, () => has(screen, R.rooms.would.heats));
      expect(has(screen, R.banner.climate)).toBe(true);
      expect(has(screen, R.rooms.does.heats)).toBe(false);
      await press(screen, `${R.rooms.onThermostat} · Living room`);
      expect(navigate).toHaveBeenLastCalledWith(
        'HomeDevice',
        expect.objectContaining({ device: 'living-thermostat', homeBox: 'hb_fern' }),
      );
      await press(screen, R.rooms.changeOf.replace('{room}', 'Study'));
      expect(has(screen, R.rooms.simulatedLine)).toBe(true);
      await press(screen, R.rooms.warmer);
      await press(screen, R.rooms.save);
      await until(screen, () => controls().length === 1);
      expect(controls()[0]).toMatchObject({ action: 'climate.target', zone: 'study', minutes: 120 });
    } finally {
      await screen.unmount();
    }
  });

  it('walks through a check at the equipment and never sends a control', async () => {
    const { place, sent, controls } = home();
    const screen = await draw(theme, place, 'climate');
    try {
      await press(screen, /^Heat pump, 0 \/ 2/);
      const label = `${R.checks.start} · ${R.checks.name.own_protection}: Heat pump`;
      await press(screen, label);
      await until(screen, () => has(screen, R.checks.steps.own_protection.high_limit));
      await press(screen, R.checks.yes);
      await until(screen, () => has(screen, R.checks.steps.own_protection.high_limit_set));
      await press(screen, R.checks.next);
      expect(has(screen, R.checks.valueWrong)).toBe(true);
      await press(screen, R.checks.leave);
      await until(screen, () => sent.some((s) => s.input.action === 'leave'));
      expect(controls()).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });

  it('says a missing release as nobody’s to clear, with no switch', async () => {
    const { place } = home();
    const screen = await draw(theme, place, 'water');
    try {
      await until(screen, () => has(screen, R.live.release));
      expect(find(screen, R.live.goOf.water)).toBeUndefined();
      expect(has(screen, W.gaps.gap.live_blocked)).toBe(false);
      expect(has(screen, R.garden.limit.none)).toBe(true);
    } finally {
      await screen.unmount();
    }
  });

  it('stops all watering in one press for a member through a Whombat, also when nothing else comes', async () => {
    for (const only of [undefined, (name: string) => name === 'workflows.control']) {
      const { place, controls } = home({ role: 'member', route: 'whombat', ...(only && { only }) });
      const screen = await draw(theme, place, 'water');
      try {
        await press(screen, W.control.action.stopAll);
        await until(screen, () => controls().length === 1);
        expect(Object.keys(controls()[0] ?? {}).sort()).toEqual(['action', 'request']);
      } finally {
        await screen.unmount();
      }
    }
  });
});

it('starts a setup from what Home found, and lets a valve be chosen by name', async () => {
  const { place, sent } = home();
  const screen = await draw('light', place, 'climate');
  try {
    await press(screen, `${W.show} · ${W.setup.title}`);
    await press(screen, R.setup.found);
    await press(screen, W.setup.addTo.replace('{section}', R.setup.sections.climate.equipment));
    await press(screen, `${R.pick.choose} · ${W.field.pickOutput}`);
    await press(screen, /^Study loop/, 'radio');
    expect(has(screen, W.field.id)).toBe(false);
    await press(screen, W.setup.form.put);
    await until(screen, () => sent.some((s) => s.input.action === 'put'));
    expect(sent.find((s) => s.input.action === 'put')?.input.put).toMatchObject({
      section: 'equipment',
      item: { id: 'study-loop', name: 'Study loop', drive: { by: 'switch' } },
    });
  } finally {
    await screen.unmount();
  }
});

it('says it in Dutch, on Home’s card too, and shows nothing of it below 2.57', async () => {
  const nl = homeWorkflowReadyWords('nl');
  const { place } = home({ lang: 'nl' });
  const page = await draw('light', place, 'climate', 'nl-NL');
  try {
    await until(page, () => has(page, nl.rooms.would.heats) && has(page, nl.live.release));
  } finally {
    await page.unmount();
  }
  const card = await draw('light', place, 'card', 'nl-NL');
  try {
    await until(card, () => has(card, nl.card.heating(3, { count: '3' })));
  } finally {
    await card.unmount();
  }
  const before = home({ minor: 56 });
  const old = await draw('light', before.place, 'climate');
  try {
    await until(old, () => has(old, W.parts.zones));
    expect(has(old, W.rehearsal.banner)).toBe(true);
    expect(has(old, R.checks.title)).toBe(false);
    expect(before.sent.some((s) => ['workflows.checks', 'workflows.live'].includes(s.name))).toBe(false);
  } finally {
    await old.unmount();
  }
});
