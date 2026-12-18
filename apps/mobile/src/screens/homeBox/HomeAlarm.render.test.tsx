/**
 * The alarm on the phone (Home API 2.34), drawn in the light and the dark theme over a stand-in Home box for an invented
 * home, Brook End: nothing below 2.34; the card always says it is a rehearsal; a member sees only the buttons their own
 * rights give, chooses a mode before arming, and a request goes once at the revision seen; a refusal is an alert naming
 * what was in the way and is never sent again. The owner's setup reviews a change with Home and saves it switched off
 * with Home's token; nobody else sees it or asks for it. Dutch too.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import {
  type HomeAlarmValueChoice,
  type HomeAppApi,
  homeAlarmAddPartition,
  homeAlarmAddZone,
  homeAlarmGrantSet,
  homeAlarmWords,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { HomeAlarmPlace } from '../../homeBoxApp/alarmHere';
import { HomeAlarmSetupPart } from '../../homeBoxApp/HomeAlarmSetupPart';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { memoryStore, STORAGE_KEYS } from '../../lib/kv';
import { renderOnPhone } from '../../test/render';
import { ThemeProvider, useTheme } from '../../theme/theme';
import { HomeAlarm } from './HomeAlarm';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// The shared choice pills live with the move's parts, which draw marks and pick files a test doesn't load.
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/place', () => ({ PlaceState: () => null }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('../../managed/expoFiles', () => ({ expoFileApi: {} }));
vi.mock('../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: vi.fn(), goBack: vi.fn(), push: vi.fn(), canGoBack: () => true }),
}));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));
vi.mock('../../i18n', async (original) => ({
  ...(await original<typeof import('../../i18n')>()),
  useI18n: () => ({ rawLocale: locale.current }),
}));
vi.mock('../../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    Card: ({ label, children }: { label?: string; children: ReactNode }) =>
      createElement(View, null, label ? createElement(Text, null, label) : null, children),
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
  };
});

const locale = vi.hoisted(() => ({ current: 'en' }));
const W = homeAlarmWords('en');
const NW = homeAlarmWords('nl');
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Theme = 'light' | 'dark';
type Input = Record<string, unknown>;

const FEMKE = 'hp_femkebrookendaaa';
const JOOST = 'hp_joostbrookendaaa';
const iso = (s: number) => new Date(Date.now() + s * 1000).toISOString();

/** Joost's own copy: he may arm the house and open the garden gate, nothing else. */
function status() {
  return {
    status: 'alarm',
    revision: 12,
    setupRevision: 3,
    operation: 'shadow',
    outputs: 'disconnected',
    fault: null,
    fenced: false,
    checked: iso(-2),
    partitions: [
      {
        id: 'main',
        name: 'House',
        modes: ['armed_away'],
        phase: 'disarmed',
        mode: null,
        since: iso(-3600),
        deadline: null,
        sirenUntil: null,
        audible: false,
        bypassed: [],
        maxBypass: 1,
        remoteDisarm: false,
        blocking: [{ kind: 'zone', id: 'study_window', problem: 'open', tamper: false }],
        lockedUntil: null,
      },
    ],
    zones: [
      {
        id: 'front_door',
        name: 'Front door',
        partition: 'main',
        type: 'entry_exit',
        modes: ['armed_away'],
        bypassable: false,
      },
      {
        id: 'study_window',
        name: 'Study window',
        partition: 'main',
        type: 'instant',
        modes: ['armed_away'],
        bypassable: true,
      },
    ],
    sirens: [],
    access: [
      {
        id: 'garden_gate',
        name: 'Garden gate',
        kind: 'gate',
        partition: null,
        armRequiresSecured: false,
        remoteRelease: true,
        secured: 'secured',
        lockedUntil: null,
      },
    ],
    latches: [],
    you: { arm: ['main'], disarm: [], access: ['garden_gate'] },
    gaps: null,
    needed: [],
  };
}

const CONTACT: HomeAlarmValueChoice = {
  deviceId: 'front-contact',
  valueId: 'front-contact.open',
  label: 'Front contact · Open',
  room: 'Hall',
  sense: 'open',
};
const SAVED = (() => {
  let d = homeAlarmAddPartition(null, 'House', ['armed_away']);
  d = homeAlarmAddZone(d, { partition: 'house', name: 'Front door', type: 'entry_exit', value: CONTACT });
  d = homeAlarmGrantSet(d, FEMKE, 'arm', 'house', true);
  return homeAlarmGrantSet(d, FEMKE, 'disarm', 'house', true);
})();
const PEOPLE = {
  you: FEMKE,
  people: [
    { person: FEMKE, name: 'Femke', role: 'owner', since: '2026-01-01T00:00:00Z', ways: null },
    { person: JOOST, name: 'Joost', role: 'member', since: '2026-01-01T00:00:00Z', ways: null },
  ],
};
const PREVIEW = () => ({
  status: 'preview',
  revision: 3,
  change: 'save',
  ready: true,
  digest: 'e'.repeat(64),
  issues: [],
  notes: [],
  owns: [],
  frees: [],
  grants: [],
  clears: { latches: 0, lockouts: 0, evidence: false },
  armed: [],
  confirm: 'c'.repeat(64),
  expires: iso(120),
});

function homeBox(answer: (call: string, input: Input) => unknown = () => undefined) {
  const sent: { call: string; input: Input }[] = [];
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      sent.push({ call, input });
      const own = answer(call, input);
      if (own !== undefined) return own;
      if (call === 'alarm') return status();
      if (call === 'people') return PEOPLE;
      if (call === 'alarm.setup')
        return {
          status: 'setup',
          revision: 3,
          setup: SAVED,
          digest: 'd'.repeat(64),
          operation: 'off',
          savedAt: iso(-86_400),
          undo: { to: 'none' },
        };
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  };
  return { app, sent };
}

function placeOf(app: HomeAppApi, { minor = 34, role = 'member', route = 'home_network' } = {}) {
  return {
    app,
    box: 'hb_brookend',
    version: { major: 2, minor },
    role,
    route,
    connected: true,
    person: JOOST,
    session: `${JOOST}|${role}|${route}`,
  } as HomeAlarmPlace;
}

function hereOf(app: HomeAppApi, { role = 'owner', route = 'home_network' } = {}): HomeBoxHere {
  const version = { major: 2, minor: 34 };
  return {
    box: 'hb_brookend',
    name: 'Brook End',
    role,
    version,
    app,
    state: { phase: 'open', route, api: version, you: { person: FEMKE, role }, reach: null },
  } as unknown as HomeBoxHere;
}

const drawnIn: { dark: boolean | null } = { dark: null };
function ThemeProbe() {
  drawnIn.dark = useTheme().dark;
  return null;
}

async function draw(theme: Theme, page: ReactNode) {
  drawnIn.dark = null;
  const screen = await renderOnPhone(
    <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: theme })}>
      <ThemeProbe />
      <QueryClientProvider client={makeHomeBoxQueryClient()}>{page}</QueryClientProvider>
    </ThemeProvider>,
  );
  await until(screen, () => drawnIn.dark === (theme === 'dark'));
  return screen;
}

async function until(screen: Drawn, check: () => boolean, ms = 4000) {
  for (let waited = 0; waited < ms && !check(); waited += 25) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await screen.settle();
  }
  if (!check()) throw new Error(`still waiting: ${screen.texts().join(' | ')}`);
}

const ids = (screen: Drawn) =>
  ['View', 'Pressable', 'Text'].flatMap((type) => screen.all(type).map((n) => String(n.props.testID ?? '')));
const hasId = (screen: Drawn, id: string) => ids(screen).includes(id);
const roles = (screen: Drawn, role: string) =>
  screen.all('Pressable').filter((n) => n.props.accessibilityRole === role);
const pressable = (screen: Drawn, role: string, label: string) =>
  roles(screen, role).find((n) => n.props.accessibilityLabel === label);

async function press(screen: Drawn, role: string, label: string) {
  const node = pressable(screen, role, label);
  if (!node || node.props.disabled)
    throw new Error(
      `no ${role} ${label}: ${roles(screen, role)
        .map((n) => `${n.props.accessibilityLabel}${n.props.disabled ? ' (off)' : ''}`)
        .join(' | ')}`,
    );
  await act(async () => {
    node.props.onPress?.({});
  });
  await screen.settle();
}
const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');
const of = (action: string, name: string) => fill(W.act.of, { action, name });
const calls = <T extends { call: string }>(sent: readonly T[], call: string) =>
  sent.filter((s) => s.call === call);

describe.each<Theme>(['light', 'dark'])('the alarm on the phone, %s', (theme) => {
  it('says it is a rehearsal, offers a member only their own buttons and arms once at the revision seen', async () => {
    locale.current = 'en';
    const { app, sent } = homeBox((call) =>
      call === 'alarm.arm' ? { status: 'done', revision: 13 } : undefined,
    );
    const screen = await draw(theme, <HomeAlarm place={placeOf(app)} o={{ locale: 'en' }} />);
    try {
      await until(screen, () => hasId(screen, 'alarm-partition-main'));
      expect(screen.texts()).toContain(W.rehearsal.shadow);
      expect(pressable(screen, 'button', of(W.act.disarm, 'House'))).toBeUndefined();
      expect(pressable(screen, 'button', of(W.act.open, 'Garden gate'))).toBeDefined();
      await press(screen, 'button', of(W.act.arm, 'House'));
      await until(screen, () => hasId(screen, 'alarm-arm'));
      expect(roles(screen, 'radio').every((n) => !n.props.accessibilityState?.checked)).toBe(true);
      await press(screen, 'button', W.arm.send);
      expect(hasId(screen, 'alarm-arm-mode-missing')).toBe(true);
      expect(calls(sent, 'alarm.arm')).toHaveLength(0);
      await press(screen, 'radio', W.modes.armed_away);
      await press(screen, 'button', W.arm.send);
      await until(screen, () => hasId(screen, 'alarm-outcome-done'));
      expect(calls(sent, 'alarm.arm').map((s) => s.input)).toEqual([
        { revision: 12, partition: 'main', mode: 'armed_away', bypass: [] },
      ]);
    } finally {
      await screen.unmount();
    }
  });

  it('shows a refusal as an alert naming what was in the way, and never sends it again', async () => {
    locale.current = 'en';
    const { app, sent } = homeBox((call) =>
      call === 'alarm.arm'
        ? {
            status: 'refused',
            why: 'not_ready',
            items: [{ kind: 'zone', id: 'study_window', problem: 'open' }],
            revision: 12,
          }
        : undefined,
    );
    const screen = await draw(theme, <HomeAlarm place={placeOf(app)} o={{ locale: 'en' }} />);
    try {
      await until(screen, () => hasId(screen, 'alarm-partition-main'));
      await press(screen, 'button', of(W.act.arm, 'House'));
      await press(screen, 'radio', W.modes.armed_away);
      await press(screen, 'button', W.arm.send);
      await until(screen, () => hasId(screen, 'alarm-outcome-refused'));
      const alert = screen.all('View').find((n) => n.props.testID === 'alarm-outcome-refused');
      expect(alert?.props.accessibilityRole).toBe('alert');
      expect(screen.texts()).toContain(W.refused.not_ready);
      expect(screen.texts().some((t) => t.includes('Study window'))).toBe(true);
      expect(calls(sent, 'alarm.arm')).toHaveLength(1);
    } finally {
      await screen.unmount();
    }
  });

  it('lets the owner review a change and save it switched off with Home’s token', async () => {
    locale.current = 'en';
    const { app, sent } = homeBox((call) => {
      if (call === 'alarm.setup.preview') return PREVIEW();
      if (call === 'alarm.setup.save')
        return { status: 'saved', change: 'save', revision: 4, digest: 'e'.repeat(64), operation: 'off' };
      return undefined;
    });
    const screen = await draw(theme, <HomeAlarmSetupPart here={hereOf(app)} />);
    try {
      await until(screen, () => hasId(screen, 'alarm-setup-zone-front_door'));
      await press(screen, 'checkbox', fill(W.setup.of, { action: W.setup.bypassable, name: 'Front door' }));
      await until(screen, () => hasId(screen, 'alarm-setup-draft'));
      expect(pressable(screen, 'button', W.setup.toShadow)).toBeUndefined();
      await press(screen, 'button', W.setup.review);
      await until(screen, () => hasId(screen, 'alarm-setup-review'));
      const reviewed = calls(sent, 'alarm.setup.preview')[0]?.input as {
        from: string;
        revision: number;
        setup: typeof SAVED;
      };
      expect(reviewed).toMatchObject({ from: 'draft', revision: 3 });
      expect(reviewed.setup.zones.find((z) => z.id === 'front_door')?.bypassable).toBe(true);
      expect(screen.texts()).toContain(W.setup.preview.offLine);
      await press(screen, 'button', W.setup.preview.save);
      await until(screen, () => hasId(screen, 'alarm-setup-saved'));
      expect(calls(sent, 'alarm.setup.save').map((s) => s.input)).toEqual([
        { revision: 3, confirm: 'c'.repeat(64) },
      ]);
      expect(calls(sent, 'alarm.operation')).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });
});

describe('who sees the alarm on the phone', () => {
  it('shows nothing and asks nothing below 2.34', async () => {
    const { app, sent } = homeBox();
    const screen = await draw(
      'light',
      <HomeAlarm place={placeOf(app, { minor: 33 })} o={{ locale: 'en' }} />,
    );
    try {
      await screen.settle();
      expect(screen.texts()).not.toContain(W.title);
      expect(sent).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  it('keeps the setup to the owner: an admin sees none and asks nothing', async () => {
    locale.current = 'en';
    const { app, sent } = homeBox();
    const screen = await draw('dark', <HomeAlarmSetupPart here={hereOf(app, { role: 'admin' })} />);
    try {
      await screen.settle();
      expect(screen.texts()).not.toContain(W.setup.title);
      expect(sent).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  it('says why the owner can’t change it over a Whombat, and reads nothing', async () => {
    locale.current = 'en';
    const { app, sent } = homeBox();
    const screen = await draw('light', <HomeAlarmSetupPart here={hereOf(app, { route: 'whombat' })} />);
    try {
      await until(screen, () => hasId(screen, 'alarm-setup-route'));
      expect(calls(sent, 'alarm.setup')).toHaveLength(0);
      expect(calls(sent, 'people')).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  it('speaks Dutch', async () => {
    locale.current = 'nl';
    const { app } = homeBox();
    const screen = await draw('light', <HomeAlarm place={placeOf(app)} o={{ locale: 'nl' }} />);
    const setup = await draw('dark', <HomeAlarmSetupPart here={hereOf(app)} />);
    try {
      await until(screen, () => hasId(screen, 'alarm-partition-main'));
      expect(screen.texts()).toContain(NW.rehearsal.shadow);
      expect(
        pressable(screen, 'button', fill(NW.act.of, { action: NW.act.arm, name: 'House' })),
      ).toBeDefined();
      await until(setup, () => hasId(setup, 'alarm-setup-zone-front_door'));
      expect(setup.texts()).toContain(NW.setup.title);
    } finally {
      await screen.unmount();
      await setup.unmount();
    }
  });
});
